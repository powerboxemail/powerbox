import type { Store } from '@powerbox/storage'
import { MAX_ATTACHMENTS, MAX_RECIPIENTS } from '@powerbox/relay-protocol'
import edition from '#edition'
import { Problem, type Settings } from './access'
import {
  assertReadAddress,
  assertSendAddress,
  assertWriteAddress,
  canWriteAddress,
  type AccessScope,
} from './access-scope'
import type { Account } from './accounts'
import {
  assertApiKeyAddress,
  assertApiKeyRecipients,
  type ApiKeyRecord,
} from './api-keys'
import {
  loadContent,
  messageRow,
  proxied,
  type MessageRow,
  type SentContent,
  type StoredAttachment,
} from './content'
import type { Actor } from './edition'
import { escapeHtml, htmlToText, sanitizeHtml, textToHtml } from './html'
import { checkSendLimits, checkStorage } from './limits'
import { parse, SendFailed, sendDraft, type SendInput } from './mail'
import { preview } from './preview'
import { recordSync } from './sync'
import type { MailTransport, OutgoingAttachment } from './transport'

/**
 * Drafts: any number per owner, autosaved with a version so two windows
 * can't silently overwrite each other. Attachments upload to R2 while you
 * write. Sending always uses the stored draft, cleaned on the server.
 */

export type DraftContent = {
  id: string
  from: string
  to: string
  cc: string
  bcc: string
  subject: string
  html: string
  parent?: string
  /** The message this draft forwards. */
  forward?: string
}
export type Upload = {
  id: string
  name: string
  type: string
  size: number
}
export type DraftRecord = DraftContent & {
  version: number
  updatedAt: number
  attachments: Upload[]
  /** When it's set to go out, if it's scheduled. It can't be edited until that's cancelled. */
  scheduled?: { at: number; state: ScheduleState; error: string | null }
}
export type ScheduleState = 'scheduled' | 'sending' | 'failed'

/** Cloudflare accepts 25 MiB per message; leave room for the body and encoding. */
export const MAX_ATTACHMENT_BYTES = 18 * 1024 * 1024
const MAX_HTML = 1024 * 1024
const uploadKey = (id: string) => 'uploads/' + id

type Row = { id: string; content: string; version: number; updated_at: number }

function toContent(id: string, raw: string): DraftContent {
  const c = JSON.parse(raw) as Partial<DraftContent> & { body?: string }
  return {
    id,
    from: c.from ?? '',
    to: c.to ?? '',
    cc: c.cc ?? '',
    bcc: c.bcc ?? '',
    subject: c.subject ?? '',
    // Drafts saved before rich text kept a plain body.
    html:
      c.html ??
      (c.body
        ? escapeHtml(c.body)
            .split('\n')
            .map((l) => `<div>${l || '<br>'}</div>`)
            .join('')
        : ''),
    ...(c.parent ? { parent: c.parent } : {}),
    ...(c.forward ? { forward: c.forward } : {}),
  }
}

async function uploadsOf(db: Store, draftId: string) {
  return db.all<Upload>(
    'SELECT id,name,type,size FROM uploads WHERE draft_id=? ORDER BY created_at',
    draftId,
  )
}

export async function listDrafts(db: Store, owner: string) {
  const rows = await db.all<Row>(
    `SELECT id,content,version,updated_at FROM drafts
    WHERE owner=? AND id NOT IN (SELECT draft_id FROM scheduled_sends)
    ORDER BY updated_at DESC LIMIT 200`,
    owner,
  )
  return rows.map(summaryOf)
}

/** A draft as a list shows it. */
export function summaryOf(r: { id: string; content: string; updated_at: number }) {
  const c = toContent(r.id, r.content)
  return {
    id: r.id,
    from: c.from,
    to: c.to,
    subject: c.subject,
    snippet: htmlToText(c.html).replace(/\s+/g, ' ').slice(0, 140),
    updatedAt: r.updated_at,
  }
}

/** Refuses to change a draft that's waiting to be sent. */
async function assertUnlocked(db: Store, id: string) {
  const [row] = await db.all<{ state: ScheduleState }>(
    'SELECT state FROM scheduled_sends WHERE draft_id=?',
    id,
  )
  if (row) throw locked(row.state)
}
const locked = (state: ScheduleState) =>
  new Problem(
    409,
    state === 'sending'
      ? 'This message is being sent.'
      : 'This message is scheduled. Cancel the schedule to change it.',
  )

export async function getDraft(
  db: Store,
  owner: string,
  id: string,
): Promise<DraftRecord> {
  const [row] = await db.all<Row>(
    'SELECT id,content,version,updated_at FROM drafts WHERE id=? AND owner=?',
    id,
    owner,
  )
  if (!row) throw new Problem(404, 'This draft no longer exists.')
  const [attachments, [scheduled]] = await Promise.all([
    uploadsOf(db, row.id),
    db.all<{ at: number; state: ScheduleState; error: string | null }>(
      'SELECT send_at at,state,error FROM scheduled_sends WHERE draft_id=?',
      row.id,
    ),
  ])
  return {
    ...toContent(row.id, row.content),
    version: row.version,
    updatedAt: row.updated_at,
    attachments,
    ...(scheduled ? { scheduled } : {}),
  }
}

