import { Link } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import { Cloud, Copy, Eye, EyeOff, Plus } from 'lucide-react'
import { useState } from 'react'
import type { AccountSummary, Session } from '../model'
import { StatusPill } from './domains'
import { toast } from './toast'

export function accountNote(a: AccountSummary) {
  const parts = [
    a.home ? 'powerbox runs here' : 'Relay ' + a.worker,
    a.domains + (a.domains === 1 ? ' domain' : ' domains'),
    a.automated ? 'automatic setup' : 'manual setup',
  ]
  return parts.join(' · ')
}

export function AccountList({ session }: { session: Session }) {
  return (
    <section className="card">
      <div className="cardHead">
        <div>
          <h2>Cloudflare accounts</h2>
          <p className="hint">
            {session.mainAccount
              ? 'Use domains from more than one Cloudflare account. Each extra account runs a small relay Worker that passes mail to and from powerbox.'
              : 'Connect the Cloudflare accounts your domains are on. Each runs a small relay Worker that passes mail to and from powerbox.'}
          </p>
        </div>
        <Link to="/settings/accounts/new" className="button">
          <Plus size={16} />
          <span>Add</span>
        </Link>
      </div>
      {session.accounts.length ? (
        <ul className="domainList">
          {session.accounts.map((a) => (
            <li key={a.id}>
              <Link
                to="/settings/accounts/$account"
                params={{ account: a.id }}
                className="domainRow"
              >
                <span className="domainIcon">
                  <Cloud size={18} />
                </span>
                <span className="domainMain">
                  <b>{a.label}</b>
                  <small>{accountNote(a)}</small>
                </span>
                <span className="domainStates">
                  <StatusPill state={a.state} />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <div className="empty compact">
          <span className="emptyIcon">
            <Cloud size={26} />
          </span>
          <h2>No Cloudflare accounts yet</h2>
          <p>Add yours to connect the domains on it.</p>
        </div>
      )}
    </section>
  )
}

/** Dots for a secret, after the part that says what kind it is, like pb_live_. */
const hidden = (secret: string) =>
  (/^[a-z]+_(?:live_)?/.exec(secret)?.[0] ?? '') + '•'.repeat(24)

/**
 * A multi-line value, copied in full. The secret in it, `mask`, stays hidden
 * until it's revealed.
 */
export function CopyBlock({
  value,
  mask,
  label,
}: {
  value: string
  mask?: RegExp | string
  label: string
}) {
  const [copied, setCopied] = useState(false)
  // Which value was revealed: a new secret in its place starts out hidden.
  const [revealed, setRevealed] = useState<string | null>(null)
  const shown = revealed === value
  const display =
    mask && !shown ? value.replaceAll(mask, (secret) => hidden(secret)) : value
  return (
    <div className="copyBlock">
      <pre aria-label={label}>{display}</pre>
      <div className="copyBlockActions">
        {mask && (
          <Button
            className="ghost small"
            aria-label={(shown ? 'Hide ' : 'Reveal ') + label}
            onClick={() => setRevealed(shown ? null : value)}
          >
            {shown ? <EyeOff size={14} /> : <Eye size={14} />}
            {shown ? 'Hide' : 'Reveal'}
          </Button>
        )}
        <Button
          className="small"
          aria-label={'Copy ' + label}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(value)
            } catch {
              // Shown, so it can still be copied by hand.
              setRevealed(value)
              toast('Couldn’t copy. Select the text to copy it.', {
                type: 'error',
              })
              return
            }
            setCopied(true)
            setTimeout(() => setCopied(false), 1400)
          }}
        >
          <Copy size={14} />
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
    </div>
  )
}
