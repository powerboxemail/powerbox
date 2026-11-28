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
import { Problem } from './access'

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
}

/**
 * Stores one received message for `account`. Returns a permanent rejection
 * reason, or nothing when the message was stored (or already had been).
 * Storage failures throw, so the caller can fail temporarily and the sender
 * retries. Delivery is idempotent: the ID is a hash of the raw bytes.
 */
export async function ingest(
  env: Env,
  message: Incoming,
  account: string,
): Promise<{ reject?: string }> {
  const db = d1Store(env.DB)
  const address = message.to.trim().toLowerCase()
  const domainName = address.split('@')[1] ?? ''
  const [domain] = await db.all<{ account_id: string; catch_all: number }>(
    'SELECT account_id,catch_all FROM domains WHERE name=?',
    domainName,
  )
  // Mail for a domain must arrive through the account that owns it.
  if (!domain || domain.account_id !== account)
    return { reject: 'Unknown mailbox' }
  const [mailbox] = await db.all<{ active: number }>(
    'SELECT active FROM addresses WHERE address=?',
    address,
  )
  if (mailbox && !mailbox.active) return { reject: 'Unknown mailbox' }
  if (!mailbox && !domain.catch_all) return { reject: 'Unknown mailbox' }
  if (message.raw.byteLength > MAX_MESSAGE_BYTES)
    return { reject: 'Message exceeds the 8 MiB mailbox limit' }
  const raw =
    message.raw instanceof Uint8Array ? message.raw.slice().buffer : message.raw
  const parsed = await parse(raw).catch(() => null)
  if (!parsed) return { reject: 'Unable to parse this MIME message' }
  if (!mailbox)
    await db.run(
      `INSERT INTO addresses(address,created_by,created_at,source) VALUES (?,'catch-all',?,'catch-all') ON CONFLICT(address) DO NOTHING`,
      address,
      Date.now(),
    )
  const hash = await crypto.subtle.digest('SHA-256', raw)
  const digest = Array.from(new Uint8Array(hash), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
  const id = address + '/' + digest
  const rawKey = 'mail/' + id
  const parentId = validHeaderId(parsed.inReplyTo)
  const [parent] = await db.all<{ thread_id: string }>(
    'SELECT thread_id FROM messages WHERE address=? AND internet_id=? LIMIT 1',
    address,
    parentId,
  )
  const sender =
    parsed.from && 'address' in parsed.from ? parsed.from.address : message.from
  const reply = parsed.replyTo?.[0]
  const names = parsed.attachments.map((a, i) =>
    (a.filename || 'Attachment ' + (i + 1)).slice(0, 255),
  )
  await env.MAIL.put(rawKey, raw)
  await db.run(
    `INSERT INTO messages
    (id,address,folder,sender,sender_name,recipient,subject,body,created_at,raw_key,internet_id,reply_id,reply_to,thread_id,attachments)
    VALUES (?,?,'inbox',?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`,
    id,
    address,
    sender || message.from,
    (parsed.from &&
      'name' in parsed.from &&
      parsed.from.name?.trim().slice(0, 200)) ||
      null,
    address,
    (parsed.subject || '(No subject)').slice(0, 998),
    (parsed.text ?? (parsed.html ? htmlToText(parsed.html) : '')).slice(
      0,
      240000,
    ),
    Date.now(),
    rawKey,
    validHeaderId(parsed.messageId),
    parentId,
    reply && 'address' in reply ? (reply.address ?? null) : null,
    parent?.thread_id ?? id,
    JSON.stringify(names),
  )
  return {}
}

/** Email Routing handler for domains on the account Powerbox runs on. */
export async function receive(event: ForwardableEmailMessage, env: Env) {
  if (event.rawSize > MAX_MESSAGE_BYTES)
    return event.setReject('Message exceeds the 8 MiB mailbox limit')
  const raw = await new Response(event.raw).arrayBuffer()
  const result = await ingest(
    env,
    { from: event.from, to: event.to, raw },
    HOME,
  )
  if (result.reject) event.setReject(result.reject)
}

/** Raised when a send fails. `sent` says whether it might have gone out. */
export class SendFailed extends Problem {
  constructor(
    message: string,
    public sent: false | 'unknown',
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
  attachments?: OutgoingAttachment[]
  /** R2 key of the stored copy (HTML, recipients, attachments). */
  contentKey?: string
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
  const to = Array.isArray(draft.to) ? draft.to : [draft.to]
  const recipient = to.join(', ')
  const claimed = await db.run(
    `INSERT INTO messages
    (id,address,folder,sender,recipient,subject,body,created_at,unread,delivery,thread_id,reply_id,content_key,attachments)
    VALUES (?,?,'outbox',?,?,?,?,?,0,'submitting',?,?,?,?) ON CONFLICT(id) DO NOTHING`,
    draft.id,
    draft.from,
    draft.from,
    recipient,
    draft.subject,
    draft.body,
    Date.now(),
    parent?.thread_id ?? draft.id,
    parent?.internet_id ?? null,
    draft.contentKey ?? null,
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
      parent?.thread_id ?? draft.id,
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
      ...(reference
        ? { headers: { 'In-Reply-To': reference, References: reference } }
        : {}),
    })
    messageId = result.messageId
  } catch (error) {
    if (error instanceof NotSent) {
      // Nothing left Powerbox, so release the claim and keep the draft.
      await db.run(
        "DELETE FROM messages WHERE id=? AND folder='outbox' AND delivery='submitting'",
        draft.id,
      )
      throw new SendFailed(
        'Not sent: ' +
          error.message.replace(/\.?$/, '.') +
          ' Your draft is unchanged.',
        false,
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
}
