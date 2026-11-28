import type { Store } from '@powerbox/storage'
import { MAX_ATTACHMENTS, MAX_RECIPIENTS } from '@powerbox/relay-protocol'
import { Problem, type Settings } from './access'
import {
  loadContent,
  messageRow,
  type SentContent,
  type StoredAttachment,
} from './content'
import { escapeHtml, htmlToText, sanitizeHtml } from './html'
import { SendFailed, sendDraft } from './mail'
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
}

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
    'SELECT id,content,version,updated_at FROM drafts WHERE owner=? ORDER BY updated_at DESC LIMIT 200',
    owner,
  )
  return rows.map((r) => {
    const c = toContent(r.id, r.content)
    return {
      id: r.id,
      from: c.from,
      to: c.to,
      subject: c.subject,
      snippet: htmlToText(c.html).replace(/\s+/g, ' ').slice(0, 140),
      updatedAt: r.updated_at,
    }
  })
}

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
  return {
    ...toContent(row.id, row.content),
    version: row.version,
    updatedAt: row.updated_at,
    attachments: await uploadsOf(db, row.id),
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
) {
  if (content.html.length > MAX_HTML)
    throw new Problem(413, 'This message is too long to save.')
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
    return { version: 1, updatedAt: now }
  }
  const changed = await db.run(
    'UPDATE drafts SET content=?, version=version+1, updated_at=? WHERE id=? AND owner=? AND version=?',
    json,
    now,
    content.id,
    owner,
    version,
  )
  if (!changed) {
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
  await db.run('DELETE FROM drafts WHERE id=? AND owner=?', id, owner)
}

const signatureBlock = (html: string | null) =>
  html ? `<div data-signature="">-- <br>${html}</div>` : ''

/** A new draft, with the sender's signature and, for a reply, the quoted original. */
export async function newDraft(
  env: Settings,
  db: Store,
  owner: string,
  input: { from?: string; to?: string; subject?: string; parent?: string },
) {
  const addresses = await db.all<{ address: string; signature: string | null }>(
    'SELECT address,signature FROM addresses WHERE active=1 ORDER BY address',
  )
  let from =
    addresses.find((a) => a.address === input.from)?.address ??
    addresses[0]?.address ??
    ''
  let to = input.to ?? ''
  let subject = input.subject ?? ''
  let quote = ''
  if (input.parent) {
    const row = await messageRow(db, input.parent)
    const [meta] = await db.all<{
      address: string
      sender: string
      sender_name: string | null
      reply_to: string | null
      subject: string
      created_at: number
    }>(
      'SELECT address,sender,sender_name,reply_to,subject,created_at FROM messages WHERE id=?',
      input.parent,
    )
    from = meta.address
    to = to || meta.reply_to || meta.sender
    subject =
      subject ||
      (/^re:/i.test(meta.subject) ? meta.subject : 'Re: ' + meta.subject)
    const content = await loadContent(env, row)
    const original = await sanitizeHtml(
      content.html ?? escapeHtml(content.text).replace(/\n/g, '<br>'),
      { mode: 'display', remote: false },
    )
    const when = new Date(meta.created_at).toLocaleString('en-US', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'UTC',
    })
    const who = meta.sender_name
      ? `${escapeHtml(meta.sender_name)} &lt;${escapeHtml(meta.sender)}&gt;`
      : escapeHtml(meta.sender)
    quote = `<div><br></div><div>On ${when} UTC, ${who} wrote:</div><blockquote style="margin:0 0 0 0.8ex;border-left:2px solid #ccc;padding-left:1ex">${original.html}</blockquote>`
  }
  const signature = addresses.find((a) => a.address === from)?.signature ?? null
  const content: DraftContent = {
    id: crypto.randomUUID(),
    from,
    to,
    cc: '',
    bcc: '',
    subject: subject.slice(0, 500),
    html: `<div><br></div>${signatureBlock(signature)}${quote}`,
    ...(input.parent ? { parent: input.parent } : {}),
  }
  await saveDraft(db, owner, content, null)
  return getDraft(db, owner, content.id)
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

export async function getUpload(
  env: Env,
  db: Store,
  owner: string,
  id: string,
) {
  const [row] = await db.all<Upload>(
    'SELECT id,name,type,size FROM uploads WHERE id=? AND owner=?',
    id,
    owner,
  )
  const object = row && (await env.MAIL.get(uploadKey(row.id)))
  if (!row || !object) throw new Problem(404, 'File unavailable.')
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

/**
 * Sends a stored draft. The HTML is cleaned for sending, images inserted in
 * the editor become inline attachments, and a plain-text part is generated.
 * A copy is stored in R2 so Sent and Outbox can show it later.
 */
export async function sendStoredDraft(
  env: Env,
  db: Store,
  owner: string,
  id: string,
  transport: MailTransport,
  headers?: Record<string, string>,
) {
  const draft = await getDraft(db, owner, id)
  const to = recipients(draft.to)
  const cc = recipients(draft.cc)
  const bcc = recipients(draft.bcc)
  if (!to.length) throw new Problem(400, 'Add at least one recipient.')
  if (to.length + cc.length + bcc.length > MAX_RECIPIENTS)
    throw new Problem(
      400,
      `A message can have at most ${MAX_RECIPIENTS} recipients.`,
    )
  const files = new Map(draft.attachments.map((a) => [a.id, a]))
  const inline = new Set<string>()
  const clean = await sanitizeHtml(draft.html, {
    mode: 'outgoing',
    upload: (src) => {
      const match = UPLOAD_SRC.exec(src)
      const file = match && files.get(match[1])
      if (!file || !file.type.startsWith('image/')) return null
      inline.add(file.id)
      return `cid:${file.id}@powerbox`
    },
  })
  // The editor's signature marker isn't needed in the sent mail.
  const html = clean.html.replace(/\sdata-signature(="")?/g, '')
  const text = htmlToText(html)
  if (!text && !inline.size && !draft.attachments.length)
    throw new Problem(400, 'Write a message before sending.')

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
  await env.MAIL.put(contentKey, JSON.stringify(copy), {
    httpMetadata: { contentType: 'application/json' },
  })
  const cleanup = () =>
    env.MAIL.delete([contentKey, ...stored.map((s) => s.key)]).catch(() => {})
  try {
    await sendDraft(db, transport, {
      id: draft.id,
      from: draft.from,
      to,
      cc,
      bcc,
      subject: draft.subject,
      body: text,
      html,
      parent: draft.parent,
      attachments,
      contentKey,
      headers,
    })
  } catch (error) {
    // Definitely not sent: drop the stored copy and keep the draft as it was.
    if (error instanceof SendFailed && error.sent === false) await cleanup()
    else if (error instanceof SendFailed) await deleteDraft(env, db, owner, id)
    throw error
  }
  await deleteDraft(env, db, owner, id)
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
  if (action === 'sent') {
    await db.run(
      "UPDATE messages SET folder='sent', delivery='confirmed' WHERE id=?",
      id,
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
  if (row.content_key)
    await env.MAIL.delete([
      row.content_key,
      ...(copy?.attachments.map((a) => a.key) ?? []),
    ]).catch(() => {})
  return draftId
}
