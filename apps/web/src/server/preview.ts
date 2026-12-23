import { previewKind } from '../preview-kind'
import { Problem } from './access'

/**
 * Serves an attachment for the previewer. Attachments come from anyone, so
 * what a file claims to be is never trusted:
 *
 * - Only kinds of files that can't run code are served, each under a type
 *   read from its own bytes. A file that isn't what its name says is refused.
 * - Web pages, code and other text go out as plain text.
 * - The response is sandboxed with nothing allowed to load, so opening its
 *   address directly can't run anything on powerbox's origin either.
 */

/** Text past this is cut off; the download has the rest. */
const MAX_TEXT = 1024 * 1024
export const TRUNCATED = 'X-Preview-Truncated'

const ascii = (bytes: Uint8Array, start: number, length: number) =>
  String.fromCharCode(...bytes.subarray(start, start + length))

const starts = (bytes: Uint8Array, ...signature: number[]) =>
  signature.every((b, i) => bytes[i] === b)

/** The type of a picture, PDF, sound or video from its first bytes, or null. */
export function sniff(bytes: Uint8Array): string | null {
  if (starts(bytes, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))
    return 'image/png'
  if (starts(bytes, 0xff, 0xd8, 0xff)) return 'image/jpeg'
  if (/^GIF8[79]a$/.test(ascii(bytes, 0, 6))) return 'image/gif'
  if (ascii(bytes, 0, 2) === 'BM' && bytes.length > 26) return 'image/bmp'
  if (ascii(bytes, 0, 4) === 'RIFF') {
    const form = ascii(bytes, 8, 4)
    if (form === 'WEBP') return 'image/webp'
    if (form === 'WAVE') return 'audio/wav'
  }
  if (ascii(bytes, 4, 4) === 'ftyp') {
    const brand = ascii(bytes, 8, 4)
    if (/^avi[fs]$/.test(brand)) return 'image/avif'
    if (/^M4[AB] $/.test(brand)) return 'audio/mp4'
    // Browsers play QuickTime files with the codecs they know as MP4.
    if (
      /^(?:isom|iso[2-9]|mp4[12]|avc1|M4V |MSNV|dash|qt {2}|3gp\d)$/.test(brand)
    )
      return 'video/mp4'
    return null
  }
  // PDF readers allow some bytes before the header.
  if (ascii(bytes, 0, 1024).includes('%PDF-')) return 'application/pdf'
  if (starts(bytes, 0x1a, 0x45, 0xdf, 0xa3)) return 'video/webm'
  if (ascii(bytes, 0, 4) === 'OggS') return 'audio/ogg'
  if (ascii(bytes, 0, 4) === 'fLaC') return 'audio/flac'
  if (ascii(bytes, 0, 3) === 'ID3') return 'audio/mpeg'
  if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)
    // ADTS frames (AAC) have layer 0; MPEG audio doesn't.
    return (bytes[1] & 0x06) === 0 ? 'audio/aac' : 'audio/mpeg'
  return null
}

/** Reads text in the encodings mail uses. Returns null for binary content. */
export function decodeText(bytes: Uint8Array) {
  if (starts(bytes, 0xff, 0xfe))
    return new TextDecoder('utf-16le').decode(bytes)
  if (starts(bytes, 0xfe, 0xff))
    return new TextDecoder('utf-16be').decode(bytes)
  if (bytes.subarray(0, 8192).includes(0)) return null
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('windows-1252').decode(bytes)
  }
}

const mismatch = () =>
  new Problem(
    415,
    'This file isn’t what its name says it is, so powerbox won’t open it. Be careful with it.',
  )

export function preview(
  file: { name: string; type: string; bytes: Uint8Array },
  range?: string | null,
) {
  const kind = previewKind(file.name, file.type)
  if (!kind)
    throw new Problem(
      415,
      'This kind of file can’t be previewed. Download it to open it.',
    )
  const headers: Record<string, string> = {
    'Content-Disposition':
      "inline; filename*=UTF-8''" + encodeURIComponent(file.name),
    'Content-Security-Policy':
      "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Cache-Control': 'private, max-age=600',
    'X-Content-Type-Options': 'nosniff',
  }
  const { bytes } = file
  if (kind === 'text') {
    const cut = bytes.byteLength > MAX_TEXT
    // Cut before a UTF-8 character starts, not inside one.
    let end = cut ? MAX_TEXT : bytes.byteLength
    while (cut && end > 0 && (bytes[end] & 0xc0) === 0x80) end--
    const text = decodeText(bytes.subarray(0, end))
    if (text === null) throw mismatch()
    return new Response(text, {
      headers: {
        ...headers,
        'Content-Type': 'text/plain; charset=utf-8',
        ...(cut ? { [TRUNCATED]: '1' } : {}),
      },
    })
  }
  let type = sniff(bytes)
  if (kind === 'image' && !type) {
    // An SVG shown as a picture can't run scripts or load anything.
    const head = decodeText(bytes.subarray(0, 4096))
    if (
      head &&
      /^\s*(?:<\?xml|<!--|<!doctype svg|<svg)/i.test(head) &&
      /<svg[\s>]/i.test(head)
    )
      type = 'image/svg+xml'
  }
  // Ogg and WebM hold either sound or video.
  const same =
    kind === 'pdf'
      ? type === 'application/pdf'
      : kind === 'image'
        ? type?.startsWith('image/')
        : /^(?:audio|video)\//.test(type ?? '')
  if (!type || !same) throw mismatch()
  headers['Content-Type'] = type
  if (kind !== 'audio' && kind !== 'video')
    return new Response(bytes as Uint8Array<ArrayBuffer>, { headers })
  // Safari only plays media from a server that answers byte ranges.
  headers['Accept-Ranges'] = 'bytes'
  const size = bytes.byteLength
  const match = /^bytes=(\d*)-(\d*)$/.exec(range ?? '')
  if (!match || (!match[1] && !match[2]))
    return new Response(bytes as Uint8Array<ArrayBuffer>, { headers })
  const start = match[1]
    ? Number(match[1])
    : Math.max(0, size - Number(match[2]))
  const end =
    match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1
  if (start > end || start >= size)
    return new Response(null, {
      status: 416,
      headers: { ...headers, 'Content-Range': `bytes */${size}` },
    })
  return new Response(bytes.slice(start, end + 1), {
    status: 206,
    headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}` },
  })
}
