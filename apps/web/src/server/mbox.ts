import type { Store } from '@powerbox/storage'
import { MAX_MESSAGE_BYTES } from '@powerbox/relay-protocol'
import { Problem, type Settings } from './access'
import { addressSql, assertReadAddress, type AccessScope } from './access-scope'
import type { SentContent } from './content'
import { checkStorage } from './limits'
import { ingest, parse } from './mail'

const enc = new TextEncoder()
const dec = new TextDecoder()

export const MAX_IMPORT_BYTES = 50 * 1024 * 1024

type ExportRow = {
  id: string
  address: string
  folder: string
  sender: string
  sender_name: string | null
  recipient: string
  subject: string
  body: string
  created_at: number
  raw_key: string | null
  content_key: string | null
  internet_id: string | null
  reply_id: string | null
}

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

function encodeHeader(value: string): string {
  const clean = value.replace(/[\r\n]+/g, ' ').trim()
  if (/^[\x20-\x7e]*$/.test(clean)) return clean
  return `=?UTF-8?B?${encodeBase64Lines(enc.encode(clean)).replace(/\r\n/g, '')}?=`
}

function rfc2822Date(ms: number): string {
  return new Date(ms).toUTCString().replace('GMT', '+0000')
}

function mboxFromDate(ms: number): string {
  // RFC 4155 ctime format in UTC: "Mon Jan  2 15:04:05 2006"
  const d = new Date(ms)
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ]
  const day = String(d.getUTCDate()).padStart(2, ' ')
  const hh = String(d.getUTCHours()).padStart(2, '0')
  const mm = String(d.getUTCMinutes()).padStart(2, '0')
  const ss = String(d.getUTCSeconds()).padStart(2, '0')
  return `${days[d.getUTCDay()]} ${months[d.getUTCMonth()]} ${day} ${hh}:${mm}:${ss} ${d.getUTCFullYear()}`
}

