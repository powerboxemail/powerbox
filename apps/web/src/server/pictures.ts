import type { Store } from '@powerbox/storage'
import { Problem, type Settings } from './access'
import type { Actor } from './edition'

/**
 * Profile pictures chosen in powerbox, for the workspace's addresses and for
 * the people who sign in to it. They show inside this workspace only: mail
 * has no standard way to carry a sender's picture to other mail apps.
 */

/** The app sends 256 px squares, which are far smaller than this. */
const MAX_PICTURE_BYTES = 300 * 1024
export const MAX_PICTURE_URL = Math.ceil(MAX_PICTURE_BYTES / 3) * 4 + 64

type Picture = { bytes: Uint8Array<ArrayBuffer>; type: string }

const keyOf = (id: string) => 'pictures/' + id

/** What the bytes are, whatever they claim to be. SVG isn't accepted: it can hold script. */
function imageType(b: Uint8Array) {
  const text = (from: number, to: number) =>
    String.fromCharCode(...b.subarray(from, to))
  if (b[0] === 0x89 && text(1, 4) === 'PNG') return 'image/png'
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'image/webp'
  return null
}

function decode(dataUrl: string): Picture {
  const data = /^data:image\/[a-z]+;base64,([a-z0-9+/]+={0,2})$/i.exec(
    dataUrl,
  )?.[1]
  let bytes: Uint8Array<ArrayBuffer> | null = null
  try {
    if (data) bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
  } catch {
    // Not base64 after all: refused below.
  }
  const type = bytes && imageType(bytes)
  if (!bytes || !type)
    throw new Problem(400, 'Choose a PNG, JPEG or WebP picture.')
  if (bytes.byteLength > MAX_PICTURE_BYTES)
    throw new Problem(413, 'That picture is too large.')
  return { bytes, type }
}

/** Every chosen picture's id, by address. */
export async function pictureIds(db: Store) {
  const rows = await db.all<{ email: string; id: string }>(
    'SELECT email, id FROM pictures',
  )
  return Object.fromEntries(rows.map((r) => [r.email, r.id]))
}

/**
 * Sets the picture for `email`, or removes it when `image` is null. People
 * set their own account's; admins also set the workspace's addresses'.
 */
export async function setPicture(
  env: Settings,
  db: Store,
  actor: Actor,
  email: string,
  image: string | null,
) {
  if (email !== actor.email.toLowerCase()) {
    if (!actor.admin)
      throw new Problem(
        403,
        'Only workspace admins can change an address’s picture.',
      )
    const [known] = await db.all(
      'SELECT 1 FROM addresses WHERE address=?',
      email,
    )
    if (!known) throw new Problem(404, 'Unknown address.')
  }
  const picture = image === null ? null : decode(image)
  const [old] = await db.all<{ id: string }>(
    'SELECT id FROM pictures WHERE email=?',
    email,
  )
  if (picture) {
    const id = crypto.randomUUID()
    await env.MAIL.put(keyOf(id), picture.bytes, {
      httpMetadata: { contentType: picture.type },
    })
    await db.run(
      `INSERT INTO pictures(email,id,type,updated_by,updated_at) VALUES (?,?,?,?,?)
      ON CONFLICT(email) DO UPDATE SET id=excluded.id, type=excluded.type,
        updated_by=excluded.updated_by, updated_at=excluded.updated_at`,
      email,
      id,
      picture.type,
      actor.email,
      Date.now(),
    )
  } else await db.run('DELETE FROM pictures WHERE email=?', email)
  // The change is saved; a leftover file is only a few KB.
  if (old) await env.MAIL.delete(keyOf(old.id)).catch(() => {})
}

/** The picture chosen here for `email`, if there is one. */
export async function chosenPicture(
  env: Settings,
  db: Store,
  email: string,
): Promise<Picture | null> {
  const [row] = await db.all<{ id: string; type: string }>(
    'SELECT id, type FROM pictures WHERE email=?',
    email.toLowerCase(),
  )
  const object = row && (await env.MAIL.get(keyOf(row.id)))
  return object
    ? { bytes: new Uint8Array(await object.arrayBuffer()), type: row.type }
    : null
}