/**
 * Saves a draft. `version` is the version the editor last saw: if the draft
 * changed since (another window), nothing is saved and 409 says so.
 */
export async function saveDraft(
  db: Store,
  owner: string,
  content: DraftContent,
  version: number | null,
  accessScope?: AccessScope,
) {
  if (content.html.length > MAX_HTML)
    throw new Problem(413, 'This message is too long to save.')
  if (accessScope && !accessScope.unrestricted && content.from.trim()) {
    assertWriteAddress(accessScope, content.from)
  }
  const json = JSON.stringify({ ...content, id: undefined })
  const now = Date.now()
  if (version === null) {
    const created = await db.run(
      'INSERT INTO drafts(id,owner,content,version,updated_at) VALUES (?,?,?,1,?) ON CONFLICT(id) DO NOTHING',
      content.id,
      owner,
      json,
      now,
    )
    if (!created)
      throw new Problem(409, 'This draft was changed in another window.')
    await recordSync(db, 'draft', content.id, 'upsert', { version: 1 }, now, {
      address: content.from || null,
      owner,
    })
    return { version: 1, updatedAt: now }
  }
  const changed = await db.run(
    `UPDATE drafts SET content=?, version=version+1, updated_at=? WHERE id=? AND owner=? AND version=?
    AND NOT EXISTS (SELECT 1 FROM scheduled_sends s WHERE s.draft_id=drafts.id)`,
    json,
    now,
    content.id,
    owner,
    version,
  )
  if (!changed) {
    await assertUnlocked(db, content.id)
    const [exists] = await db.all(
      'SELECT 1 FROM drafts WHERE id=? AND owner=?',
      content.id,
      owner,
    )
    throw new Problem(
      exists ? 409 : 404,
      exists
        ? 'This draft was changed in another window. Reload it to continue.'
        : 'This draft no longer exists.',
    )
  }
  await recordSync(
    db,
    'draft',
    content.id,
    'upsert',
    { version: version + 1 },
    now,
    { address: content.from || null, owner },
  )
  return { version: version + 1, updatedAt: now }
}

export async function deleteDraft(
  env: Env,
  db: Store,
  owner: string,
  id: string,
) {
  const files = await db.all<{ id: string }>(
    'SELECT id FROM uploads WHERE draft_id=? AND owner=?',
    id,
    owner,
  )
  if (files.length) await env.MAIL.delete(files.map((f) => uploadKey(f.id)))
  await db.run('DELETE FROM uploads WHERE draft_id=? AND owner=?', id, owner)
  const deleted = await db.run(
    'DELETE FROM drafts WHERE id=? AND owner=?',
    id,
    owner,
  )
  await db.run(
    'DELETE FROM scheduled_sends WHERE draft_id=? AND owner=?',
    id,
    owner,
  )
  if (deleted)
    await recordSync(db, 'draft', id, 'delete', null, Date.now(), { owner })
}

const signatureBlock = (html: string | null) =>
  html ? `<div data-signature="">-- <br>${html}</div>` : ''

export type DraftMode = 'reply' | 'replyAll' | 'forward'

const bare = (cid: string) => cid.trim().replace(/^<|>$/g, '').toLowerCase()
/** Addresses in a stored recipient field, without validating them. */
const addressesIn = (field: string) => [
  ...new Set(
    (field.match(/[^\s<>,;"]+@[^\s<>,;"]+/g) ?? []).map((a) => a.toLowerCase()),
  ),
]
const listOf = (value: unknown) =>
  Array.isArray(value)
    ? value
        .filter((v): v is string => typeof v === 'string')
        .map((v) => v.toLowerCase())
    : []

/** Who a message went to: To and Cc, from what powerbox stored or the original. */
async function participantsOf(
  env: Env,
  row: MessageRow,
  stored: { recipient: string; meta: string | null },
): Promise<{ to: string[]; cc: string[] }> {
  if (!row.raw_key) {
    const sent = row.content_key
      ? ((await (
          await env.MAIL.get(row.content_key)
        )
          ?.json()
          .catch(() => null)) as SentContent | null | undefined)
      : null
    return sent
      ? { to: listOf(sent.to), cc: listOf(sent.cc) }
      : { to: addressesIn(stored.recipient), cc: [] }
  }
  try {
    const meta = JSON.parse(stored.meta ?? '') as { to?: unknown; cc?: unknown }
    if (Array.isArray(meta.to))
      return { to: listOf(meta.to), cc: listOf(meta.cc) }
  } catch {}
  // Mail from before powerbox kept metadata: read the original's headers.
  const object = await env.MAIL.get(row.raw_key)
  const parsed = object
    ? await parse(await object.arrayBuffer()).catch(() => null)
    : null
  const addresses = (list?: { address?: string }[]) =>
    (list ?? [])
      .map((a) => a.address?.toLowerCase())
      .filter((a): a is string => !!a)
  return { to: addresses(parsed?.to), cc: addresses(parsed?.cc) }
}

