import { Button } from '@ui-sdk/react/button'
import { Field, FieldLabel } from '@ui-sdk/react/field'
import { Input } from '@ui-sdk/react/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectItemIndicator,
  SelectTrigger,
  SelectValue,
} from '@ui-sdk/react/select'
import { Check, ChevronDown, Download } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { api } from '../mail-api'
import type { AuditEvent } from '../server/audit'
import {
  actionName,
  CATEGORIES,
  dayStart,
  deviceName,
  STATUSES,
} from './audit-names'
import { toast } from './toast'

type Page = { items: AuditEvent[]; next: number | null; actors?: string[] }

const BLANK = { q: '', category: '', actor: '', status: '', from: '', to: '' }

const exactly = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'medium',
})
const clock = new Intl.DateTimeFormat(undefined, {
  hour: 'numeric',
  minute: '2-digit',
})
const dayName = new Intl.DateTimeFormat(undefined, {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
})

const queryOf = (f: typeof BLANK) => {
  const query = new URLSearchParams()
  for (const key of ['q', 'category', 'actor', 'status'] as const)
    if (f[key].trim()) query.set(key, f[key].trim())
  const from = dayStart(f.from)
  const to = dayStart(f.to, 1)
  if (from !== undefined) query.set('from', String(from))
  if (to !== undefined) query.set('to', String(to))
  return query
}

/** Times are recorded in UTC; the page shows them by this device's clock. */
const localTimes = (text: string) =>
  text.replace(/\b\d{4}-\d\d-\d\dT[\d:.]+Z\b/g, (iso) => {
    const at = Date.parse(iso)
    return Number.isNaN(at) ? iso : exactly.format(at)
  })

