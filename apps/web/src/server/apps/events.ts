import type { Store } from '@powerbox/storage'
import type { AuthResult, MailEvent, Signals } from '@powerbox/powerapps'
import { htmlToText } from '../html'

/** What powerbox keeps about a message for apps, in `messages.meta`. */
export type Meta = {
  headers: Record<string, string>
  signals: Signals
  links: { text: string; href: string }[]
  to: string[]
  cc: string[]
  attachments: { name: string; type: string; size: number }[]
}

export type MessageRecord = {
  id: string
  address: string
  folder: string
  sender: string
  sender_name: string | null
  recipient: string
  subject: string
  body: string
  created_at: number
  thread_id: string
  reply_to: string | null
  attachments: string
  meta: string | null
}

const KEPT_HEADERS = [
  'list-id',
  'list-unsubscribe',
  'auto-submitted',
  'precedence',
  'x-auto-response-suppress',
  'x-autoreply',
  'x-autorespond',
  'x-powerbox-app',
  'authentication-results',
  'arc-authentication-results',
  'received-spf',
  'message-id',
  'references',
  'date',
  'return-path',
  'x-mailer',
]
export const MAX_TEXT = 20_000
const MAX_LINKS = 50

type Parsed = {
  headers: { key: string; value: string }[]
  html?: string
  to?: { address?: string; name?: string; group?: unknown }[]
  cc?: { address?: string; name?: string; group?: unknown }[]
  attachments: { filename: string | null; mimeType: string; content: ArrayBuffer | Uint8Array | string }[]
}

/**
 * The part of a domain someone registers: example.com, or example.co.uk.
 * A short list of shared suffixes covers the common two-part ones.
 */
export function registrable(domain: string) {
  const parts = domain.toLowerCase().split('.')
  const shared = /^(co|com|org|net|gov|ac|edu|or|ne|go|gob|nom|ltd|plc)$/.test(parts.at(-2) ?? '') && parts.at(-1)?.length === 2
  return parts.slice(shared ? -3 : -2).join('.')
}
const domainOf = (address: string) =>
  (address.split('@')[1] ?? '').toLowerCase()
const NO_REPLY =
  /^(no-?reply|do-?not-?reply|noreply-[^@]*|mailer-daemon|postmaster|bounces?)([+.-][^@]*)?@/i

function authResult(header: string, method: string): AuthResult | null {
  const match = new RegExp('\\b' + method + '=(\\w+)', 'i').exec(header)
  if (!match) return null
  const value = match[1].toLowerCase()
  if (value === 'pass') return 'pass'
  if (['fail', 'softfail', 'permerror', 'hardfail'].includes(value))
    return 'fail'
  return 'none'
}

export function signalsOf(
  headers: Record<string, string>,
  sender: string,
  replyTo: string | null,
  own: boolean,
): Signals {
  const auth =
    headers['authentication-results'] ||
    headers['arc-authentication-results'] ||
    ''
  const spfHeader = headers['received-spf'] ?? ''
  const spf =
    authResult(auth, 'spf') ??
    (/^\s*pass\b/i.test(spfHeader)
      ? 'pass'
      : /^\s*(fail|softfail)\b/i.test(spfHeader)
        ? 'fail'
        : 'none')
  const precedence = (headers['precedence'] ?? '').toLowerCase()
  const auto = (headers['auto-submitted'] ?? '').toLowerCase()
  return {
    spf,
    dkim: authResult(auth, 'dkim') ?? 'none',
    dmarc: authResult(auth, 'dmarc') ?? 'none',
    bulk:
      ['bulk', 'list', 'junk'].includes(precedence) ||
      !!headers['list-unsubscribe'],
    autoSubmitted:
      (!!auto && auto !== 'no') ||
      precedence === 'auto_reply' ||
      !!headers['x-autoreply'] ||
      !!headers['x-autorespond'],
    mailingList: !!headers['list-id'],
    noReply: NO_REPLY.test(sender),
    replyToMismatch:
      !!replyTo &&
      !!domainOf(replyTo) &&
      registrable(domainOf(replyTo)) !== registrable(domainOf(sender)),
    ownAddress: own,
    fromApp: !!headers['x-powerbox-app'],
  }
}

export function linksOf(html: string | undefined) {
  const links: { text: string; href: string }[] = []
  if (!html) return links
  const pattern = /<a\b[^>]*?\bhref\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi
  for (const m of html.matchAll(pattern)) {
    const href = m[2].trim().replace(/&amp;/g, '&')
    if (!/^https?:/i.test(href)) continue
    links.push({
      href: href.slice(0, 500),
      text: htmlToText(m[3]).replace(/\s+/g, ' ').trim().slice(0, 200),
    })
    if (links.length >= MAX_LINKS) break
  }
  return links
}