/**
 * When the original was sent, as Gmail writes it ("Sun, Nov 29, 2026 at
 * 8:47 PM"), in the writer's time zone. Without a valid one it says UTC.
 */
export function quoteDate(at: number, timeZone?: string) {
  let zone = 'UTC'
  if (timeZone)
    try {
      zone = new Intl.DateTimeFormat('en-US', { timeZone }).resolvedOptions()
        .timeZone
    } catch {}
  const day = new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: zone,
  }).format(at)
  const time = new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    timeZone: zone,
  })
    .format(at)
    .replace(/[\u202f\u00a0]/g, ' ')
  return `${day} at ${time}${zone === 'UTC' ? ' UTC' : ''}`
}

/*
 * Quotes use Gmail's markup (gmail_quote, gmail_attr), which most mail apps
 * recognise: they fold the quoted text away instead of showing it in full.
 */
const QUOTE_STYLE =
  'margin:0 0 0 .8ex;border-left:1px #ccc solid;padding-left:1ex'

/**
 * A new draft, with the sender's signature and, for a reply or forward, the
 * original. Reply goes to the sender (or, for mail you sent, to its
 * recipients); Reply all adds everyone else on it except you. A reply brings
 * the original's inline images along so the quote shows them; a forward also
 * brings every attachment. Both stay within the per-message limits and say
 * which files they left out.
 */
export async function newDraft(
  env: Settings,
  db: Store,
  owner: string,
  input: {
    /** The draft's id, when a window is already open for it. */
    id?: string
    from?: string
    to?: string
    subject?: string
    parent?: string
    mode?: DraftMode
    /** The writer's IANA time zone, for the quote's date. */
    timeZone?: string
    /** Enforced mailbox access scope, when present. */
    accessScope?: AccessScope
  },
) {
  const { parent, accessScope } = input
  // Someone is waiting to write, so nothing here waits its turn needlessly.
  const [all, original, details] = await Promise.all([
    db.all<{ address: string; signature: string | null; active: number }>(
      'SELECT address,signature,active FROM addresses ORDER BY address',
    ),
    parent ? messageRow(db, parent, owner) : null,
    parent
      ? db.all<{
          address: string
          sender: string
          sender_name: string | null
          reply_to: string | null
          recipient: string
          subject: string
          created_at: number
          meta: string | null
        }>(
          'SELECT address,sender,sender_name,reply_to,recipient,subject,created_at,meta FROM messages WHERE id=?',
          parent,
        )
      : [],
  ])
  const addresses = all.filter(
    (a) =>
      a.active &&
      (!accessScope ||
        accessScope.unrestricted ||
        canWriteAddress(accessScope, a.address)),
  )
  if (accessScope && !accessScope.unrestricted && input.from?.trim()) {
    assertWriteAddress(accessScope, input.from)
  }
  const primaryFrom = accessScope?.primary
    ? addresses.find((a) => a.address.toLowerCase() === accessScope.primary)
        ?.address
    : undefined
  let from =
    addresses.find((a) => a.address.toLowerCase() === input.from?.toLowerCase())
      ?.address ??
    primaryFrom ??
    addresses[0]?.address ??
    ''
  let to = input.to ?? ''
  let cc = ''
  let subject = input.subject ?? ''
  let quote = ''
  let notice: string | undefined
  let link: { parent: string } | { forward: string } | {} = {}
  let files: Carried[] = []
  if (original) {
    const mode = input.mode ?? 'reply'
    const row = original
    const meta = details[0]
    if (!meta) throw new Problem(404, 'Message unavailable.')
    if (accessScope && !accessScope.unrestricted) {
      assertReadAddress(accessScope, meta.address)
      if (mode !== 'forward') assertWriteAddress(accessScope, meta.address)
    }
    if (row.folder === 'outbox')
      throw new Problem(409, 'This message is still in the Outbox.')
    const outgoing = !row.raw_key
    from =
      mode === 'forward' &&
      accessScope &&
      !accessScope.unrestricted &&
      !canWriteAddress(accessScope, meta.address)
        ? from
        : meta.address
    // In team workspaces, Reply All only omits the replying mailbox so CC'd teammates
    // on the same domain stay included. In self-hosted single-owner mode, all workspace
    // addresses belong to the same owner.
    const mine = edition.member
      ? new Set([meta.address.toLowerCase()])
      : new Set(all.map((a) => a.address.toLowerCase()))
    const forward = mode === 'forward'
    const [people, quoted] = await Promise.all([
      participantsOf(env, row, meta),
      loadContent(env, row).then((c) => quotedContent(env, c, forward)),
    ])
    files = quoted.files
    if (quoted.skipped.length)
      notice = `Left out ${quoted.skipped.join(', ')}: a message can carry at most ${MAX_ATTACHMENTS} files and 18 MB.`
    const when = quoteDate(meta.created_at, input.timeZone)
    const who = outgoing
      ? escapeHtml(meta.address)
      : meta.sender_name
        ? `${escapeHtml(meta.sender_name)} &lt;${escapeHtml(meta.sender)}&gt;`
        : escapeHtml(meta.sender)
    if (forward) {
      link = { forward: row.id }
      subject =
        subject ||
        (/^fwd?:/i.test(meta.subject) ? meta.subject : 'Fwd: ' + meta.subject)
      const lines = [
        '---------- Forwarded message ---------',
        `From: ${who}`,
        `Date: ${when}`,
        `Subject: ${escapeHtml(meta.subject)}`,
        `To: ${escapeHtml(people.to.join(', '))}`,
        ...(people.cc.length
          ? [`Cc: ${escapeHtml(people.cc.join(', '))}`]
          : []),
      ]
      quote = `<div><br></div><div class="gmail_quote"><div class="gmail_attr">${lines.join('<br>')}<br></div><div><br></div>${quoted.html}</div>`
    } else {
      link = { parent: row.id }
      subject =
        subject ||
        (/^re:/i.test(meta.subject) ? meta.subject : 'Re: ' + meta.subject)
      const others = (list: string[]) => list.filter((a) => !mine.has(a))
      const primary = outgoing
        ? people.to.length
          ? people.to
          : addressesIn(meta.recipient)
        : [(meta.reply_to || meta.sender).toLowerCase()]
      const toList = [
        ...new Set(others(primary).length ? others(primary) : primary),
      ]
      const ccList =
        mode === 'replyAll'
          ? [
              ...new Set(
                others(
                  outgoing ? people.cc : [...people.to, ...people.cc],
                ).filter((a) => !toList.includes(a)),
              ),
            ]
          : []
      to = to || toList.join(', ')
      cc = ccList.join(', ')
      quote = `<div><br></div><div class="gmail_quote"><div class="gmail_attr">On ${when}, ${who} wrote:<br></div><blockquote class="gmail_quote" style="${QUOTE_STYLE}">${quoted.html}</blockquote></div>`
    }
  }
  const signature = addresses.find((a) => a.address === from)?.signature ?? null
  const draft: DraftContent = {
    id: input.id ?? crypto.randomUUID(),
    from,
    to,
    cc,
    bcc: '',
    subject: subject.slice(0, 500),
    html: `<div><br></div>${signatureBlock(signature)}${quote}`,
    ...link,
  }
  const saved = await saveDraft(db, owner, draft, null)
  const attachments = await Promise.all(
    files.map(async ({ id, part, bytes }, i) => {
      const upload: Upload = {
        id,
        name: cleanName(part.name),
        type: /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(part.type)
          ? part.type.toLowerCase()
          : 'application/octet-stream',
        size: bytes.byteLength,
      }
      await env.MAIL.put(uploadKey(id), bytes, {
        httpMetadata: { contentType: part.type },
      })
      await db.run(
        'INSERT INTO uploads(id,owner,draft_id,name,type,size,created_at) VALUES (?,?,?,?,?,?,?)',
        id,
        owner,
        draft.id,
        upload.name,
        upload.type,
        upload.size,
        // They're listed by when they were added: keep the original's order.
        saved.updatedAt + i,
      )
      return upload
    }),
  )
  const record: DraftRecord = { ...draft, ...saved, attachments }
  return { ...record, ...(notice ? { notice } : {}) }
}

