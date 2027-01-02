import { Link, useRouter } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from '@ui-sdk/react/collapsible'
import { Field, FieldLabel } from '@ui-sdk/react/field'
import {
  Progress,
  ProgressIndicator,
  ProgressLabel,
  ProgressTrack,
} from '@ui-sdk/react/progress'
import { Archive, ChevronDown, Play, RefreshCcw, Square } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  eventText,
  type AppDetail,
  type AppHome,
  type CardAction,
  type PendingWork,
} from '../apps-model'
import { api } from '../mail-api'
import { CardParts, readable } from './app-cards'
import { refreshPlaces } from './app-places'
import { useAppRun } from './app-run'
import { onAppChanged } from './app-widgets'
import { StringSelect } from './apps'
import { ago } from './data'
import { toast } from './toast'

export function AppHomeCards({ app }: { app: AppDetail }) {
  const [home, setHome] = useState<AppHome | null>(null)
  const shows = app.events.includes('home') && app.mode !== 'off'
  const load = useCallback(
    () =>
      api<AppHome>('app/home?' + new URLSearchParams({ id: app.id }))
        .then(setHome, (e) => setHome({ cards: [], links: {}, error: (e as Error).message }))
        .then(refreshPlaces),
    [app.id],
  )
  useEffect(() => {
    if (shows) void load()
  }, [shows, load, app.mode, app.settings, app.granted, app.pastRun?.state])
  const global = app.commands.filter((c) => c.context === 'global')
  const { run: start, dialog } = useAppRun()
  const running = useRef(false)
  const run = async (title: string, command: string, args?: CardAction['args']) => {
    running.current = true
    await start(app.id, title, command, { args })
    running.current = false
    if (shows) await load()
  }
  useEffect(
    () => onAppChanged((id) => void (id === app.id && shows && !running.current && load())),
    [app.id, shows, load],
  )
  const inCards = new Set(home?.cards.flatMap((c) => c.actions?.map((a) => a.command) ?? []))
  const rest = global.filter((c) => !inCards.has(c.id))
  if (app.mode === 'off' || (!shows && !global.length)) return null
  return (
    <>
      {shows && !home && (
        <section className="card appHomeLoading" aria-busy="true">
          <span className="visuallyHidden">Loading</span>
        </section>
      )}
      {home?.error && (
        <section className="card">
          <p className="error">
            {app.name} couldn’t show its page: {home.error}
          </p>
          <div>
            <Button className="small" onClick={() => void load()}>
              <RefreshCcw size={14} /> Try again
            </Button>
          </div>
        </section>
      )}
      {home?.cards.map((card, i) => (
        <section className="card appHome" key={card.title + i}>
          <h2>{readable(card.title)}</h2>
          <CardParts card={card} links={home.links} onRun={(a) => run(a.label, a.command, a.args)} />
        </section>
      ))}
      {rest.length > 0 && (!shows || home) && (
        <section className="card">
          <h2>Commands</h2>
          <div className="commandButtons">
            {rest.map((c) => (
              <Command key={c.id} label={c.label} onRun={() => run(c.label, c.id)} />
            ))}
          </div>
        </section>
      )}
      {dialog}
    </>
  )
}

