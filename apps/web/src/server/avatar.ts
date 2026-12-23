import { readLimited } from '@powerbox/relay-protocol'
import { lookup } from './domains'
import type { Store } from '@powerbox/storage'
import type { Settings } from './access'
import { chosenPicture } from './pictures'

const MAX_PHOTO_BYTES = 256 * 1024
// BIMI asks for logos under 32 KB; a little room for ones that aren't.
const MAX_LOGO_BYTES = 64 * 1024
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (compatible; PowerboxAvatar/1.0)',
}
const PHOTO_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']

type Picture = { bytes: Uint8Array<ArrayBuffer>; type: string }

/**
 * Whether mail from this address has passed DMARC here: Cloudflare checked
 * that it really came from the sender's domain. Without that, anyone could
 * put a well-known address in From and borrow its picture.
 */
async function proven(db: Store, email: string) {
  const [row] = await db.all(
    `SELECT 1 FROM messages WHERE sender = ?
      AND json_extract(meta, '$.signals.dmarc') = 'pass' LIMIT 1`,
    email,
  )
  return !!row
}

async function fetchImage(
  url: string,
  limit: number,
  accept: (type: string, bytes: Uint8Array) => boolean,
): Promise<Picture | null> {
  try {
    const res = await fetch(url, {
      headers: { ...HEADERS, Accept: 'image/*' },
      redirect: 'follow',
      signal: AbortSignal.timeout(5_000),
    })
    const type = (res.headers.get('content-type') || '')
      .split(';')[0]
      .trim()
      .toLowerCase()
    if (!res.ok) {
      await res.body?.cancel().catch(() => {})
      return null
    }
    const bytes = await readLimited(res.body, limit)
    if (!bytes?.byteLength) return null
    return accept(type, bytes) ? { bytes, type } : null
  } catch {
    return null
  }
}

async function sha256(text: string) {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(text),
  )
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

/** The photo the person set on Gravatar, if they did. */
async function gravatar(email: string) {
  const hash = await sha256(email)
  return fetchImage(
    `https://gravatar.com/avatar/${hash}?s=160&d=404`,
    MAX_PHOTO_BYTES,
    (type) => PHOTO_TYPES.includes(type),
  )
}

/** The `l=` logo of a `v=BIMI1` record, when it's an https URL. */
export function bimiLogo(record: string) {
  const tags = new Map(
    record.split(';').map((part) => {
      const [key, ...rest] = part.split('=')
      return [key.trim().toLowerCase(), rest.join('=').trim()] as const
    }),
  )
  if (tags.get('v')?.toUpperCase() !== 'BIMI1') return null
  const logo = tags.get('l')
  try {
    const url = new URL(logo || '')
    return url.protocol === 'https:' ? url.href : null
  } catch {
    return null
  }
}

/**
 * The brand logo the sender's domain publishes for mail clients (BIMI), from
 * the domain itself or, failing that, the organisation's domain above it.
 */
async function bimi(domain: string) {
  const labels = domain.split('.')
  const names = [domain]
  if (labels.length > 2) names.push(labels.slice(-2).join('.'))
  for (const name of names) {
    const records = await lookup('default._bimi.' + name, 'TXT')
    const logo = records?.map(bimiLogo).find(Boolean)
    if (!logo) continue
    return fetchImage(logo, MAX_LOGO_BYTES, (type, bytes) => {
      if (type === 'image/svg+xml') return true
      // Some hosts send SVG as text or octet-stream.
      const head = new TextDecoder().decode(bytes.subarray(0, 256))
      return /^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(head)
    }).then((found) => found && { ...found, type: 'image/svg+xml' })
  }
  return null
}

function answer(picture: Picture | null) {
  if (!picture)
    // Remembered for a day so the initials don't re-ask on every view.
    return new Response(null, {
      status: 404,
      headers: { 'Cache-Control': 'private, max-age=86400' },
    })
  return new Response(picture.bytes, {
    headers: {
      'Content-Type': picture.type,
      'Cache-Control': 'private, max-age=604800',
      // An SVG opened on its own can't run script on this origin.
      'Content-Security-Policy':
        "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
    },
  })
}

/**
 * A sender's picture, fetched by the worker so the page's img-src 'self'
 * policy holds and neither Gravatar nor the sender's site ever sees the
 * reader: the one chosen in this workspace first, then their photo on
 * Gravatar, then their domain's BIMI logo. Only for addresses whose mail has
 * passed DMARC here. `sender` is the address as the mail gave it, which is
 * how it is stored and indexed.
 */
export async function avatar(env: Settings, db: Store, sender: string) {
  if (!(await proven(db, sender))) return answer(null)
  const email = sender.toLowerCase()
  return answer(
    (await chosenPicture(env, db, email)) ??
      (await gravatar(email)) ??
      (await bimi(email.split('@')[1] ?? '')),
  )
}

/**
 * The picture chosen for one of the workspace's own addresses or people, for
 * places powerbox itself says who it is, like a message you sent. Mail that
 * only claims to be from them goes through `avatar`.
 */
export const ownAvatar = async (env: Settings, db: Store, email: string) =>
  answer(await chosenPicture(env, db, email))
