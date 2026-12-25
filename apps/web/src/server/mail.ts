import PostalMime from 'postal-mime'
import { d1Store, type Store } from '@powerbox/storage'
import { MAX_MESSAGE_BYTES } from '@powerbox/relay-protocol'
import {
  NotSent,
  type MailTransport,
  type OutgoingAttachment,
} from './transport'
import { HOME } from './accounts'
import { htmlToText } from './html'
import { Problem, type Settings } from './access'
import { announce } from './live'
import { metaOf, toMailEvent, type MessageRecord } from './apps/events'
import { knownSender } from './apps/known'
import { finishGate, runGate, type GateDecision } from './apps/dispatch'
import type { AppsRuntime } from './apps/runner'
import { appsRuntime } from './apps/runtime'
import { appsEnabled } from './apps/enabled'
import { isBlocked, isMuted, wakeSnoozed } from './actions'
import { notifyWebPush } from './push'
import { recordSync } from './sync'
import { dispatchWebhookEvent } from './webhooks'

const parserOptions = {
  maxPartCount: 256,
  maxNestingDepth: 32,
  maxHeadersSize: 128 * 1024,
  forceRfc822Attachments: true,
}
export const parse = (raw: ArrayBuffer) => PostalMime.parse(raw, parserOptions)
const validHeaderId = (value?: string | null) =>
  value && /^<[^<>\s]{1,990}>$/.test(value) ? value : null

export type Incoming = {
  from: string
  to: string
  raw: ArrayBuffer | Uint8Array<ArrayBuffer>
  /** True when importing historical mail (.eml/.mbox): skips apps/live notices. */
  imported?: boolean
  /** Override timestamp for imported mail (falls back to MIME Date header). */
  createdAt?: number
  /** Target folder for imported mail. */
  folder?: 'inbox' | 'archive' | 'sent' | 'trash'
  /** Override unread state for imported mail (0 or 1). */
  unread?: number
}

/**
 * Stores one received message for `account`. Returns a permanent rejection
 * reason, or nothing when the message was stored (or already had been).
 * Storage failures throw, so the caller can fail temporarily and the sender
 * retries. Delivery is idempotent: the ID is a hash of the raw bytes.
 *
 * With `apps`, gate apps see the message between R2 and D1 and can send it
 * to Quarantine or Archive; other apps run afterwards in the background. A
 * failing app never stops delivery.
 */