type Part = Awaited<ReturnType<typeof loadContent>>['parts'][number]
type Carried = { id: string; part: Part; bytes: ArrayBuffer }

/** A quote longer than this falls back to the original's text, so the draft still saves. */
const MAX_QUOTE = MAX_HTML - 64 * 1024

/**
 * The original's HTML to quote, and the files the new draft carries. Inline
 * images become uploads of the draft, so the quote shows them and they're
 * sent again; remote images show through the image proxy and go out with
 * their original addresses. A forward also carries every other file. What
 * doesn't fit the per-message limits is left out, and named. An original
 * too long to quote whole is quoted as plain text.
 */
async function quotedContent(
  env: Settings,
  content: Awaited<ReturnType<typeof loadContent>>,
  forward: boolean,
) {
  const ids = new Map(content.parts.map((part) => [part, crypto.randomUUID()]))
  const images = new Map(
    content.parts
      .filter((p) => p.contentId && p.type.toLowerCase().startsWith('image/'))
      .map((p) => [p.contentId!, p]),
  )
  let source = content.html ?? textToHtml(content.text)
  const render = async (allowed: Set<Part> | null) => {
    const used = new Set<Part>()
    const { html } = await sanitizeHtml(source, {
      mode: 'display',
      remote: true,
      proxy: (url) => proxied(env, url),
      cid: (cid) => {
        const part = images.get(bare(cid))
        if (!part || (allowed && !allowed.has(part))) return null
        used.add(part)
        return '/api/upload?id=' + ids.get(part)
      },
    })
    return { html, used }
  }
  let { html, used } = await render(null)
  if (html.length > MAX_QUOTE) {
    source = textToHtml(content.text.slice(0, MAX_QUOTE / 6))
    ;({ html, used } = await render(null))
  }
  const wanted = forward
    ? content.parts
    : content.parts.filter((p) => used.has(p))
  const files: Carried[] = []
  const skipped: string[] = []
  let bytes = 0
  for (const part of wanted) {
    const data = await part.load().catch(() => null)
    if (
      !data ||
      files.length >= MAX_ATTACHMENTS ||
      bytes + data.byteLength > MAX_ATTACHMENT_BYTES
    ) {
      skipped.push(part.name)
      continue
    }
    files.push({ id: ids.get(part)!, part, bytes: data })
    bytes += data.byteLength
  }
  if (files.length < wanted.length)
    ({ html } = await render(new Set(files.map((f) => f.part))))
  return { html, files, skipped }
}