const addresses = (list: Parsed['to']) =>
  (list ?? [])
    .map((a) => a.address?.toLowerCase())
    .filter((a): a is string => !!a)
    .slice(0, 50)

const AUTH_HEADERS = ['authentication-results', 'arc-authentication-results']

/**
 * Whether Cloudflare's mail servers wrote this authentication header. A
 * sender can add their own claiming dmarc=pass; only Cloudflare's counts.
 */
export function fromCloudflare(value: string) {
  const id = value.replace(/^\s*i=\d+\s*;/, '').split(';')[0].trim().toLowerCase()
  return id === 'cloudflare.net' || id.endsWith('.cloudflare.net') || id.endsWith('.cloudflare.com')
}

/** Metadata for a message powerbox just parsed. */
export function metaOf(
  parsed: Parsed,
  sender: string,
  replyTo: string | null,
  own: boolean,
): Meta {
  const headers: Record<string, string> = {}
  for (const { key, value } of parsed.headers) {
    const name = key.toLowerCase()
    if (!KEPT_HEADERS.includes(name) || name in headers) continue
    if (AUTH_HEADERS.includes(name) && !fromCloudflare(String(value))) continue
    headers[name] = String(value).slice(0, 1000)
  }
  const signals = signalsOf(headers, sender, replyTo, false)
  // An own-domain sender only counts as ours when DMARC proves it.
  signals.ownAddress = own && signals.dmarc === 'pass'
  return {
    headers,
    signals,
    links: linksOf(parsed.html),
    to: addresses(parsed.to),
    cc: addresses(parsed.cc),
    attachments: parsed.attachments.slice(0, 64).map((a, i) => ({
      name: (a.filename || 'Attachment ' + (i + 1)).slice(0, 255),
      type: a.mimeType,
      size:
        typeof a.content === 'string' ? a.content.length : a.content.byteLength,
    })),
  }
}

const OUTGOING = ['sent', 'outbox']

/** An app event for a stored (or about to be stored) message. */
export function toMailEvent(
  row: MessageRecord,
  options: {
    labels: string[]
    addressSource: string
    body: boolean
  },
): MailEvent {
  const outgoing = OUTGOING.includes(row.folder)
  let meta: Partial<Meta> = {}
  try {
    meta = row.meta ? (JSON.parse(row.meta) as Meta) : {}
  } catch {}
  let names: string[] = []
  try {
    names = JSON.parse(row.attachments)
  } catch {}
  const fallbackSignals = signalsOf(
    meta.headers ?? {},
    row.sender,
    row.reply_to,
    outgoing,
  )
  return {
    id: row.id,
    threadId: row.thread_id,
    address: row.address,
    addressSource: options.addressSource,
    folder: row.folder,
    from: outgoing
      ? { address: row.address, name: null }
      : { address: row.sender, name: row.sender_name },
    replyTo: row.reply_to,
    to: meta.to?.length
      ? meta.to
      : row.recipient
          .split(',')
          .map((r) => r.trim().toLowerCase())
          .filter(Boolean),
    cc: meta.cc ?? [],
    subject: row.subject,
    text: options.body ? row.body.slice(0, MAX_TEXT) : '',
    links: options.body ? (meta.links ?? []) : [],
    attachments:
      meta.attachments ?? names.map((name) => ({ name, type: '', size: 0 })),
    headers: meta.headers ?? {},
    signals: meta.signals ?? fallbackSignals,
    labels: options.labels,
    receivedAt: row.created_at,
    outgoing,
  }
}

export const MESSAGE_COLUMNS =
  'm.id,m.address,m.folder,m.sender,m.sender_name,m.recipient,m.subject,m.body,m.created_at,m.thread_id,m.reply_to,m.attachments,m.meta'

/** Loads messages as app events, with labels and address source. */
export async function loadMailEvents(
  db: Store,
  where: string,
  args: (string | number)[],
  body: boolean,
  limit = 50,
) {
  const rows = await db.all<
    MessageRecord & { labels: string | null; source: string | null }
  >(
    `SELECT ${MESSAGE_COLUMNS},
      (SELECT json_group_array(label) FROM message_labels l WHERE l.message_id=m.id) labels,
      (SELECT source FROM addresses a WHERE a.address=m.address) source
    FROM messages m WHERE ${where} ORDER BY m.created_at DESC, m.id DESC LIMIT ?`,
    ...args,
    limit,
  )
  return rows.map((row) =>
    toMailEvent(row, {
      labels: row.labels ? (JSON.parse(row.labels) as string[]) : [],
      addressSource: row.source ?? 'manual',
      body,
    }),
  )
}
