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
import { getWorkspaceSettings } from './access-scope'
import { announce } from './live'
import { metaOf, toMailEvent, type MessageRecord } from './apps/events'
import { knownSender } from './apps/known'
import { finishGate, runGate, type GateDecision } from './apps/dispatch'
import type { AppsRuntime } from './apps/runner'
import { appsRuntime } from './apps/runtime'
import { appsEnabled } from './apps/enabled'
import {
  cancelFollowUpReminder,
  isBlocked,
  isMuted,
  wakeSnoozed,
} from './actions'
import { evaluateRules, type RuleDecision } from './rules'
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
  const blocked =
    !message.imported &&
    (await isBlocked(db, record.sender || message.from, address))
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
  let rules: RuleDecision | null = null
  if (!blocked && !message.imported) {
    rules = await evaluateRules(db, {
      address,
      sender: record.sender || message.from,
      senderName: record.sender_name,
      subject: record.subject,
      hasAttachment: names.length > 0,
    }).catch(() => null)
  }
  const folder = message.imported
    ? (message.folder ?? 'inbox')
    : blocked
      ? 'trash'
      : gate?.folder === 'quarantine'
        ? 'quarantine'
        : rules?.folder
          ? rules.folder
          : muted || rules?.mute
            ? 'archive'
            : (gate?.folder ?? 'inbox')
  const unread = message.imported
    ? (message.unread ?? 0)
    : blocked || rules?.markRead
      ? 0
      : 1
  const starred = !message.imported && !blocked && rules?.star ? 1 : 0
  const inserted = await db.run(
    `INSERT INTO messages
    (id,address,folder,sender,sender_name,recipient,subject,body,created_at,raw_key,raw_bytes,internet_id,reply_id,reply_to,thread_id,attachments,meta,unread,starred,prior_folder)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`,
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
    starred,
    blocked || rules?.folder === 'trash' ? 'inbox' : null,
  )
  if (inserted && rules && rules.matchedRuleIds.length) {
    const now = Date.now()
    for (const label of rules.labels) {
      await db.run(
        'INSERT INTO message_labels(message_id,label,created_at) VALUES (?,?,?) ON CONFLICT DO NOTHING',
        id,
        label,
        now,
      )
    }
    if (rules.mute) {
      await db.run(
        'INSERT INTO muted_threads(thread_id,created_at) VALUES (?,?) ON CONFLICT DO NOTHING',
        record.thread_id,
        now,
      )
    }
    if (rules.assign) {
      await db.run(
        'INSERT INTO thread_assignments(thread_id,assignee_email,assigned_by,updated_at) VALUES (?,?,?,?) ON CONFLICT(thread_id) DO NOTHING',
        record.thread_id,
        rules.assign,
        'rule',
        now,
      )
    }
  }
  // A new message in a snoozed conversation brings it back now, and cancels any follow-up reminder.
  if (inserted && !message.imported && folder !== 'trash' && parent) {
    if (folder === 'inbox')
      await wakeSnoozed(db, record.created_at, record.thread_id)
    await cancelFollowUpReminder(db, record.thread_id)
  }
  if (inserted) {
    const seq = await recordSync(
      db,
      'message',
      id,
      'upsert',
      {
        folder,
        threadId: record.thread_id,
      },
      Date.now(),
      { address },
    )
    // Open tabs show it now, instead of on their next refresh.
    if (!message.imported) {
      // Only mail that lands in the inbox makes a sound there.
      await announce(
        env as Settings,
        folder === 'inbox' ? 'mail' : 'change',
        undefined,
        seq,
        address,
      )
      if (folder === 'inbox') {
        await notifyWebPush(env as Settings, db, address).catch(() => {})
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

const mimeEnc = new TextEncoder()

function encodeBase64Lines(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk)
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  const b64 = btoa(binary)
  const lines: string[] = []
  for (let i = 0; i < b64.length; i += 76) lines.push(b64.slice(i, i + 76))
  return lines.join('\r\n')
}

function encodeMimeHeader(value: string): string {
  const clean = value.replace(/[\r\n]+/g, ' ').trim()
  if (/^[\x20-\x7e]*$/.test(clean)) return clean
  return `=?UTF-8?B?${encodeBase64Lines(mimeEnc.encode(clean)).replace(/\r\n/g, '')}?=`
}

/**
 * Builds a clean RFC 5322 MIME message for direct internal delivery.
 * Deliberately omits `Bcc` so no recipient ever sees hidden BCC recipients.
 */
function buildInternalMime(input: {
  from: string
  fromName: string | null
  to: string[]
  cc: string[]
  subject: string
  text: string
  html?: string
  messageId: string
  inReplyTo?: string | null
  references?: string[]
  attachments?: OutgoingAttachment[]
  headers?: Record<string, string>
  now: number
}): Uint8Array<ArrayBuffer> {
  const fromHeader = input.fromName
    ? `${encodeMimeHeader(input.fromName)} <${input.from}>`
    : input.from
  const headers: string[] = [
    `From: ${fromHeader}`,
    `To: ${input.to.join(', ')}`,
    ...(input.cc.length ? [`Cc: ${input.cc.join(', ')}`] : []),
    `Date: ${new Date(input.now).toUTCString().replace('GMT', '+0000')}`,
    `Subject: ${encodeMimeHeader(input.subject)}`,
    `Message-ID: ${input.messageId}`,
    ...(input.inReplyTo ? [`In-Reply-To: ${input.inReplyTo}`] : []),
    ...(input.references?.length
      ? [`References: ${input.references.join(' ')}`]
      : []),
    ...Object.entries(input.headers ?? {})
      .filter(([k]) => !/^(from|to|cc|bcc|date|subject|message-id|in-reply-to|references|mime-version|content-type)$/i.test(k))
      .map(([k, v]) => `${k}: ${v.replace(/[\r\n]+/g, ' ').trim()}`),
    'MIME-Version: 1.0',
  ]
  const stamp = crypto.randomUUID().replace(/-/g, '').slice(0, 20)
  const altBoundary = `pb-alt-${stamp}`
  const mixBoundary = `pb-mix-${stamp}`
  const bodyPart = input.html
    ? [
        `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
        '',
        `--${altBoundary}`,
        'Content-Type: text/plain; charset=utf-8',
        'Content-Transfer-Encoding: base64',
        '',
        encodeBase64Lines(mimeEnc.encode(input.text)),
        `--${altBoundary}`,
        'Content-Type: text/html; charset=utf-8',
        'Content-Transfer-Encoding: base64',
        '',
        encodeBase64Lines(mimeEnc.encode(input.html)),
        `--${altBoundary}--`,
      ].join('\r\n')
    : [
        'Content-Type: text/plain; charset=utf-8',
        'Content-Transfer-Encoding: base64',
        '',
        encodeBase64Lines(mimeEnc.encode(input.text)),
      ].join('\r\n')

  const attachments = input.attachments ?? []
  if (!attachments.length) {
    return mimeEnc.encode(
      headers.join('\r\n') + '\r\n' + bodyPart + '\r\n',
    ) as Uint8Array<ArrayBuffer>
  }
  const parts: string[] = [
    ...headers,
    `Content-Type: multipart/mixed; boundary="${mixBoundary}"`,
    '',
    `--${mixBoundary}`,
    bodyPart,
  ]
  for (const att of attachments) {
    const name = att.filename.replace(/[\r\n"\\]+/g, '_')
    parts.push(
      `--${mixBoundary}`,
      `Content-Type: ${att.type || 'application/octet-stream'}; name="${name}"`,
      `Content-Disposition: ${att.disposition}; filename="${name}"`,
      ...(att.contentId ? [`Content-ID: <${att.contentId.replace(/^<|>$/g, '')}>`] : []),
      'Content-Transfer-Encoding: base64',
      '',
      encodeBase64Lines(att.content),
    )
  }
  parts.push(`--${mixBoundary}--`, '')
  return mimeEnc.encode(parts.join('\r\n')) as Uint8Array<ArrayBuffer>
}

/**
 * Sends one draft at most once. The draft ID claims an Outbox row first, so
 * retries and concurrent requests can't submit twice. A transport that proves
 * nothing was sent releases the claim; an unclear result keeps it in Outbox.
 *
 * When `directInternalDelivery` is enabled in workspace settings and `options.env`
 * is provided:
 * - Purely internal mail (every recipient in `to`/`cc`/`bcc` is deliverable
 *   within this workspace) is delivered directly via `ingest()` with `Bcc`
 *   stripped — zero external SMTP round-trips.
 * - Mixed mail strips internal `bcc` recipients from external SMTP and delivers
 *   those BCC copies directly via `ingest()` with the same `Message-ID`.
 */
export async function sendDraft(
  db: Store,
  email: MailTransport,
  draft: SendInput,
  options?: { env?: Settings; apps?: AppsRuntime },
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
  // Only join the forwarded conversation when forwarding from the same mailbox;
  // cross-mailbox forwards start their own thread so one thread never mixes mailboxes.
  const [forwarded] =
    draft.forward && !parent
      ? await db.all<{ thread_id: string }>(
          'SELECT thread_id FROM messages WHERE id=? AND address=?',
          draft.forward,
          draft.from,
        )
      : []
  const thread = parent?.thread_id ?? forwarded?.thread_id ?? draft.id
  const to = Array.isArray(draft.to) ? draft.to : [draft.to]
  const cc = draft.cc ?? []
  const bcc = draft.bcc ?? []
  const recipient = to.join(', ')
  const sentAt = Date.now()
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
    sentAt,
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
    if (prior?.delivery === 'submitted') return { id: draft.id, threadId: thread }
    throw new Problem(
      409,
      'This send already has an outbox record. Check its status before sending again.',
    )
  }

  // Determine whether direct internal delivery applies.
  let directAll = false
  let directRecipients: { address: string; accountId: string }[] = []
  let externalBcc = bcc
  if (options?.env) {
    const settings = await getWorkspaceSettings(db)
    if (settings.directInternalDelivery) {
      const [domainRows, addressRows] = await Promise.all([
        db.all<{ name: string; account_id: string; catch_all: number }>(
          'SELECT lower(name) name, account_id, catch_all FROM domains',
        ),
        db.all<{ address: string; active: number }>(
          'SELECT lower(address) address, active FROM addresses',
        ),
      ])
      const domains = new Map(domainRows.map((d) => [d.name, d]))
      const known = new Map(addressRows.map((a) => [a.address, !!a.active]))
      const internalAccountOf = (addr: string): string | null => {
        const clean = addr.trim().toLowerCase()
        const dom = clean.split('@')[1] ?? ''
        const d = domains.get(dom)
        if (!d) return null
        if (known.has(clean)) return known.get(clean) ? d.account_id : null
        return d.catch_all ? d.account_id : null
      }
      const allRecipients = [...to, ...cc, ...bcc]
      const allInternal =
        allRecipients.length > 0 &&
        allRecipients.every((r) => internalAccountOf(r) !== null)
      if (allInternal) {
        directAll = true
        const seen = new Set<string>()
        for (const r of allRecipients) {
          const clean = r.trim().toLowerCase()
          if (seen.has(clean)) continue
          seen.add(clean)
          directRecipients.push({
            address: clean,
            accountId: internalAccountOf(clean)!,
          })
        }
      } else if (bcc.length) {
        // Mixed email: keep To/Cc intact for external SMTP, but deliver internal-only BCCs directly.
        const visibleSet = new Set(
          [...to, ...cc].map((r) => r.trim().toLowerCase()),
        )
        const keptBcc: string[] = []
        const seenBcc = new Set<string>()
        for (const r of bcc) {
          const clean = r.trim().toLowerCase()
          const acct = internalAccountOf(clean)
          if (acct && !visibleSet.has(clean)) {
            if (!seenBcc.has(clean)) {
              seenBcc.add(clean)
              directRecipients.push({ address: clean, accountId: acct })
            }
          } else {
            keptBcc.push(r)
          }
        }
        externalBcc = keptBcc
      }
    }
  }

  let messageId: string
  const reference = validHeaderId(parent?.internet_id)
  const references =
    reference && draft.parent ? await referencesOf(db, draft.parent) : []
  if (directAll) {
    const fromDomain = draft.from.split('@')[1] || 'powerbox.local'
    messageId = `<${crypto.randomUUID()}@${fromDomain}>`
  } else {
    try {
      const result = await email.send({
        from: address.display_name
          ? { email: draft.from, name: address.display_name }
          : draft.from,
        to: to.length === 1 ? to[0] : to,
        ...(cc.length ? { cc } : {}),
        ...(externalBcc.length ? { bcc: externalBcc } : {}),
        subject: draft.subject,
        text: draft.body,
        ...(draft.html ? { html: draft.html } : {}),
        ...(draft.attachments?.length
          ? { attachments: draft.attachments }
          : {}),
        ...(reference || draft.headers
          ? {
              headers: {
                ...draft.headers,
                ...(reference
                  ? {
                      'In-Reply-To': reference,
                      References: references.join(' '),
                    }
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
  }

  const normalizedMessageId =
    validHeaderId(messageId) ?? validHeaderId('<' + messageId + '>')
  await db.run(
    "UPDATE messages SET folder='sent',delivery='submitted',internet_id=? WHERE id=?",
    normalizedMessageId,
    draft.id,
  )
  await recordSync(
    db,
    'message',
    draft.id,
    'upsert',
    {
      folder: 'sent',
      threadId: thread,
    },
    Date.now(),
    { address: draft.from },
  )

  // Direct internal delivery: each internal recipient gets an isolated inbox copy
  // with Bcc stripped from the MIME headers.
  if (directRecipients.length && options?.env) {
    const raw = buildInternalMime({
      from: draft.from,
      fromName: address.display_name,
      to,
      cc,
      subject: draft.subject,
      text: draft.body,
      html: draft.html,
      messageId:
        normalizedMessageId ??
        `<${crypto.randomUUID()}@${draft.from.split('@')[1] || 'powerbox.local'}>`,
      inReplyTo: reference,
      references,
      attachments: draft.attachments,
      headers: draft.headers,
      now: sentAt,
    })
    for (const target of directRecipients) {
      await ingest(
        options.env,
        { from: draft.from, to: target.address, raw },
        target.accountId,
        options.apps,
        db,
      ).catch((err) => {
        console.error(
          'powerbox direct internal delivery failed for',
          target.address,
          err,
        )
      })
    }
  }
  return { id: draft.id, threadId: thread }
}
