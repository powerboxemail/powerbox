/**
 * Which files powerbox can show without downloading them, and how. Shared by
 * the reader, which picks a viewer, and the server, which also checks that
 * the file's content matches (see server/preview.ts).
 *
 * Web pages are here as text on purpose: an HTML attachment is a favourite
 * way to phish, so its source is shown and it's never run.
 */
export type PreviewKind = 'image' | 'pdf' | 'text' | 'audio' | 'video'

const EXTENSIONS: Record<PreviewKind, readonly string[]> = {
  image: ['png', 'jpg', 'jpeg', 'jfif', 'gif', 'webp', 'avif', 'bmp', 'svg'],
  pdf: ['pdf'],
  text: [
    ...['txt', 'text', 'md', 'markdown', 'log', 'csv', 'tsv', 'json', 'xml'],
    ...['yaml', 'yml', 'toml', 'ini', 'conf', 'env', 'diff', 'patch', 'sql'],
    ...['html', 'htm', 'css', 'js', 'mjs', 'ts', 'tsx', 'jsx', 'py', 'rb'],
    ...['go', 'rs', 'java', 'kt', 'swift', 'c', 'h', 'cpp', 'cs', 'php', 'sh'],
    ...['ics', 'vcf', 'eml', 'srt', 'vtt', 'asc', 'pem', 'crt'],
  ],
  audio: ['mp3', 'wav', 'ogg', 'oga', 'm4a', 'flac', 'aac'],
  video: ['mp4', 'm4v', 'webm', 'mov'],
}
const KINDS = new Map(
  (Object.keys(EXTENSIONS) as PreviewKind[]).flatMap((kind) =>
    EXTENSIONS[kind].map((extension) => [extension, kind] as const),
  ),
)

export const extensionOf = (name: string) =>
  /\.([a-z0-9]{1,10})$/i.exec(name.trim())?.[1].toLowerCase() ?? ''

/** How to preview a file, or null when it can only be downloaded. */
export function previewKind(name: string, type = ''): PreviewKind | null {
  const byName = KINDS.get(extensionOf(name))
  if (byName) return byName
  // A name with an extension powerbox doesn't know says more than its type.
  if (extensionOf(name)) return null
  const mime = type.split(';')[0].trim().toLowerCase()
  if (mime === 'application/pdf') return 'pdf'
  if (/^image\/(?:png|gif|jpe?g|webp|avif|bmp|svg\+xml)$/.test(mime))
    return 'image'
  if (/^audio\/(?:mpeg|mp3|wav|x-wav|ogg|mp4|x-m4a|flac|aac)$/.test(mime))
    return 'audio'
  if (/^video\/(?:mp4|webm|quicktime)$/.test(mime)) return 'video'
  if (/^text\/|^application\/(?:json|xml)$|^message\/rfc822$/.test(mime))
    return 'text'
  return null
}
