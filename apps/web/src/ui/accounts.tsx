import { Link } from '@tanstack/react-router'
import { Cloud, Copy, Plus } from 'lucide-react'
import { useState } from 'react'
import type { AccountSummary, Session } from '../model'
import { StatusPill } from './domains'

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

/** A multi-line value, shown masked where `mask` matches, copied in full. */
export function CopyBlock({
  value,
  mask,
  label,
}: {
  value: string
  mask?: RegExp
  label: string
}) {
  const [copied, setCopied] = useState(false)
  const [shown, setShown] = useState(false)
  const display =
    mask && !shown
      ? value.replace(mask, (m) => '•'.repeat(Math.min(m.length, 24)))
      : value
  return (
    <div className="copyBlock">
      <pre aria-label={label}>{display}</pre>
      <div className="copyBlockActions">
        {mask && (
          <button
            type="button"
            className="button ghost small"
            onClick={() => setShown((v) => !v)}
          >
            {shown ? 'Hide secret' : 'Show secret'}
          </button>
        )}
        <button
          type="button"
          className="button small"
          onClick={async () => {
            await navigator.clipboard.writeText(value).catch(() => {})
            setCopied(true)
            setTimeout(() => setCopied(false), 1400)
          }}
        >
          <Copy size={14} />
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
    </div>
  )
}