export async function ingest(
  env: Env,
  message: Incoming,
  account: string,
  apps?: AppsRuntime,
  store?: Store,
): Promise<{ reject?: string }> {
  const db = store ?? apps?.db ?? d1Store(env.DB)
  const address = message.to.trim().toLowerCase()
  const domainName = address.split('@')[1] ?? ''
  const [domain] = await db.all<{ account_id: string; catch_all: number }>(
    'SELECT account_id,catch_all FROM domains WHERE name=?',
    domainName,
  )
  // Mail for a domain must arrive through the account that owns it.
  if (!domain || domain.account_id !== account)
    return { reject: 'Unknown mailbox' }
  const [mailbox] = await db.all<{ active: number; source: string }>(
    'SELECT active,source FROM addresses WHERE address=?',
    address,
  )
  if (mailbox && !mailbox.active) return { reject: 'Unknown mailbox' }
  if (!mailbox && !domain.catch_all && !message.imported)
    return { reject: 'Unknown mailbox' }
  if (message.raw.byteLength > MAX_MESSAGE_BYTES)
    return { reject: 'Message exceeds the 8 MiB mailbox limit' }
  const raw =
    message.raw instanceof Uint8Array ? message.raw.slice().buffer : message.raw
  const parsed = await parse(raw).catch(() => null)
  if (!parsed) return { reject: 'Unable to parse this MIME message' }
  if (!mailbox)
    await db.run(
      `INSERT INTO addresses(address,created_by,created_at,source) VALUES (?,?,?,?) ON CONFLICT(address) DO NOTHING`,
      address,
      message.imported ? 'import' : 'catch-all',
      Date.now(),
      message.imported ? 'manual' : 'catch-all',
    )
  const hash = await crypto.subtle.digest('SHA-256', raw)
  const digest = Array.from(new Uint8Array(hash), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
  const id = address + '/' + digest
  const rawKey = 'mail/' + id
  const [stored] = await db.all('SELECT 1 FROM messages WHERE id=?', id)
  if (stored) return {}
  const parentId = validHeaderId(parsed.inReplyTo)
  const [parent] = await db.all<{ thread_id: string }>(
    'SELECT thread_id FROM messages WHERE address=? AND internet_id=? LIMIT 1',
    address,
    parentId,
  )
  const sender =
    (parsed.from && 'address' in parsed.from ? parsed.from.address : '') ||
    message.from
  const reply = parsed.replyTo?.[0]
  const replyTo = reply && 'address' in reply ? (reply.address ?? null) : null
  const names = parsed.attachments.map((a, i) =>
    (a.filename || 'Attachment ' + (i + 1)).slice(0, 255),
  )
  const [own] = await db.all(
    'SELECT 1 FROM domains WHERE name=?',
    (sender.split('@')[1] ?? '').toLowerCase(),
  )
  const meta = metaOf(parsed, sender, replyTo, !!own)
  if (apps && !message.imported && !meta.signals.ownAddress) {
    const name = parsed.from && 'name' in parsed.from ? (parsed.from.name ?? null) : null
    Object.assign(meta.signals, await knownSender(db, sender, name).catch(() => ({})))
  }
  const parsedDate =
    message.imported && parsed.date ? Date.parse(parsed.date) : NaN
  const createdAt =
    message.createdAt ??
    (Number.isFinite(parsedDate) && parsedDate > 0 ? parsedDate : Date.now())
  const record: MessageRecord = {
    id,
    address,
    folder: message.folder ?? 'inbox',
    sender,
    sender_name:
      (parsed.from &&
        'name' in parsed.from &&
        parsed.from.name?.trim().slice(0, 200)) ||
      null,
    recipient: address,
    subject: (parsed.subject || '(No subject)').slice(0, 998),
    body: (parsed.text ?? (parsed.html ? htmlToText(parsed.html) : '')).slice(
      0,
      240000,
    ),
    created_at: createdAt,
    thread_id: parent?.thread_id ?? id,
    reply_to: replyTo,
    attachments: JSON.stringify(names),
    meta: JSON.stringify(meta),
  }
  await env.MAIL.put(rawKey, raw)
  // Blocked senders' mail is kept, read, in Trash, and no app sees it.
  const blocked = !message.imported && (await isBlocked(db, record.sender || message.from))
  const muted =
    !message.imported && !blocked && !!parent && (await isMuted(db, record.thread_id))
  const event = toMailEvent(record, {
    labels: [],
    addressSource: mailbox?.source ?? (message.imported ? 'manual' : 'catch-all'),
    body: true,
  })
  let gate: GateDecision | null = null
  if (apps && !blocked && !message.imported)
    gate = await runGate(apps, event).catch(() => {
      console.error('powerbox gate apps failed; delivering normally')
      return null
    })
  const folder = message.imported
    ? (message.folder ?? 'inbox')
    : blocked
      ? 'trash'
      : gate?.folder === 'quarantine'
        ? 'quarantine'
        : muted
          ? 'archive'
          : (gate?.folder ?? 'inbox')
  const unread = message.imported ? (message.unread ?? 0) : blocked ? 0 : 1
  const inserted = await db.run(
    `INSERT INTO messages
    (id,address,folder,sender,sender_name,recipient,subject,body,created_at,raw_key,raw_bytes,internet_id,reply_id,reply_to,thread_id,attachments,meta,unread,prior_folder)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`,
    id,
    address,
    folder,
    record.sender || message.from,
    record.sender_name,
    address,
    record.subject,
    record.body,
    record.created_at,
    rawKey,
    raw.byteLength,
    validHeaderId(parsed.messageId),
    parentId,
    replyTo,
    record.thread_id,
    record.attachments,
    record.meta,
    unread,
    blocked ? 'inbox' : null,
  )
  // A new message in a snoozed conversation brings it back now.
  if (inserted && !message.imported && folder === 'inbox' && parent)
    await wakeSnoozed(db, record.created_at, record.thread_id)
  if (inserted) {
    const seq = await recordSync(db, 'message', id, 'upsert', {
      folder,
      threadId: record.thread_id,
    })
    // Open tabs show it now, instead of on their next refresh.
    if (!message.imported) {
      // Only mail that lands in the inbox makes a sound there.
      await announce(
        env as Settings,
        folder === 'inbox' ? 'mail' : 'change',
        undefined,
        seq,
      )
      if (folder === 'inbox') {
        await notifyWebPush(env as Settings, db).catch(() => {})
      }
      if (!blocked) {
        await dispatchWebhookEvent(db, 'mail.received', {
          address,
          messageId: id,
          threadId: record.thread_id,
          from: record.sender || message.from,
          to: address,
          subject: record.subject,
        }).catch(() => {})
      }
    }
  }
  if (inserted && apps && !blocked && !message.imported) {
    try {
      if (gate) await finishGate(apps, { ...event, folder }, gate)
      if (gate?.more) await apps.enqueue({ type: 'mail.received', messageId: id })
    } catch {
      console.error('powerbox could not hand a message to its apps', id)
    }
  }
  return {}
}

/** Email Routing handler for domains on the account powerbox runs on. */
export async function receive(
  event: ForwardableEmailMessage,
  env: Env,
  ctx: ExecutionContext,
) {
  if (event.rawSize > MAX_MESSAGE_BYTES)
    return event.setReject('Message exceeds the 8 MiB mailbox limit')
  const raw = await new Response(event.raw).arrayBuffer()
  const result = await ingest(
    env,
    { from: event.from, to: event.to, raw },
    HOME,
    (await appsEnabled(env)) ? appsRuntime(env, ctx) : undefined,
  )
  if (result.reject) event.setReject(result.reject)
}

const MAX_REFERENCES = 900

/**
 * The References header for a reply to `id`: the parent's own References
 * (as received), or the chain powerbox can follow through In-Reply-To, then
 * the parent itself. Long chains keep the first and the most recent IDs, as
 * RFC 5322 suggests, so other mail apps still thread the reply.
 */
export async function referencesOf(db: Store, id: string) {
  const [parent] = await db.all<{
    address: string
    internet_id: string | null
    reply_id: string | null
    meta: string | null
  }>('SELECT address,internet_id,reply_id,meta FROM messages WHERE id=?', id)
  const own = validHeaderId(parent?.internet_id)
  if (!parent || !own) return []
  let chain: string[] = []
  try {
    const header = (JSON.parse(parent.meta ?? '{}') as { headers?: Record<string, string> })
      .headers?.references
    chain = (header?.match(/<[^<>\s]+>/g) ?? []).filter((r) => validHeaderId(r))
  } catch {}
  if (!chain.length) {
    const seen = new Set<string>([own])
    let next = validHeaderId(parent.reply_id)
    while (next && !seen.has(next) && seen.size < 30) {
      seen.add(next)
      chain.unshift(next)
      const [up] = await db.all<{ reply_id: string | null }>(
        'SELECT reply_id FROM messages WHERE address=? AND internet_id=? LIMIT 1',
        parent.address,
        next,
      )
      next = validHeaderId(up?.reply_id)
    }
  }
  const ids = [...new Set([...chain, own])]
  // Keep the root, then as many of the newest as fit.
  const out = [ids[ids.length - 1]]
  let length = out[0].length
  for (let i = ids.length - 2; i >= 1; i--) {
    if (length + ids[i].length + 1 > MAX_REFERENCES - ids[0].length - 1) break
    out.unshift(ids[i])
    length += ids[i].length + 1
  }
  if (ids.length > 1) out.unshift(ids[0])
  return out
}

/** Raised when a send fails. `sent` says whether it might have gone out. */
export class SendFailed extends Problem {
  constructor(
    message: string,
    public sent: false | 'unknown',
    /** Nothing went out, and trying again later may work. */
    public retry = false,
  ) {
    super(502, message)
  }
}

export type SendInput = {
  id: string
  from: string
  to: string | string[]
  cc?: string[]
  bcc?: string[]
  subject: string
  /** Plain-text body: stored for search and sent as the text part. */
  body: string
  html?: string
  parent?: string
  /** A forwarded message: the copy joins its conversation, without reply headers. */
  forward?: string
  attachments?: OutgoingAttachment[]
  /** R2 key of the stored copy (HTML, recipients, attachments). */
  contentKey?: string
  /** Total stored bytes for the sent copy + attachments. */
  rawBytes?: number
  /** Workspace member who sent this message (for multi-seat attribution). */
  sentBy?: string
  /** Extra headers, such as Auto-Submitted on automatic replies. */
  headers?: Record<string, string>
}

/**
 * Sends one draft at most once. The draft ID claims an Outbox row first, so
 * retries and concurrent requests can't submit twice. A transport that proves
 * nothing was sent releases the claim; an unclear result keeps it in Outbox.
 */
export async function sendDraft(
  db: Store,
  email: MailTransport,
  draft: SendInput,
) {
  const [address] = await db.all<{ display_name: string | null }>(
    'SELECT display_name FROM addresses WHERE address=? AND active=1',
    draft.from,
  )
  if (!address) throw new Problem(403, 'Choose a configured sender address.')
  const [parent] = draft.parent
    ? await db.all<{ internet_id: string | null; thread_id: string }>(
        'SELECT internet_id,thread_id FROM messages WHERE id=? AND address=?',
        draft.parent,
        draft.from,
      )
    : []
  if (draft.parent && !parent)
    throw new Problem(400, 'The reply address must match this conversation.')
  const [forwarded] =
    draft.forward && !parent
      ? await db.all<{ thread_id: string }>(
          'SELECT thread_id FROM messages WHERE id=?',
          draft.forward,
        )
      : []
  const thread = parent?.thread_id ?? forwarded?.thread_id ?? draft.id
  const to = Array.isArray(draft.to) ? draft.to : [draft.to]
  const recipient = to.join(', ')
  const claimed = await db.run(
    `INSERT INTO messages
    (id,address,folder,sender,recipient,subject,body,created_at,unread,delivery,thread_id,reply_id,content_key,raw_bytes,sent_by,attachments)
    VALUES (?,?,'outbox',?,?,?,?,?,0,'submitting',?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`,
    draft.id,
    draft.from,
    draft.from,
    recipient,
    draft.subject,
    draft.body,
    Date.now(),
    thread,
    parent?.internet_id ?? null,
    draft.contentKey ?? null,
    draft.rawBytes ?? 0,
    draft.sentBy ?? null,
    JSON.stringify(
      (draft.attachments ?? [])
        .filter((a) => a.disposition === 'attachment')
        .map((a) => a.filename),
    ),
  )
  if (!claimed) {
    const [prior] = await db.all<{ delivery: string }>(
      'SELECT delivery FROM messages WHERE id=? AND sender=? AND recipient=? AND subject=? AND body=? AND thread_id=?',
      draft.id,
      draft.from,
      recipient,
      draft.subject,
      draft.body,
      thread,
    )
    if (prior?.delivery === 'submitted') return
    throw new Problem(
      409,
      'This send already has an outbox record. Check its status before sending again.',
    )
  }
  let messageId: string
  try {
    const reference = validHeaderId(parent?.internet_id)
    const references = reference && draft.parent ? await referencesOf(db, draft.parent) : []
    const result = await email.send({
      from: address.display_name
        ? { email: draft.from, name: address.display_name }
        : draft.from,
      to: to.length === 1 ? to[0] : to,
      ...(draft.cc?.length ? { cc: draft.cc } : {}),
      ...(draft.bcc?.length ? { bcc: draft.bcc } : {}),
      subject: draft.subject,
      text: draft.body,
      ...(draft.html ? { html: draft.html } : {}),
      ...(draft.attachments?.length ? { attachments: draft.attachments } : {}),
      ...(reference || draft.headers
        ? {
            headers: {
              ...draft.headers,
              ...(reference
                ? { 'In-Reply-To': reference, References: references.join(' ') }
                : {}),
            },
          }
        : {}),
    })
    messageId = result.messageId
  } catch (error) {
    if (error instanceof NotSent) {
      // Nothing left powerbox, so release the claim and keep the draft.
      await db.run(
        "DELETE FROM messages WHERE id=? AND folder='outbox' AND delivery='submitting'",
        draft.id,
      )
      throw new SendFailed(
        'Not sent: ' +
          error.message.replace(/\.?$/, '.') +
          ' Your draft is unchanged.',
        false,
        error.retry,
      )
    }
    await db.run(
      "UPDATE messages SET delivery='unconfirmed' WHERE id=?",
      draft.id,
    )
    throw new SendFailed(
      'Submission was not confirmed. Check the Outbox and Cloudflare activity before retrying.',
      'unknown',
    )
  }
  await db.run(
    "UPDATE messages SET folder='sent',delivery='submitted',internet_id=? WHERE id=?",
    validHeaderId(messageId) ?? validHeaderId('<' + messageId + '>'),
    draft.id,
  )
  await recordSync(db, 'message', draft.id, 'upsert', {
    folder: 'sent',
    threadId: thread,
  })
}