/* Uploads ----------------------------------------------------------------- */

const cleanName = (name: string) =>
  name
    .replace(/[\u0000-\u001f\u007f"\\/<>:*?|]+/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 200) || 'file'

/** Streams one attachment into R2, enforcing the per-message limits. */
export async function saveUpload(
  env: Env,
  db: Store,
  owner: string,
  draftId: string,
  file: {
    name: string
    type: string
    size: number
    body: ReadableStream | null
  },
) {
  const [draft] = await db.all(
    'SELECT 1 FROM drafts WHERE id=? AND owner=?',
    draftId,
    owner,
  )
  if (!draft) throw new Problem(404, 'Save the draft before attaching files.')
  await assertUnlocked(db, draftId)
  const [used] = await db.all<{ n: number; bytes: number }>(
    'SELECT count(*) n, coalesce(sum(size),0) bytes FROM uploads WHERE draft_id=?',
    draftId,
  )
  if ((used?.n ?? 0) >= MAX_ATTACHMENTS)
    throw new Problem(
      413,
      `A message can have at most ${MAX_ATTACHMENTS} attachments.`,
    )
  if (!Number.isFinite(file.size) || file.size <= 0)
    throw new Problem(411, 'The file is empty or its size is unknown.')
  if ((used?.bytes ?? 0) + file.size > MAX_ATTACHMENT_BYTES)
    throw new Problem(413, 'Attachments are limited to 18 MB per message.')
  await checkStorage(env as Settings, db, file.size)
  if (!file.body) throw new Problem(400, 'No file received.')
  const type = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(file.type)
    ? file.type.toLowerCase()
    : 'application/octet-stream'
  const id = crypto.randomUUID()
  // FixedLengthStream makes R2 reject a body that isn't exactly `size` bytes.
  const fixed = new FixedLengthStream(file.size)
  const piping = file.body.pipeTo(fixed.writable)
  try {
    await Promise.all([
      env.MAIL.put(uploadKey(id), fixed.readable, {
        httpMetadata: { contentType: type },
      }),
      piping,
    ])
  } catch {
    await env.MAIL.delete(uploadKey(id)).catch(() => {})
    throw new Problem(400, 'The upload was interrupted. Try again.')
  }
  await db.run(
    'INSERT INTO uploads(id,owner,draft_id,name,type,size,created_at) VALUES (?,?,?,?,?,?,?)',
    id,
    owner,
    draftId,
    cleanName(file.name),
    type,
    file.size,
    Date.now(),
  )
  return {
    id,
    name: cleanName(file.name),
    type,
    size: file.size,
  } satisfies Upload
}

/** Stores an in-memory attachment buffer into R2 for a draft (used by MCP attach_to_draft). */
export async function saveUploadBytes(
  env: Env,
  db: Store,
  owner: string,
  draftId: string,
  file: {
    name: string
    type: string
    bytes: Uint8Array
  },
) {
  const [draft] = await db.all(
    'SELECT 1 FROM drafts WHERE id=? AND owner=?',
    draftId,
    owner,
  )
  if (!draft) throw new Problem(404, 'Save the draft before attaching files.')
  await assertUnlocked(db, draftId)
  const [used] = await db.all<{ n: number; bytes: number }>(
    'SELECT count(*) n, coalesce(sum(size),0) bytes FROM uploads WHERE draft_id=?',
    draftId,
  )
  if ((used?.n ?? 0) >= MAX_ATTACHMENTS)
    throw new Problem(
      413,
      `A message can have at most ${MAX_ATTACHMENTS} attachments.`,
    )
  const size = file.bytes.byteLength
  if (size <= 0) throw new Problem(400, 'Attachment content is empty.')
  if ((used?.bytes ?? 0) + size > MAX_ATTACHMENT_BYTES)
    throw new Problem(413, 'Attachments are limited to 18 MB per message.')
  await checkStorage(env as Settings, db, size)
  const type = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(file.type)
    ? file.type.toLowerCase()
    : 'application/octet-stream'
  const id = crypto.randomUUID()
  await env.MAIL.put(uploadKey(id), file.bytes, {
    httpMetadata: { contentType: type },
  })
  const name = cleanName(file.name)
  await db.run(
    'INSERT INTO uploads(id,owner,draft_id,name,type,size,created_at) VALUES (?,?,?,?,?,?,?)',
    id,
    owner,
    draftId,
    name,
    type,
    size,
    Date.now(),
  )
  return { id, name, type, size } satisfies Upload
}

export async function getUpload(
  env: Env,
  db: Store,
  owner: string,
  id: string,
  /** For the previewer (see preview.ts), with the range it asked for. */
  previewed?: { range: string | null },
) {
  const [row] = await db.all<Upload>(
    'SELECT id,name,type,size FROM uploads WHERE id=? AND owner=?',
    id,
    owner,
  )
  const object = row && (await env.MAIL.get(uploadKey(row.id)))
  if (!row || !object) throw new Problem(404, 'File unavailable.')
  if (previewed)
    return preview(
      { ...row, bytes: new Uint8Array(await object.arrayBuffer()) },
      previewed.range,
    )
  const image = /^image\/(?:png|gif|jpe?g|webp|avif|bmp)$/.test(row.type)
  return new Response(object.body, {
    headers: {
      'Content-Type': image ? row.type : 'application/octet-stream',
      'Content-Disposition':
        (image ? 'inline' : 'attachment') +
        "; filename*=UTF-8''" +
        encodeURIComponent(row.name),
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'private, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

export async function deleteUpload(
  env: Env,
  db: Store,
  owner: string,
  id: string,
) {
  const [row] = await db.all<{ draft_id: string }>(
    'SELECT draft_id FROM uploads WHERE id=? AND owner=?',
    id,
    owner,
  )
  if (row) await assertUnlocked(db, row.draft_id)
  const changed = await db.run(
    'DELETE FROM uploads WHERE id=? AND owner=?',
    id,
    owner,
  )
  if (changed) await env.MAIL.delete(uploadKey(id))
}

/* Sending ----------------------------------------------------------------- */

const EMAIL =
  /^[^\s@<>(),;:"[\]\\]+@[^\s@<>(),;:"[\]\\]+\.[^\s@<>(),;:"[\]\\]+$/

/** Addresses from a recipient field: commas, semicolons or spaces, with or without names. */
export function recipients(field: string) {
  const found = field.match(/[^\s<>,;"]+@[^\s<>,;"]+/g) ?? []
  const list = [...new Set(found.map((a) => a.toLowerCase()))]
  for (const a of list)
    if (!EMAIL.test(a) || a.length > 254)
      throw new Problem(400, `${a} isn’t a valid address.`)
  return list
}

const UPLOAD_SRC = /^\/api\/upload\?id=([0-9a-f-]{36})$/

/** The original address of an image shown through the image proxy. */
function unproxied(src: string) {
  if (!src.startsWith('/api/image?')) return null
  const url = new URLSearchParams(src.slice('/api/image?'.length)).get('u')
  return url && /^https?:\/\/[^\s]+$/i.test(url) && URL.canParse(url)
    ? url
    : null
}

/**
 * Checks everything about a draft that would stop it from being sent, and
 * returns what to send: its recipients, its HTML cleaned for sending, and the
 * plain text made from that. `inline` lists the uploads the HTML shows.
 */
export async function composeDraft(
  db: Store,
  draft: DraftRecord,
  apiKey?: ApiKeyRecord,
) {
  const to = recipients(draft.to)
  const cc = recipients(draft.cc)
  const bcc = recipients(draft.bcc)
  if (!to.length) throw new Problem(400, 'Add at least one recipient.')
  // Checked on the very addresses the message goes to.
  assertApiKeyAddress(apiKey, draft.from)
  assertApiKeyRecipients(apiKey, [...to, ...cc, ...bcc])
  if (to.length + cc.length + bcc.length > MAX_RECIPIENTS)
    throw new Problem(
      400,
      `A message can have at most ${MAX_RECIPIENTS} recipients.`,
    )
  const [address] = await db.all(
    'SELECT 1 FROM addresses WHERE address=? AND active=1',
    draft.from,
  )
  if (!address) throw new Problem(403, 'Choose a configured sender address.')
  const files = new Map(draft.attachments.map((a) => [a.id, a]))
  const inline = new Set<string>()
  const clean = await sanitizeHtml(draft.html, {
    mode: 'outgoing',
    upload: (src) => {
      const original = unproxied(src)
      if (original) return original
      const match = UPLOAD_SRC.exec(src)
      const file = match && files.get(match[1])
      if (!file || !file.type.startsWith('image/')) return null
      inline.add(file.id)
      return `cid:${file.id}@powerbox`
    },
  })
  const { html, images } = embeddedImages(
    // The editor's signature marker isn't needed in the sent mail.
    clean.html.replace(/\sdata-signature(="")?/g, ''),
    MAX_ATTACHMENTS - draft.attachments.length,
  )
  const text = htmlToText(html)
  if (!text && !inline.size && !images.length && !draft.attachments.length)
    throw new Problem(400, 'Write a message before sending.')
  return { to, cc, bcc, html, text, inline, images }
}

type EmbeddedImage = { id: string; name: string; type: string; content: Uint8Array }

/**
 * Pictures written into the HTML itself, like a logo in a signature, as
 * inline attachments. Gmail and Outlook don't show data: images.
 */
export function embeddedImages(html: string, room: number) {
  const found = new Map<string, EmbeddedImage>()
  const out = html.replace(
    /\bsrc="data:image\/(png|gif|jpe?g|webp|bmp);base64,([a-z0-9+/=\s]+)"/gi,
    (whole, kind: string, data: string) => {
      const key = data.replace(/\s+/g, '')
      let image = found.get(key)
      if (!image) {
        if (found.size >= room) return whole
        let bytes: string
        try {
          bytes = atob(key)
        } catch {
          return whole
        }
        const type = kind.toLowerCase() === 'jpg' ? 'jpeg' : kind.toLowerCase()
        image = {
          id: crypto.randomUUID(),
          name: `image-${found.size + 1}.${type === 'jpeg' ? 'jpg' : type}`,
          type: 'image/' + type,
          content: Uint8Array.from(bytes, (c) => c.charCodeAt(0)),
        }
        found.set(key, image)
      }
      return `src="cid:${image.id}@powerbox"`
    },
  )
  return { html: out, images: [...found.values()] }
}

/**
 * Takes a draft off the schedule because it's being sent or edited now.
 * Refuses when powerbox is already sending it.
 */
export async function unschedule(db: Store, owner: string, id: string) {
  const removed = await db.run(
    "DELETE FROM scheduled_sends WHERE draft_id=? AND owner=? AND state<>'sending'",
    id,
    owner,
  )
  if (!removed) await assertUnlocked(db, id)
  return removed > 0
}

/**
 * Sends a stored draft. The HTML is cleaned for sending, images inserted in
 * the editor become inline attachments, and a plain-text part is generated.
 * A copy is stored in R2 so Sent and Outbox can show it later. A scheduled
 * draft leaves the schedule, unless it's the schedule that sends it.
 */
export async function sendStoredDraft(
  env: Env,
  db: Store,
  owner: string,
  id: string,
  transport: MailTransport,
  headers?: Record<string, string>,
  context?: {
    actor?: Actor
    account?: Account
    apiKey?: ApiKeyRecord
    scheduled?: boolean
    accessScope?: AccessScope
  },
) {
  if (context?.actor && !context.actor.send)
    throw new Problem(403, 'You do not have permission to send mail.')
  const draft = await getDraft(db, owner, id)
  const actorForScope: Actor = context?.actor ?? {
    email: owner,
    admin: false,
    send: true,
  }
  if (context?.accessScope && !context.accessScope.unrestricted) {
    assertSendAddress(context.accessScope, actorForScope, draft.from)
    if (draft.parent) {
      const [p] = await db.all<{ address: string }>(
        'SELECT address FROM messages WHERE id=?',
        draft.parent,
      )
      if (p) assertReadAddress(context.accessScope, p.address, 403)
    }
    if (draft.forward) {
      const [f] = await db.all<{ address: string }>(
        'SELECT address FROM messages WHERE id=?',
        draft.forward,
      )
      if (f) assertReadAddress(context.accessScope, f.address, 403)
    }
  }
  const { to, cc, bcc, html, text, inline, images } = await composeDraft(
    db,
    draft,
    context?.apiKey,
  )
  const recipientCount = to.length + cc.length + bcc.length
  if (!context?.scheduled) await unschedule(db, owner, id)

  const stored: StoredAttachment[] = []
  const attachments: OutgoingAttachment[] = []
  for (const [i, file] of draft.attachments.entries()) {
    const object = await env.MAIL.get(uploadKey(file.id))
    if (!object)
      throw new Problem(
        409,
        `${file.name} is no longer available. Attach it again.`,
      )
    const content = new Uint8Array(await object.arrayBuffer())
    const isInline = inline.has(file.id)
    const key = `sent/${draft.id}/${i}`
    await env.MAIL.put(key, content, {
      httpMetadata: { contentType: file.type },
    })
    stored.push({
      name: file.name,
      type: file.type,
      size: file.size,
      key,
      ...(isInline ? { contentId: `${file.id}@powerbox`, inline: true } : {}),
    })
    attachments.push(
      isInline
        ? {
            filename: file.name,
            type: file.type,
            disposition: 'inline',
            contentId: `${file.id}@powerbox`,
            content,
          }
        : {
            filename: file.name,
            type: file.type,
            disposition: 'attachment',
            content,
          },
    )
  }
  for (const [i, image] of images.entries()) {
    const key = `sent/${draft.id}/${draft.attachments.length + i}`
    const contentId = `${image.id}@powerbox`
    await env.MAIL.put(key, image.content, {
      httpMetadata: { contentType: image.type },
    })
    const { name, type, content } = image
    stored.push({
      name,
      type,
      size: content.byteLength,
      key,
      contentId,
      inline: true,
    })
    attachments.push({
      filename: name,
      type,
      disposition: 'inline',
      contentId,
      content,
    })
  }
  const contentKey = `sent/${draft.id}.json`
  const copy: SentContent = {
    v: 1,
    html,
    text,
    to,
    cc,
    bcc,
    attachments: stored,
  }
  const serialized = JSON.stringify(copy)
  const rawBytes =
    new TextEncoder().encode(serialized).byteLength +
    stored.reduce((sum, a) => sum + a.size, 0)
  const input: SendInput = {
    id: draft.id,
    from: draft.from,
    to,
    cc,
    bcc,
    subject: draft.subject,
    body: text,
    html,
    parent: draft.parent,
    forward: draft.forward,
    attachments,
    contentKey,
    rawBytes,
    sentBy: context?.actor?.email ?? owner,
    headers,
  }
  const actor: Actor = context?.actor ?? {
    email: owner,
    admin: false,
    send: true,
  }
  const settings = env as Settings
  await edition.beforeSend?.(settings, actor, input)
  const releaseSend = await checkSendLimits(settings, db, recipientCount)
  const resolvedTransport =
    (context?.account &&
      (await edition.transport?.(settings, context.account, input))) ??
    transport
  await env.MAIL.put(contentKey, serialized, {
    httpMetadata: { contentType: 'application/json' },
  })
  const cleanup = () =>
    env.MAIL.delete([contentKey, ...stored.map((s) => s.key)]).catch(() => {})
  let sent: { id: string; threadId: string }
  try {
    sent = await sendDraft(db, resolvedTransport, input, { env: settings })
  } catch (error) {
    // Definitely not sent: drop the stored copy and keep the draft as it was.
    if (error instanceof SendFailed && error.sent === false) {
      await cleanup()
      await releaseSend().catch(() => {})
    } else if (error instanceof SendFailed) {
      await deleteDraft(env, db, owner, id)
    } else if (error instanceof Problem && error.status === 409) {
      // Another request is sending this draft, or did: the stored copy is its.
      await releaseSend().catch(() => {})
    } else {
      await cleanup()
      await releaseSend().catch(() => {})
    }
    throw error
  }
  await deleteDraft(env, db, owner, id)
  return sent
}

/**
 * Resolves an Outbox entry whose delivery wasn't confirmed: mark it sent after
 * checking Cloudflare's activity log, or turn it back into a draft.
 */
export async function resolveOutbox(
  env: Env,
  db: Store,
  owner: string,
  id: string,
  action: 'sent' | 'draft',
  accessScope?: AccessScope,
) {
  const [row] = await db.all<{
    address: string
    recipient: string
    subject: string
    body: string
    reply_id: string | null
    thread_id: string
    content_key: string | null
  }>(
    "SELECT address,recipient,subject,body,reply_id,thread_id,content_key FROM messages WHERE id=? AND folder='outbox' AND delivery<>'submitting'",
    id,
  )
  if (!row)
    throw new Problem(404, 'This Outbox message is gone or still sending.')
  if (accessScope && !accessScope.unrestricted)
    assertWriteAddress(accessScope, row.address)
  if (action === 'sent') {
    await db.run(
      "UPDATE messages SET folder='sent', delivery='confirmed' WHERE id=?",
      id,
    )
    await recordSync(
      db,
      'message',
      id,
      'upsert',
      { folder: 'sent' },
      Date.now(),
      { address: row.address },
    )
    return null
  }
  const copy = row.content_key
    ? ((await (await env.MAIL.get(row.content_key))?.json()) as
        SentContent | undefined)
    : undefined
  const draftId = crypto.randomUUID()
  const [parent] =
    row.thread_id !== id
      ? await db.all<{ id: string }>(
          "SELECT id FROM messages WHERE thread_id=? AND id<>? AND folder IN ('inbox','archive') ORDER BY created_at DESC LIMIT 1",
          row.thread_id,
          id,
        )
      : []
  await saveDraft(
    db,
    owner,
    {
      id: draftId,
      from: row.address,
      to: copy ? copy.to.join(', ') : row.recipient,
      cc: copy?.cc.join(', ') ?? '',
      bcc: copy?.bcc.join(', ') ?? '',
      subject: row.subject,
      html: copy?.html ?? escapeHtml(row.body).replace(/\n/g, '<br>'),
      ...(parent ? { parent: parent.id } : {}),
    },
    null,
  )
  for (const file of copy?.attachments ?? []) {
    const object = await env.MAIL.get(file.key)
    if (!object) continue
    const uploadId = crypto.randomUUID()
    await env.MAIL.put(uploadKey(uploadId), await object.arrayBuffer(), {
      httpMetadata: { contentType: file.type },
    })
    await db.run(
      'INSERT INTO uploads(id,owner,draft_id,name,type,size,created_at) VALUES (?,?,?,?,?,?,?)',
      uploadId,
      owner,
      draftId,
      file.name,
      file.type,
      file.size,
      Date.now(),
    )
    // Inline images point at the new upload in the editor.
    if (file.contentId)
      await db.run(
        "UPDATE drafts SET content=json_set(content, '$.html', replace(json_extract(content, '$.html'), ?, ?)) WHERE id=?",
        'cid:' + file.contentId,
        '/api/upload?id=' + uploadId,
        draftId,
      )
  }
  await db.run('DELETE FROM messages WHERE id=?', id)
  await recordSync(db, 'message', id, 'delete')
  if (row.content_key)
    await env.MAIL.delete([
      row.content_key,
      ...(copy?.attachments.map((a) => a.key) ?? []),
    ]).catch(() => {})
  return draftId
}
