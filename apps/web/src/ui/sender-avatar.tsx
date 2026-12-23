import { useState } from 'react'
import { hue, initials } from './data'
import { usePictures } from './pictures'

/** Pictures that turned out missing, so initials don't flicker on the next view. */
const missing = new Set<string>()
const loaded = new Set<string>()

const pictureUrl = (query: Record<string, string>) =>
  '/api/avatar?' + new URLSearchParams(query)

/** A picture over the initials in an `.avatar`, once it loads. */
function Picture({ src }: { src: string }) {
  const [state, setState] = useState<'loading' | 'ok' | 'missing'>(() =>
    missing.has(src) ? 'missing' : loaded.has(src) ? 'ok' : 'loading',
  )
  if (state === 'missing') return null
  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      decoding="async"
      data-loaded={state === 'ok' || undefined}
      onLoad={() => {
        loaded.add(src)
        setState('ok')
      }}
      onError={() => {
        missing.add(src)
        setState('missing')
      }}
    />
  )
}

/**
 * Someone who writes to this workspace: their initials, with their picture
 * over them once it loads. The worker looks for it (see server/avatar.ts):
 * one chosen here, their Gravatar photo or their domain's brand logo.
 */
export function SenderAvatar({ name, email }: { name: string; email: string }) {
  const pictures = usePictures()
  const key = email.trim().toLowerCase()
  // A new picture has a new id, so the browser's copy of the old one isn't used.
  const src = key && pictureUrl({ email, v: pictures[key] ?? '1' })
  return (
    <span
      className="avatar"
      style={{ '--h': hue(email) } as React.CSSProperties}
    >
      {initials(name)}
      {src && <Picture key={src} src={src} />}
    </span>
  )
}

/**
 * The picture chosen for one of this workspace's own addresses or people, to
 * put over initials: the first of `emails` that has one, or nothing.
 */
export function OwnPicture({
  emails,
}: {
  emails: readonly (string | null | undefined)[]
}) {
  const pictures = usePictures()
  const email = emails
    .map((e) => e?.toLowerCase())
    .find((e) => e && pictures[e])
  if (!email) return null
  const src = pictureUrl({ email, v: pictures[email]!, own: '1' })
  return <Picture key={src} src={src} />
}
