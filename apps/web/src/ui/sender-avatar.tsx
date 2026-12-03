import { useState } from 'react'
import { hue, initials } from './data'

/** Addresses with no picture, so their initials don't flicker on the next view. */
const missing = new Set<string>()
const loaded = new Set<string>()

/**
 * A person's initials, with their picture over them once it loads: their
 * Gravatar photo or their domain's brand logo, fetched through the worker
 * (see server/avatar.ts). Without an `email` it is initials only.
 */
export function SenderAvatar({
  name,
  email,
  color = email ?? name,
}: {
  /** What the initials come from. */
  name: string
  /** Whose picture to look for. */
  email?: string
  /** What picks the background colour. */
  color?: string
}) {
  const key = email?.trim().toLowerCase() ?? ''
  const initial = () =>
    !key || missing.has(key) ? 'missing' : loaded.has(key) ? 'ok' : 'loading'
  const [state, setState] = useState<'loading' | 'ok' | 'missing'>(initial)
  // A different sender in the same place starts over.
  const [shown, setShown] = useState(key)
  if (shown !== key) {
    setShown(key)
    setState(initial())
  }
  return (
    <span
      className="avatar"
      style={{ '--h': hue(color) } as React.CSSProperties}
    >
      {initials(name)}
      {state !== 'missing' && (
        <img
          key={key}
          src={'/api/avatar?' + new URLSearchParams({ email: email!, v: '1' })}
          alt=""
          loading="lazy"
          decoding="async"
          data-loaded={state === 'ok' || undefined}
          onLoad={() => {
            loaded.add(key)
            setState('ok')
          }}
          onError={() => {
            missing.add(key)
            setState('missing')
          }}
        />
      )}
    </span>
  )
}
