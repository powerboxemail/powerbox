import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Input } from '@ui-sdk/react/input'
import { Button } from '@ui-sdk/react/button'

type Status =
  | { kind: 'idle' }
  | { kind: 'busy' }
  | { kind: 'done' }
  | { kind: 'error'; message: string }

/** Fired on window when someone joins, so the sky can light up. */
export const JOINED_EVENT = 'powerbox:joined'

// Sparks that fly out from the check mark: an angle and a distance each.
const sparks = Array.from({ length: 14 }, (_, i) => ({
  angle: (360 / 14) * i + (i % 2 ? 9 : -6),
  distance: 26 + ((i * 7) % 4) * 7,
}))

/** The card that takes the form's place once the address is saved. */
function Joined({ onReset }: { onReset: () => void }) {
  const card = useRef<HTMLDivElement>(null)
  // The form, and the focus inside it, just went away: keep focus here.
  useEffect(() => card.current?.focus({ preventScroll: true }), [])
  return (
    <div className="joined" ref={card} tabIndex={-1}>
      <span className="joined-mark" aria-hidden="true">
        {sparks.map(({ angle, distance }, i) => (
          <i
            key={i}
            style={
              {
                '--angle': `${angle}deg`,
                '--distance': `${distance}px`,
                '--delay': `${(i % 3) * 40}ms`,
              } as React.CSSProperties
            }
          />
        ))}
        <svg viewBox="0 0 40 40" width="40" height="40">
          <circle cx="20" cy="20" r="17" />
          <path d="m12.5 20.5 5 5 10-11" />
        </svg>
      </span>
      <span className="joined-text">
        <strong>You’re on the list</strong>
        <span>We’ll email you the moment Powerbox is ready.</span>
      </span>
      <button type="button" className="joined-reset" onClick={onReset}>
        Use another email
      </button>
    </div>
  )
}

/**
 * The waitlist form. It posts to the Worker's /api/waitlist, which stores
 * each address once. Before hydration it still works as a plain form post.
 */
export function WaitlistForm() {
  const [status, setStatus] = useState<Status>({ kind: 'idle' })

  const joined = () => {
    setStatus({ kind: 'done' })
    dispatchEvent(new Event(JOINED_EVENT))
  }

  // A form posted without JavaScript comes back as /?waitlist=joined or
  // /?waitlist=invalid. Show that result, then tidy the address bar.
  useEffect(() => {
    const result = new URLSearchParams(location.search).get('waitlist')
    if (!result) return
    if (result === 'joined') joined()
    if (result === 'invalid')
      setStatus({ kind: 'error', message: 'Enter a valid email address.' })
    history.replaceState(null, '', location.pathname + location.hash)
  }, [])

  async function join(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (status.kind === 'busy') return
    const email = String(new FormData(event.currentTarget).get('email') ?? '')
    setStatus({ kind: 'busy' })
    try {
      const response = await fetch('/api/waitlist', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email }),
      })
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          error?: string
        } | null
        throw new Error(body?.error ?? 'Something went wrong. Try again.')
      }
      joined()
    } catch (error) {
      setStatus({
        kind: 'error',
        message:
          error instanceof TypeError
            ? 'Couldn’t reach the server. Check your connection and try again.'
            : (error as Error).message,
      })
    }
  }

  const busy = status.kind === 'busy'
  return (
    <>
      {status.kind !== 'done' && (
        <form
          className="waitlist"
          action="/api/waitlist"
          method="post"
          onSubmit={join}
          data-busy={busy ? '' : undefined}
        >
          <Input
            name="email"
            type="email"
            autoComplete="email"
            placeholder="Your email address"
            aria-label="Email address"
            required
            readOnly={busy}
            onValueChange={() => {
              if (status.kind === 'error') setStatus({ kind: 'idle' })
            }}
          />
          <Button type="submit" disabled={busy} focusableWhenDisabled>
            <span className="spinner" aria-hidden="true" />
            <span className="label">{busy ? 'Joining…' : 'Get notified'}</span>
          </Button>
        </form>
      )}
      {/* Always in the page, so screen readers announce what lands in it. */}
      <div
        className="waitlist-status"
        role="status"
        data-error={status.kind === 'error' ? '' : undefined}
      >
        {status.kind === 'done' ? (
          <Joined onReset={() => setStatus({ kind: 'idle' })} />
        ) : status.kind === 'error' ? (
          <p>{status.message}</p>
        ) : null}
      </div>
    </>
  )
}