function Command({ label, onRun }: { label: string; onRun: () => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  return (
    <Button
      disabled={busy}
      onClick={async () => {
        setBusy(true)
        await onRun()
        setBusy(false)
      }}
    >
      <Play size={15} /> {busy ? 'Working…' : label}
    </Button>
  )
}

const SPANS = [
  { value: '30', label: 'The past 30 days' },
  { value: '90', label: 'The past 3 months' },
  { value: '365', label: 'The past year' },
  { value: '3650', label: 'All mail' },
]
// Matches server cap in src/server/apps/past.ts.
const MOST = 2000

export function PastMail({ app, apply }: { app: AppDetail; apply: (a: AppDetail) => void }) {
  const router = useRouter()
  const [days, setDays] = useState('30')
  const [count, setCount] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const run = app.pastRun
  const running = run?.state === 'running'
  const live = app.mode !== 'off' && app.mode !== 'dry-run'
  useEffect(() => {
    if (!app.past || running) return
    let current = true
    setCount(null)
    api<{ messages: number }>('app/past?' + new URLSearchParams({ id: app.id, days })).then(
      (r) => current && setCount(r.messages),
      () => {},
    )
    return () => {
      current = false
    }
  }, [app.id, app.past, days, running])
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => void router.invalidate(), 3000)
    return () => clearInterval(timer)
  }, [running, router])
  if (!app.past) return null
  const act = async (path: string, body: object) => {
    setBusy(true)
    try {
      apply(await api<AppDetail>(path, { id: app.id, ...body }))
    } catch (e) {
      toast((e as Error).message, { type: 'error' })
    } finally {
      setBusy(false)
    }
  }
  const n = Math.min(count ?? 0, MOST)
  const ai = app.requested.includes('ai')
  return (
    <section className="card">
      <div className="cardHead">
        <div>
          <h2>
            <Archive size={17} aria-hidden="true" /> Run on past mail
          </h2>
          <p className="hint">Sorts and records older mail like new mail. Never replies or alerts.</p>
        </div>
      </div>
      {running ? (
        <>
          <Progress className="appProgress" value={run.seen} max={Math.max(1, run.total)}>
            <div className="appProgressHead">
              <ProgressLabel>
                {run.seen.toLocaleString()} of {run.total.toLocaleString()} messages
              </ProgressLabel>
              <small>
                {run.acted.toLocaleString()} changed{run.failed ? ` · ${run.failed.toLocaleString()} failed` : ''}
              </small>
            </div>
            <ProgressTrack>
              <ProgressIndicator />
            </ProgressTrack>
          </Progress>
          {!run.seen && !run.note && <p className="hint">Starting soon. New mail goes first.</p>}
          {run.note && <p className="notice warn">{run.note}</p>}
          <div>
            <Button disabled={busy} onClick={() => act('app/past/stop', {})}>
              <Square size={13} /> Stop
            </Button>
          </div>
        </>
      ) : (
        <>
          <div className="appControlBar">
            <Field className="appControlGrow">
              <FieldLabel>How far back</FieldLabel>
              <StringSelect value={days} onChange={setDays} items={SPANS} />
            </Field>
            <Button className="primary" disabled={busy || !live || !count} onClick={() => act('app/past', { days: Number(days) })}>
              <Play size={15} /> {count ? `Run on ${n.toLocaleString()} ${n === 1 ? 'message' : 'messages'}` : 'Run'}
            </Button>
          </div>
          <p className="hint">
            {!live
              ? 'Turn the app on first.'
              : count === 0
                ? 'No mail from then for its addresses.'
                : [
                    count !== null && count > MOST ? `The newest ${MOST.toLocaleString()} of ${count.toLocaleString()} messages.` : '',
                    ai && count ? 'Messages it reads with AI count toward its daily AI calls. If it runs out, it goes on tomorrow.' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
          </p>
          {run && (
            <p className="hint">
              Last run {ago(run.updatedAt)}: {run.state === 'stopped' ? 'stopped after' : 'processed'} {run.seen.toLocaleString()}{' '}
              {run.seen === 1 ? 'message' : 'messages'}, changed {run.acted.toLocaleString()}
              {run.failed ? `, ${run.failed.toLocaleString()} failed` : ''}.
            </p>
          )}
        </>
      )}
    </section>
  )
}

function WorkRow({ w }: { w: PendingWork }) {
  return (
    <li>
      <div className="activityHead">
        <span className="status" data-state={w.state === 'failed' ? 'action' : undefined}>
          {w.state === 'failed' ? 'Gave up' : 'Waiting'}
        </span>
        <small>
          {w.state === 'waiting' ? `Next try ${soon(w.at)}` : `Tried ${w.attempts} ${w.attempts === 1 ? 'time' : 'times'}`} · {eventText(w.event)}
        </small>
        {w.threadId && (
          <Link
            to="/mail/$folder/$thread"
            params={{ folder: ['sent', 'archive', 'quarantine', 'trash'].includes(w.folder ?? '') ? w.folder! : 'inbox', thread: w.threadId }}
            className="link appWorkThread"
          >
            {w.subject || '(No subject)'}
          </Link>
        )}
      </div>
      {w.error && <p>{w.error}</p>}
    </li>
  )
}

export function WaitingWork({ app, work, admin, onRetried }: { app: AppDetail; work: PendingWork[]; admin: boolean; onRetried: () => void }) {
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(false)
  if (!work.length) return null
  const preview = work.slice(0, 3)
  const overflow = work.slice(3)
  const failed = work.filter((w) => w.state === 'failed').length
  const waiting = work.length - failed
  return (
    <section className="card appQueueCard">
      <div className="cardHead">
        <div>
          <h2>
            Pending queue
            <span className="appCountBadge" data-tone={failed ? 'warn' : undefined}>
              {work.length}
            </span>
          </h2>
          <p className="hint">
            {[
              waiting ? `${waiting} waiting to retry` : '',
              failed ? `${failed} couldn’t be handled` : '',
            ]
              .filter(Boolean)
              .join(' · ')}
            . Your mail arrived as usual.
          </p>
        </div>
        {admin && (
          <Button
            className="small"
            disabled={busy}
            onClick={async () => {
              setBusy(true)
              try {
                const { queued } = await api<{ queued: number }>('app/retry', { id: app.id })
                toast(`Trying ${queued} ${queued === 1 ? 'message' : 'messages'} again`, { type: 'success' })
                onRetried()
              } catch (e) {
                toast((e as Error).message, { type: 'error' })
              } finally {
                setBusy(false)
              }
            }}
          >
            <RefreshCcw size={14} /> Try all now
          </Button>
        )}
      </div>
      <div className="appQueueBody">
        <ul className="activity appQueueList" data-expanded={open && overflow.length > 0 ? '' : undefined}>
          {preview.map((w) => (
            <WorkRow key={w.event + w.messageId} w={w} />
          ))}
        </ul>
        {overflow.length > 0 && (
          <Collapsible open={open} onOpenChange={setOpen} className="appQueueMore">
            <CollapsiblePanel>
              <ul className="activity appQueueList appQueueOverflow">
                {overflow.map((w) => (
                  <WorkRow key={w.event + w.messageId} w={w} />
                ))}
              </ul>
            </CollapsiblePanel>
            <CollapsibleTrigger className="appQueueTrigger">
              {(state) => (
                <>
                  <span>{state.open ? `Hide ${overflow.length} more` : `Show ${overflow.length} more`}</span>
                  <ChevronDown size={15} className="appQueueChevron" aria-hidden="true" />
                </>
              )}
            </CollapsibleTrigger>
          </Collapsible>
        )}
      </div>
    </section>
  )
}

function soon(at: number) {
  const minutes = Math.round((at - Date.now()) / 60_000)
  if (minutes < 6) return 'in a few minutes'
  if (minutes < 90) return `in ${minutes} minutes`
  const date = new Date(at)
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  return date.toDateString() === new Date().toDateString() ? `at ${time}` : `tomorrow at ${time}`
}
