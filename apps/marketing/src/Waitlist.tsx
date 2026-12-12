import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Input } from '@ui-sdk/react/input'
import { Button } from '@ui-sdk/react/button'

type Status =
  { kind: 'idle' } | { kind: 'busy' } | { kind: 'done' } | { kind: 'error'; message: string }

// Sparks that fly out from the check mark: an angle and a distance each.
const sparks = Array.from({ length: 14 }, (_, i) => ({
  angle: (360 / 14) * i + (i % 2 ? 9 : -6),
  distance: 26 + ((i * 7) % 4) * 7,
}))

function Joined({ onReset }: { onReset: () => void }) {
  const card = useRef<HTMLDivElement>(null)
  // The form, and the focus inside it, just went away: keep focus here.
  useEffect(() => card.current?.focus({ preventScroll: true }), [])
  return (
    <div className="joined" ref={card} tabIndex={-1}>
      <span className="joined-mark" aria-hidden="true">
        {sparks.map(({ angle, distance }, i) => (
          <i
            key={angle}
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
        <span>We’ll email you when powerbox launches.</span>
      </span>
      <Button type="button" className="joined-reset" onClick={onReset}>
        Use another email
      </Button>
    </div>
  )
}

export function WaitlistForm() {
  const [status, setStatus] = useState<Status>({ kind: 'idle' })
  const emailInput = useRef<HTMLInputElement>(null)

  // A form posted without JavaScript comes back as /?waitlist=joined or
  // /?waitlist=invalid. Show that result, then tidy the address bar.
  useEffect(() => {
    const result = new URLSearchParams(location.search).get('waitlist')
    if (!result) return
    if (result === 'joined') setStatus({ kind: 'done' })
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
      setStatus({ kind: 'done' })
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
          aria-busy={busy}
        >
          <svg className="mail" width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
            <rect x="2" y="4.5" width="20" height="15" rx="3" />
            <path d="m3 6 7.8 6a2 2 0 0 0 2.4 0L21 6" />
          </svg>
          <Input
            ref={emailInput}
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
            {busy ? 'Joining…' : 'Join waitlist'}
            <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true">
              <path d="M3 10h14m-6-6 6 6-6 6" />
            </svg>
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
          <Joined
            onReset={() => {
              setStatus({ kind: 'idle' })
              requestAnimationFrame(() => emailInput.current?.focus())
            }}
          />
        ) : status.kind === 'error' ? (
          <p>{status.message}</p>
        ) : null}
      </div>
    </>
  )
}
