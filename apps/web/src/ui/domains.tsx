import { Link } from '@tanstack/react-router'
import {
  CircleAlert,
  CircleCheck,
  CircleHelp,
  Copy,
  Globe,
  Plus,
} from 'lucide-react'
import { DomainIcon } from './domain-icon'
import { useState, type ReactNode } from 'react'
import type { Check, DnsRecord, Readiness, Session } from '../model'
import { domainOf } from './data'

const labels: Record<Readiness, string> = {
  ready: 'Ready',
  action: 'Needs setup',
  unknown: 'Not verified',
}

export function StatusPill({
  state,
  label,
}: {
  state: Readiness
  label?: string
}) {
  return (
    <span className="status" data-state={state}>
      {state === 'ready' ? (
        <CircleCheck size={14} />
      ) : state === 'action' ? (
        <CircleAlert size={14} />
      ) : (
        <CircleHelp size={14} />
      )}
      {label ? label + ': ' : ''}
      {labels[state]}
    </span>
  )
}

export function Step({
  icon,
  title,
  state,
  children,
}: {
  icon: ReactNode
  title: string
  state: Readiness
  children: ReactNode
}) {
  return (
    <section className="card step" data-state={state}>
      <div className="stepHead">
        <span className="stepIcon">{icon}</span>
        <h2>{title}</h2>
        <StatusPill state={state} />
      </div>
      {children}
    </section>
  )
}

export function CheckRow({ label, check }: { label: string; check?: Check }) {
  if (!check) return null
  const state: Readiness =
    check.ok === true ? 'ready' : check.ok === false ? 'action' : 'unknown'
  return (
    <li className="checkRow" data-state={state}>
      {state === 'ready' ? (
        <CircleCheck size={18} />
      ) : state === 'action' ? (
        <CircleAlert size={18} />
      ) : (
        <CircleHelp size={18} />
      )}
      <span>
        <b>{label}</b>
        <small>{check.detail}</small>
      </span>
    </li>
  )
}

export function CopyValue({ value }: { value: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <button
      type="button"
      className="copyValue"
      onClick={async () => {
        await navigator.clipboard.writeText(value).catch(() => {})
        setCopied(true)
        setTimeout(() => setCopied(false), 1400)
      }}
      aria-label={'Copy ' + value}
    >
      <code>{value}</code>
      <span className="copyHint">{copied ? 'Copied' : <Copy size={14} />}</span>
    </button>
  )
}

export function RecordsTable({ records }: { records: DnsRecord[] }) {
  if (!records.length) return null
  return (
    <div className="records">
      {records.map((r) => (
        <div className="record" key={r.type + r.name + r.content}>
          <span className="recordType">{r.type}</span>
          <div className="recordFields">
            <span className="recordLabel">Name</span>
            <CopyValue value={r.name} />
            <span className="recordLabel">
              {r.type === 'MX' ? 'Mail server' : 'Value'}
            </span>
            <CopyValue value={r.content} />
            {r.priority && (
              <>
                <span className="recordLabel">Priority</span>
                <span className="recordNote">{r.priority}</span>
              </>
            )}
          </div>
        </div>
      ))}
    </div>
  )
}

export function DomainList({ session }: { session: Session }) {
  return (
    <section className="card">
      <div className="cardHead">
        <div>
          <h2>Domains</h2>
          <p className="hint">
            Connect every domain and subdomain you want to use. Each can have
            many addresses.
          </p>
        </div>
        {session.admin && (
          <Link to="/settings/domains/new" className="button primary">
            <Plus size={16} />
            <span>Connect</span>
          </Link>
        )}
      </div>
      {session.domains.length ? (
        <ul className="domainList">
          {session.domains.map((d) => {
            const count = session.identities.filter(
              (i) => domainOf(i.address) === d.name,
            ).length
            return (
              <li key={d.name}>
                <Link
                  to="/settings/domains/$domain"
                  params={{ domain: d.name }}
                  className="domainRow"
                >
                  <span className="domainIcon">
                    <DomainIcon domain={d.name} />
                  </span>
                  <span className="domainMain">
                    <b>{d.name}</b>
                    <small>
                      {count} {count === 1 ? 'address' : 'addresses'}
                      {d.catchAll ? ' · catch-all' : ''}
                      {d.zone && !d.apex ? ' · subdomain of ' + d.zone : ''}
                      {d.simulated ? ' · local simulation' : ''}
                      {session.accounts.length > 1
                        ? ' · ' +
                          (session.accounts.find((a) => a.id === d.account)
                            ?.label ?? 'Unknown account')
                        : ''}
                    </small>
                  </span>
                  <span className="domainStates">
                    <StatusPill state={d.receiving} label="Receive" />
                    <StatusPill state={d.sending} label="Send" />
                  </span>
                </Link>
              </li>
            )
          })}
        </ul>
      ) : (
        <div className="empty compact">
          <span className="emptyIcon">
            <Globe size={26} />
          </span>
          <h2>No domains yet</h2>
          {session.admin && !session.mainAccount && !session.accounts.length ? (
            <p>
              Domains connect through the Cloudflare account they’re on.{' '}
              <Link to="/settings/accounts/new">Add your account</Link> first.
            </p>
          ) : session.admin ? (
            <p>
              Connect a domain from any of your Cloudflare accounts to get
              started. Domains on another account?{' '}
              <Link to="/settings/accounts/new">Add that account</Link> first.
            </p>
          ) : (
            <p>An admin of this workspace connects its domains.</p>
          )}
        </div>
      )}
    </section>
  )
}
