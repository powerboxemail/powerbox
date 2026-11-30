import type { Store } from '@powerbox/storage'
import { readLimited } from '@powerbox/relay-protocol'
import { Problem, type Settings } from './access'
import { parse } from './mail'
import {
  SANITIZER_VERSION,
  sanitizeHtml,
  textToHtml,
  type Sanitized,
} from './html'

/**
 * Message content for reading: rendered HTML (cached), inline images,
 * attachments and the image proxy that keeps remote content private.
 */

export type StoredAttachment = {
  name: string
  type: string
  size: number
  key: string
  contentId?: string
  inline?: boolean
}
/** What a sent message keeps in R2 at sent/<id>.json. */
export type SentContent = {
  v: 1
  html: string
  text: string
  to: string[]
  cc: string[]
  bcc: string[]
  attachments: StoredAttachment[]
}

type Part = {
  name: string
  type: string
  contentId: string | null
  inline: boolean
  load: () => Promise<ArrayBuffer>
}
type Content = { html: string | null; text: string; parts: Part[] }

export type MessageRow = {
  id: string
  folder: string
  sender: string
  body: string
  raw_key: string | null
  content_key: string | null
}

const encoder = new TextEncoder()
const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
const bareCid = (cid: string) => cid.trim().replace(/^<|>$/g, '').toLowerCase()

export async function messageRow(db: Store, id: string) {
  const [row] = await db.all<MessageRow>(
    'SELECT id,folder,sender,body,raw_key,content_key FROM messages WHERE id=?',
    id,
  )
  if (!row) throw new Problem(404, 'Message unavailable.')
  return row
}

export async function loadContent(env: Env, row: MessageRow): Promise<Content> {
  if (row.content_key) {
    const object = await env.MAIL.get(row.content_key)
    if (!object) return { html: null, text: row.body, parts: [] }
    const sent = (await object.json()) as SentContent
    return {
      html: sent.html,
      text: sent.text,
      parts: sent.attachments.map((a) => ({
        name: a.name,
        type: a.type,
        contentId: a.contentId ? bareCid(a.contentId) : null,
        inline: !!a.inline,
        load: async () => {
          const file = await env.MAIL.get(a.key)
          if (!file) throw new Problem(404, 'Attachment unavailable.')
          return file.arrayBuffer()
        },
      })),
    }
  }
  if (!row.raw_key) return { html: null, text: row.body, parts: [] }
  const object = await env.MAIL.get(row.raw_key)
  if (!object) throw new Problem(404, 'Original message unavailable.')
  const parsed = await parse(await object.arrayBuffer())
  return {
    html: parsed.html ?? null,
    text: parsed.text ?? row.body,
    parts: parsed.attachments.map((a, i) => ({
      name: (a.filename || 'Attachment ' + (i + 1)).slice(0, 255),
      type: a.mimeType || 'application/octet-stream',
      contentId: a.contentId ? bareCid(a.contentId) : null,
      inline: a.disposition === 'inline' || !!a.related,
      load: async () =>
        typeof a.content === 'string'
          ? encoder.encode(a.content).buffer
          : a.content instanceof Uint8Array
            ? new Uint8Array(a.content).buffer
            : a.content,
    })),
  }
}

/* Image proxy ------------------------------------------------------------ */

const proxyKeys = new Map<string, Promise<CryptoKey>>()
function proxyKey(env: Settings) {
  const secret = env.VAULT_KEY || env.BETTER_AUTH_SECRET
  if (!secret) throw new Problem(503, 'Set BETTER_AUTH_SECRET first.')
  let key = proxyKeys.get(secret)
  if (!key) {
    key = crypto.subtle
      .importKey('raw', encoder.encode(secret), 'HKDF', false, ['deriveKey'])
      .then((base) =>
        crypto.subtle.deriveKey(
          {
            name: 'HKDF',
            hash: 'SHA-256',
            salt: encoder.encode('powerbox-image-proxy'),
            info: encoder.encode('image-proxy-v1'),
          },
          base,
          { name: 'HMAC', hash: 'SHA-256' },
          false,
          ['sign', 'verify'],
        ),
      )
    proxyKeys.set(secret, key)
  }
  return key
}

async function signUrl(env: Settings, url: string) {
  return b64url(
    new Uint8Array(
      await crypto.subtle.sign(
        'HMAC',
        await proxyKey(env),
        encoder.encode(url),
      ),
    ),
  )
}

/** A same-origin URL that fetches `url` through the proxy. */
export async function proxied(env: Settings, url: string) {
  return (
    '/api/image?' + new URLSearchParams({ u: url, s: await signUrl(env, url) })
  )
}

const MAX_IMAGE_BYTES = 10 * 1024 * 1024

/**
 * Fetches a remote image for the reader. Only URLs Powerbox signed can be
 * fetched, so it isn't an open proxy. The sender sees Cloudflare, not the
 * reader: no cookies, no referrer, no client IP or user agent.
 */