/** Synthesizes a valid RFC 5322 .eml message from a stored sent message. */
export async function buildSentEml(
  env: Env,
  row: ExportRow,
): Promise<Uint8Array<ArrayBuffer>> {
  const sent = row.content_key
    ? ((await (
        await env.MAIL.get(row.content_key)
      )
        ?.json()
        .catch(() => null)) as SentContent | null | undefined)
    : null
  const text = sent?.text ?? row.body
  const html = sent?.html
  const to = sent?.to?.length ? sent.to.join(', ') : row.recipient
  const cc = sent?.cc?.length ? sent.cc.join(', ') : ''
  const headers: string[] = [
    `From: ${row.sender_name ? `${encodeHeader(row.sender_name)} <${row.sender}>` : row.sender}`,
    `To: ${to}`,
    ...(cc ? [`Cc: ${cc}`] : []),
    `Date: ${rfc2822Date(row.created_at)}`,
    `Subject: ${encodeHeader(row.subject)}`,
    ...(row.internet_id ? [`Message-ID: ${row.internet_id}`] : []),
    ...(row.reply_id ? [`In-Reply-To: ${row.reply_id}`] : []),
    'MIME-Version: 1.0',
  ]

  const attachments = sent?.attachments ?? []
  const altBoundary = `pb-alt-${row.id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 24)}`
  const mixBoundary = `pb-mix-${row.id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 24)}`

  const bodyPart = html
    ? [
        `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
        '',
        `--${altBoundary}`,
        'Content-Type: text/plain; charset=utf-8',
        'Content-Transfer-Encoding: base64',
        '',
        encodeBase64Lines(enc.encode(text)),
        `--${altBoundary}`,
        'Content-Type: text/html; charset=utf-8',
        'Content-Transfer-Encoding: base64',
        '',
        encodeBase64Lines(enc.encode(html)),
        `--${altBoundary}--`,
      ].join('\r\n')
    : [
        'Content-Type: text/plain; charset=utf-8',
        'Content-Transfer-Encoding: base64',
        '',
        encodeBase64Lines(enc.encode(text)),
      ].join('\r\n')

  if (!attachments.length) {
    return enc.encode(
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
    const obj = await env.MAIL.get(att.key)
    if (!obj) continue
    const bytes = new Uint8Array(await obj.arrayBuffer())
    const name = att.name.replace(/[\r\n"\\]+/g, '_')
    parts.push(
      `--${mixBoundary}`,
      `Content-Type: ${att.type || 'application/octet-stream'}; name="${name}"`,
      `Content-Disposition: ${att.inline ? 'inline' : 'attachment'}; filename="${name}"`,
      ...(att.contentId ? [`Content-ID: <${att.contentId}>`] : []),
      'Content-Transfer-Encoding: base64',
      '',
      encodeBase64Lines(bytes),
    )
  }
  parts.push(`--${mixBoundary}--`, '')
  return enc.encode(parts.join('\r\n')) as Uint8Array<ArrayBuffer>
}

/** Loads raw RFC 5322 bytes for any message (received from R2 or synthesized sent). */
export async function messageEml(
  env: Env,
  row: ExportRow,
): Promise<Uint8Array<ArrayBuffer> | null> {
  if (row.raw_key) {
    const obj = await env.MAIL.get(row.raw_key)
    if (obj) return new Uint8Array(await obj.arrayBuffer())
    return null
  }
  return buildSentEml(env, row)
}

/** Escapes `From ` lines per mboxrd so messages round-trip losslessly. */
export function escapeMboxrd(raw: string): string {
  return raw.replace(/\r\n/g, '\n').replace(/^(>*From )/gm, '>$1')
}

/** Unescapes mboxrd `>From ` lines back to original message bytes. */
export function unescapeMboxrd(raw: string): string {
  return raw.replace(/^>(>*From )/gm, '$1')
}

/**
 * Splits an .mbox (or single .eml) buffer into individual raw RFC 5322
 * messages. Recognizes standard mbox `From <addr> <date>` separator lines.
 */
export function splitMbox(input: Uint8Array): Uint8Array[] {
  const text = dec
    .decode(input)
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
  if (!text.trim()) return []
  const lines = text.split('\n')
  const isStrictFrom = (line: string) =>
    /^From \S+ (?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2} \d{2}:\d{2}:\d{2}(?: [+-]\d{4}| [A-Z]{2,5})? \d{4}$/.test(
      line,
    )
  const isSeparator = (line: string) =>
    isStrictFrom(line) ||
    /^From \S+ .+\d{4}$/.test(line) ||
    /^From \S+ \w{3} \w{3}\s+\d+ /.test(line)
  if (!isSeparator(lines[0])) {
    return [enc.encode(text.replace(/\n/g, '\r\n'))]
  }
  const messages: Uint8Array[] = []
  let current: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (
      (isSeparator(line) && (i === 0 || lines[i - 1] === '')) ||
      (i > 0 && isStrictFrom(line))
    ) {
      if (current.length) {
        const body = unescapeMboxrd(current.join('\n')).replace(/\n+$/, '')
        if (body.trim())
          messages.push(enc.encode(body.replace(/\n/g, '\r\n') + '\r\n'))
        current = []
      }
      continue
    }
    current.push(line)
  }
  if (current.length) {
    const body = unescapeMboxrd(current.join('\n')).replace(/\n+$/, '')
    if (body.trim())
      messages.push(enc.encode(body.replace(/\n/g, '\r\n') + '\r\n'))
  }
  return messages
}

/** Streams an RFC 4155 / mboxrd archive of matching workspace messages. */
export async function exportMbox(
  env: Env,
  db: Store,
  filters: {
    folder?: string
    address?: string
    domain?: string
    accessScope?: AccessScope
  } = {},
): Promise<ReadableStream<Uint8Array>> {
  const where: string[] = ["folder <> 'outbox'"]
  const params: string[] = []
  if (filters.accessScope && !filters.accessScope.unrestricted) {
    if (filters.address) {
      assertReadAddress(filters.accessScope, filters.address, 403)
    }
    const allowed = addressSql(filters.accessScope, 'address')
    if (allowed) {
      where.push(allowed.sql)
      params.push(...allowed.args)
    }
  }
  if (filters.folder) {
    where.push('folder = ?')
    params.push(filters.folder)
  }
  if (filters.address) {
    where.push('lower(address) = lower(?)')
    params.push(filters.address)
  }
  if (filters.domain) {
    where.push('lower(address) LIKE ?')
    params.push('%@' + filters.domain.toLowerCase())
  }
  const rows = await db.all<ExportRow>(
    `SELECT id, address, folder, sender, sender_name, recipient, subject, body,
            created_at, raw_key, content_key, internet_id, reply_id
     FROM messages
     WHERE ${where.join(' AND ')}
     ORDER BY created_at ASC, id ASC`,
    ...params,
  )
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for (const row of rows) {
          const bytes = await messageEml(env, row)
          if (!bytes) continue
          const envelopeSender =
            row.sender.replace(/\s+/g, '') || 'MAILER-DAEMON'
          const header = `From ${envelopeSender} ${mboxFromDate(row.created_at)}\n`
          const body = escapeMboxrd(dec.decode(bytes)).replace(/\n?$/, '\n\n')
          controller.enqueue(enc.encode(header + body))
        }
        controller.close()
      } catch (err) {
        controller.error(err)
      }
    },
  })
}

export type ImportFolder = 'inbox' | 'archive' | 'sent' | 'trash'

export type ImportResult = {
  imported: number
  skipped: number
  errors: string[]
}

/** Imports one .eml or multi-message .mbox payload into the workspace. */
export async function importMail(
  env: Settings,
  db: Store,
  input: {
    bytes: Uint8Array
    format: 'mbox' | 'eml'
    address?: string
    folder?: ImportFolder
  },
): Promise<ImportResult> {
  if (!input.bytes.byteLength)
    throw new Problem(400, 'The uploaded file is empty.')
  if (input.bytes.byteLength > MAX_IMPORT_BYTES)
    throw new Problem(413, 'Import files are limited to 50 MB at a time.')
  await checkStorage(env, db, input.bytes.byteLength)

  const domainRows = await db.all<{ name: string; account_id: string }>(
    'SELECT name, account_id FROM domains',
  )
  const domains = new Map(
    domainRows.map((d) => [d.name.toLowerCase(), d.account_id]),
  )
  if (!domains.size)
    throw new Problem(400, 'Connect a domain before importing mail.')

  const fallbackAddress = input.address?.trim().toLowerCase() || null
  if (fallbackAddress) {
    const dom = fallbackAddress.split('@')[1] ?? ''
    if (!domains.has(dom))
      throw new Problem(
        400,
        `Connect ${dom || 'that domain'} before importing into ${fallbackAddress}.`,
      )
  }

  const rawList =
    input.format === 'eml' ? [input.bytes] : splitMbox(input.bytes)
  if (!rawList.length)
    throw new Problem(400, 'No messages were found in this file.')

  const folder: ImportFolder = input.folder ?? 'archive'
  let imported = 0
  let skipped = 0
  const errors: string[] = []

  for (let i = 0; i < rawList.length; i++) {
    const raw = rawList[i]
    if (raw.byteLength > MAX_MESSAGE_BYTES) {
      skipped++
      if (errors.length < 10)
        errors.push(`Message ${i + 1}: exceeds the 8 MiB mailbox limit`)
      continue
    }
    const buf = raw.slice().buffer
    const parsed = await parse(buf).catch(() => null)
    if (!parsed) {
      skipped++
      if (errors.length < 10)
        errors.push(`Message ${i + 1}: unable to parse MIME message`)
      continue
    }

    // Pick a target address belonging to one of this workspace's domains.
    const candidates: string[] = []
    if (fallbackAddress) candidates.push(fallbackAddress)
    for (const r of parsed.to ?? [])
      if ('address' in r && r.address) candidates.push(r.address.toLowerCase())
    for (const r of parsed.cc ?? [])
      if ('address' in r && r.address) candidates.push(r.address.toLowerCase())
    if (parsed.from && 'address' in parsed.from && parsed.from.address)
      candidates.push(parsed.from.address.toLowerCase())

    const target = candidates.find((a) => domains.has(a.split('@')[1] ?? ''))
    if (!target) {
      skipped++
      if (errors.length < 10)
        errors.push(
          `Message ${i + 1}: no recipient matches a connected domain (choose a target address)`,
        )
      continue
    }
    const accountId = domains.get(target.split('@')[1]!)!
    const from =
      (parsed.from && 'address' in parsed.from && parsed.from.address) ||
      'unknown@import.invalid'

    const hash = await crypto.subtle.digest('SHA-256', buf)
    const digest = Array.from(new Uint8Array(hash), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join('')
    const id = target + '/' + digest
    const [exists] = await db.all('SELECT 1 FROM messages WHERE id=?', id)
    if (exists) {
      skipped++
      continue
    }
    const result = await ingest(
      env,
      { from, to: target, raw: buf, imported: true, folder, unread: 0 },
      accountId,
      undefined,
      db,
    )
    if (result.reject) {
      skipped++
      if (errors.length < 10) errors.push(`Message ${i + 1}: ${result.reject}`)
    } else {
      imported++
    }
  }
  return { imported, skipped, errors }
}