/** Who changed what in this workspace, and when. Only admins see it. */
export function AuditLog() {
  const [filters, setFilters] = useState(BLANK)
  const [items, setItems] = useState<AuditEvent[] | null>(null)
  const [next, setNext] = useState<number | null>(null)
  const [actors, setActors] = useState<string[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [round, setRound] = useState(0)
  const set = (change: Partial<typeof BLANK>) =>
    setFilters((f) => ({ ...f, ...change }))
  const filtered = Object.values(filters).some((v) => v.trim())
  // Only the last search asked for is shown, whatever order answers come in.
  const asked = useRef(0)

  useEffect(() => {
    const mine = ++asked.current
    const abort = new AbortController()
    const timer = setTimeout(
      () => {
        setBusy(true)
        api<Page>('audit?' + queryOf(filters), undefined, {}, abort.signal)
          .then((page) => {
            if (asked.current !== mine) return
            setItems(page.items)
            setNext(page.next)
            if (page.actors) setActors(page.actors)
            setError('')
          })
          .catch((e: Error) => {
            if (asked.current === mine && !abort.signal.aborted)
              setError(e.message)
          })
          .finally(() => asked.current === mine && setBusy(false))
      },
      // Waits for a pause in typing; the first load doesn't.
      items ? 250 : 0,
    )
    return () => {
      clearTimeout(timer)
      abort.abort()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters, round])

  const older = async () => {
    if (next === null || busy) return
    const mine = asked.current
    setBusy(true)
    try {
      const query = queryOf(filters)
      query.set('before', String(next))
      const page = await api<Page>('audit?' + query)
      if (asked.current !== mine) return
      setItems((list) => [...(list ?? []), ...page.items])
      setNext(page.next)
    } catch (e) {
      toast((e as Error).message, { type: 'error' })
    } finally {
      if (asked.current === mine) setBusy(false)
    }
  }

  const days: { day: string; items: AuditEvent[] }[] = []
  for (const item of items ?? []) {
    const day = dayName.format(item.at)
    const last = days.at(-1)
    if (last?.day === day) last.items.push(item)
    else days.push({ day, items: [item] })
  }

  return (
    <section className="card auditLog">
      <p className="hint">
        Sign-ins, team and settings changes, mail sent, and everything done with
        the API. Entries can’t be edited, and are kept for a year.
      </p>
      <form
        className="auditFilters"
        role="search"
        aria-label="Filter the audit log"
        onSubmit={(e) => e.preventDefault()}
      >
        <Field className="wide">
          <FieldLabel>Search</FieldLabel>
          <Input
            type="search"
            value={filters.q}
            maxLength={200}
            placeholder="Address, domain, key, IP…"
            onValueChange={(q) => set({ q })}
          />
        </Field>
        <Filter
          label="Activity"
          any="All activity"
          value={filters.category}
          options={Object.entries(CATEGORIES)}
          onChange={(category) => set({ category })}
        />
        <Filter
          label="Person"
          any="Everyone"
          value={filters.actor}
          options={actors.map((a) => [a, a])}
          onChange={(actor) => set({ actor })}
        />
        <Filter
          label="Result"
          any="Any result"
          value={filters.status}
          options={Object.entries(STATUSES)}
          onChange={(status) => set({ status })}
        />
        <Field className="half">
          <FieldLabel>From</FieldLabel>
          <Input
            type="date"
            value={filters.from}
            max={filters.to || undefined}
            onValueChange={(from) => set({ from })}
          />
        </Field>
        <Field className="half">
          <FieldLabel>To</FieldLabel>
          <Input
            type="date"
            value={filters.to}
            min={filters.from || undefined}
            onValueChange={(to) => set({ to })}
          />
        </Field>
      </form>
      <div className="cardActions">
        <a
          className="button"
          href={'/api/audit/export?' + queryOf(filters)}
          download
        >
          <Download size={16} /> Export {filtered ? 'these' : 'all'} as CSV
        </a>
        {filtered && (
          <Button className="ghost" onClick={() => setFilters(BLANK)}>
            Clear filters
          </Button>
        )}
      </div>

      {error ? (
        <div className="error" role="alert">
          <p>{error}</p>
          <Button className="small" onClick={() => setRound((n) => n + 1)}>
            Try again
          </Button>
        </div>
      ) : items === null ? (
        <div aria-busy="true" aria-label="Loading">
          <span className="skeleton line long" />
          <span className="skeleton line" />
        </div>
      ) : !items.length ? (
        <p className="hint" role="status">
          {filtered
            ? 'Nothing matches these filters.'
            : 'Nothing recorded yet. Changes show up here as they happen.'}
        </p>
      ) : (
        <div className="auditDays" aria-busy={busy || undefined}>
          {days.map(({ day, items }) => (
            <section key={day}>
              <h3>{day}</h3>
              <ul className="auditList">
                {items.map((e) => (
                  <Entry key={e.seq} event={e} />
                ))}
              </ul>
            </section>
          ))}
          {next !== null && (
            <Button disabled={busy} onClick={() => void older()}>
              {busy ? 'Loading…' : 'Show older'}
            </Button>
          )}
        </div>
      )}
    </section>
  )
}

function Entry({ event: e }: { event: AuditEvent }) {
  const where = [
    e.via === 'api-key'
      ? 'API key' + (e.keyName ? ` “${e.keyName}”` : '')
      : e.via === 'schedule'
        ? 'Sent on schedule'
        : deviceName(e.agent),
    e.ip,
  ].filter(Boolean)
  return (
    <li>
      <time
        dateTime={new Date(e.at).toISOString()}
        title={exactly.format(e.at)}
      >
        {clock.format(e.at)}
      </time>
      <div>
        <p>
          <b>{actionName(e.action)}</b>
          {e.status !== 'ok' && (
            <em className="pill" data-tone="warn">
              {STATUSES[e.status]}
            </em>
          )}
        </p>
        {(e.target || e.detail) && (
          <p className="auditDetail">
            {[e.target, e.detail && localTimes(e.detail)]
              .filter(Boolean)
              .join(' · ')}
          </p>
        )}
        <p className="hint">{[e.actor, ...where].join(' · ')}</p>
      </div>
    </li>
  )
}

/** A choice where the first option is no filter. */
function Filter({
  label,
  any,
  value,
  options,
  onChange,
}: {
  label: string
  any: string
  value: string
  options: [string, string][]
  onChange: (value: string) => void
}) {
  const ANY = 'any'
  const items = [
    { value: ANY, label: any },
    ...options.map(([value, label]) => ({ value, label })),
  ]
  return (
    <Field>
      <FieldLabel>{label}</FieldLabel>
      <Select
        value={value || ANY}
        onValueChange={(next) =>
          typeof next === 'string' && onChange(next === ANY ? '' : next)
        }
        items={items}
      >
        <SelectTrigger className="selectTrigger">
          <SelectValue />
          <ChevronDown size={16} aria-hidden="true" />
        </SelectTrigger>
        <SelectContent className="menu selectContent">
          {items.map((i) => (
            <SelectItem key={i.value} value={i.value}>
              <SelectItemIndicator>
                <Check size={15} />
              </SelectItemIndicator>
              {i.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  )
}