export async function proxyImage(
  env: Settings,
  url: string,
  signature: string,
) {
  if (url.length > 4096 || !/^https?:\/\//i.test(url))
    throw new Problem(400, 'Invalid image URL.')
  const expected = await signUrl(env, url)
  // Constant-time compare via HMAC verify of the provided signature.
  const given = signature.replace(/-/g, '+').replace(/_/g, '/')
  let valid = false
  try {
    valid = await crypto.subtle.verify(
      'HMAC',
      await proxyKey(env),
      Uint8Array.from(
        atob(given + '='.repeat((4 - (given.length % 4)) % 4)),
        (c) => c.charCodeAt(0),
      ),
      encoder.encode(url),
    )
  } catch {
    valid = false
  }
  if (!valid || expected.length !== signature.length)
    throw new Problem(403, 'Invalid image signature.')
  const host = new URL(url).hostname
  if (/^(?:localhost|.*\.local|.*\.internal)$/i.test(host))
    throw new Problem(400, 'Invalid image URL.')
  let res: Response
  try {
    res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; PowerboxImageProxy/1.0)',
        Accept: 'image/avif,image/webp,image/png,image/*;q=0.8',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(10_000),
      cf: { cacheTtl: 86_400, cacheEverything: true },
    } as RequestInit)
  } catch {
    throw new Problem(502, 'Image unavailable.')
  }
  const type = (res.headers.get('content-type') || '')
    .split(';')[0]
    .trim()
    .toLowerCase()
  if (!res.ok || !/^image\/[a-z0-9.+-]+$/.test(type)) {
    await res.body?.cancel().catch(() => {})
    throw new Problem(502, 'Image unavailable.')
  }
  const bytes = await readLimited(res.body, MAX_IMAGE_BYTES)
  if (!bytes) throw new Problem(413, 'Image too large.')
  return new Response(bytes, {
    headers: {
      'Content-Type': type,
      'Cache-Control': 'private, max-age=86400',
      'Content-Security-Policy':
        "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
    },
  })
}

/* Rendering -------------------------------------------------------------- */

export type Rendered = Sanitized & {
  remote: boolean
  trusted: boolean
  adaptive: boolean
}

const digest = async (text: string) =>
  b64url(
    new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text))),
  )

/** Where a message's rendered HTML is cached: without and with remote images. */
export async function htmlCacheKeys(id: string) {
  const base = `cache/html/v${SANITIZER_VERSION}/${await digest(id)}`
  return [base + '-0', base + '-1']
}

export async function isTrusted(db: Store, sender: string) {
  const [row] = await db.all(
    'SELECT 1 FROM trusted_senders WHERE sender=?',
    sender,
  )
  return !!row
}

/**
 * Sanitized HTML for a message. Remote images load only when asked, when the
 * sender is trusted, or for your own sent mail. Output is cached in R2 per
 * sanitizer version.
 */
export async function renderMessage(
  env: Settings,
  db: Store,
  row: MessageRow,
  ask: boolean,
): Promise<Rendered> {
  const outgoing = row.folder === 'sent' || row.folder === 'outbox'
  const trusted = !outgoing && (await isTrusted(db, row.sender))
  const remote = ask || trusted || outgoing
  const key = (await htmlCacheKeys(row.id))[remote ? 1 : 0]
  const cached = await env.MAIL.get(key)
  if (cached) {
    const result = (await cached.json()) as Sanitized
    return { ...result, remote, trusted, adaptive: adaptive(result.html) }
  }
  const content = await loadContent(env, row)
  const cids = new Set(
    content.parts.filter((p) => p.contentId).map((p) => p.contentId),
  )
  const result = await sanitizeHtml(
    content.html ?? textToHtml(content.text, { quotes: true }),
    {
      mode: 'display',
      remote,
      proxy: (url) => proxied(env, url),
      cid: (cid) =>
        cids.has(bareCid(cid))
          ? '/api/inline?' +
            new URLSearchParams({ id: row.id, cid: bareCid(cid) })
          : null,
    },
  )
  await env.MAIL.put(key, JSON.stringify(result), {
    httpMetadata: { contentType: 'application/json' },
  })
  return { ...result, remote, trusted, adaptive: adaptive(result.html) }
}

/**
 * Whether a sanitized message sets no colours or backgrounds of its own, so
 * the reader can show it in the app's theme (dark mode included) instead of
 * on the white page designed mail expects.
 */
const PAINTS =
  /(?:^|[\s;{"'])(?:background(?:-color|-image)?|color)\s*:|\s(?:bgcolor|color|background)\s*=/i
export const adaptive = (html: string) => !PAINTS.test(html)

/** An inline (cid:) image from a message, served same-origin to the reader. */
export async function inlineImage(env: Env, row: MessageRow, cid: string) {
  const part = (await loadContent(env, row)).parts.find(
    (p) => p.contentId === bareCid(cid),
  )
  if (!part || !/^image\/[a-z0-9.+-]+$/i.test(part.type))
    throw new Problem(404, 'Image unavailable.')
  return new Response(await part.load(), {
    headers: {
      'Content-Type': part.type.toLowerCase(),
      'Cache-Control': 'private, max-age=86400',
      'Content-Security-Policy':
        "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

/** Attachment `index` of a message, as a download. */
export async function attachment(env: Env, row: MessageRow, index: number) {
  const part = (await loadContent(env, row)).parts[index]
  if (!part) throw new Problem(404, 'Attachment unavailable.')
  return new Response(await part.load(), {
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition':
        "attachment; filename*=UTF-8''" + encodeURIComponent(part.name),
      'Content-Security-Policy': 'sandbox',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

export async function setTrusted(db: Store, sender: string, trusted: boolean) {
  if (trusted)
    await db.run(
      'INSERT INTO trusted_senders(sender,created_at) VALUES (?,?) ON CONFLICT(sender) DO NOTHING',
      sender,
      Date.now(),
    )
  else await db.run('DELETE FROM trusted_senders WHERE sender=?', sender)
}
