import { createFileRoute, Link, useRouter } from '@tanstack/react-router'
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@ui-sdk/react/alert-dialog'
import { Button } from '@ui-sdk/react/button'
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogTitle,
} from '@ui-sdk/react/dialog'
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field'
import { Input } from '@ui-sdk/react/input'
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from '@ui-sdk/react/segmented-control'
import { Tabs, TabsList, TabsPanel, TabsTab } from '@ui-sdk/react/tabs'
import { Textarea } from '@ui-sdk/react/textarea'
import {
  ArrowLeft,
  FileUp,
  FlaskConical,
  Globe,
  History,
  Play,
  RefreshCcw,
  Sparkles,
  Trash2,
  Undo2,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { api } from '../mail-api'
import type { Session } from '../model'
import {
  EVENT_TEXT,
  type Activity,
  type AppDetail,
  type Card,
  type Outcome,
  type Permission,
  type ReplayItem,
  type Run,
} from '../apps-model'
import {
  AddressPicker,
  CardView,
  ModePicker,
  OutcomeList,
  PermissionPicker,
  ReplayResults,
  scopeText,
  SettingsForm,
  STATUS_TEXT,
} from '../ui/apps'
import { ago, longDate } from '../ui/data'
import { toast } from '../ui/toast'
import { AppIcon } from '../ui/app-icon'

const TABS = ['overview', 'settings', 'knowledge', 'memory', 'activity', 'code'] as const
type Tab = (typeof TABS)[number]

export const Route = createFileRoute('/_app/apps/$app')({
  validateSearch: (search: Record<string, unknown>): { tab?: Tab } => ({
    tab: TABS.includes(search.tab as Tab) ? (search.tab as Tab) : undefined,
  }),
  loader: ({ params }) => api<AppDetail>('app?' + new URLSearchParams({ id: params.app })),
  staleTime: 0,
  component: AppPage,
})

function useRun() {
  const [busy, setBusy] = useState('')
  const run = async (key: string, work: () => Promise<unknown>, done?: string) => {
    setBusy(key)
    try {
      await work()
      if (done) toast(done, { type: 'success' })
    } catch (e) {
      toast((e as Error).message, { type: 'error' })
    } finally {
      setBusy('')
    }
  }
  return { busy, run }
}

function Remove({ app, onDone }: { app: AppDetail; onDone: () => void }) {
  return (
    <AlertDialog
      onOpenChange={(open, details) => {
        if (!open && details.returnValue === 'confirm') onDone()
      }}
    >
      <AlertDialogTrigger className="button ghost danger">
        <Trash2 size={16} /> Remove app
      </AlertDialogTrigger>
      <AlertDialogBackdrop className="backdrop" />
      <AlertDialogContent className="dialog">
        <AlertDialogTitle>Remove {app.name}?</AlertDialogTitle>
        <AlertDialogDescription>
          Its settings, knowledge, memory, stored data and activity are deleted. Labels it added to messages stay.
        </AlertDialogDescription>
        <div className="dialogActions">
          <AlertDialogClose className="ghost">Cancel</AlertDialogClose>
          <AlertDialogClose value="confirm" className="primary dangerFill" data-agent-confirm={`Remove ${app.name}`}>
            Remove
          </AlertDialogClose>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function Usage({ app }: { app: AppDetail }) {
  const days = Array.from({ length: 14 }, (_, i) => new Date(Date.now() - (13 - i) * 86_400_000).toISOString().slice(0, 10))
  const byDay = new Map(app.usage.map((u) => [u.day, u]))
  const max = Math.max(1, ...app.usage.map((u) => u.events))
  const total = app.usage.reduce((n, u) => ({ events: n.events + u.events, ai: n.ai + u.ai_calls, tokens: n.tokens + u.tokens }), { events: 0, ai: 0, tokens: 0 })
  return (
    <div className="usage">
      <div className="usageBars" role="img" aria-label={`${total.events} runs in the last 14 days`}>
        {days.map((d) => (
          <span key={d} title={`${d}: ${byDay.get(d)?.events ?? 0} runs, ${byDay.get(d)?.ai_calls ?? 0} AI calls`}>
            <i style={{ height: `${((byDay.get(d)?.events ?? 0) / max) * 100}%` }} />
          </span>
        ))}
      </div>
      <p className="hint">
        Last 14 days: {total.events} runs · {total.ai} AI calls · {total.tokens.toLocaleString()} tokens
      </p>
    </div>
  )
}

function Replay({ app, code }: { app: AppDetail; code?: string }) {
  const [items, setItems] = useState<ReplayItem[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [limit, setLimit] = useState('15')
  const start = async () => {
    setBusy(true)
    try {
      const r = await api<{ items: ReplayItem[] }>('app/replay', { id: app.id, code, limit: Number(limit) })
      setItems(r.items)
    } catch (e) {
      toast((e as Error).message, { type: 'error' })
    } finally {
      setBusy(false)
    }
  }
  if (!app.events.includes('mail.received')) return null
  return (
    <section className="card">
      <div className="cardHead">
        <div>
          <h2>
            <FlaskConical size={18} /> Test on recent mail
          </h2>
          <p className="hint">Runs the app on your latest messages and shows what it would do. Nothing changes.</p>
        </div>
      </div>
      <div className="inlineForm">
        <SegmentedControl value={limit} onValueChange={(v) => v && setLimit(v)} aria-label="Messages to test">
          <SegmentedControlIndicator />
          {['5', '15', '30'].map((n) => (
            <SegmentedControlItem key={n} value={n}>
              {n} messages
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
        <Button className="primary" disabled={busy} onClick={start}>
          <Play size={15} /> {busy ? 'Testing…' : 'Run test'}
        </Button>
      </div>
      {items && <ReplayResults items={items} />}
    </section>
  )
}

function Overview({ app, apply }: { app: AppDetail; apply: (a: AppDetail) => void }) {
  const { busy, run } = useRun()
  const [result, setResult] = useState<{ title: string; cards: Card[]; outcomes: Outcome[]; error: string | null } | null>(null)
  const [confidence, setConfidence] = useState(String(Math.round(app.autopilot.minConfidence * 100)))
  const [intents, setIntents] = useState(app.autopilot.intents.join('\n'))
  const [limit, setLimit] = useState(String(app.aiDailyLimit))
  const update = (patch: object, done: string) => run('update', async () => apply(await api<AppDetail>('app/update', { id: app.id, ...patch })), done)
  const global = app.commands.filter((c) => c.context === 'global')
  return (
    <>
      <section className="card">
        <ModePicker value={app.mode} disabled={!!busy} onChange={(mode) => update({ mode }, 'Mode changed')} />
        {app.lastError && app.failures > 0 && (
          <p className="error">
            Failed {app.failures} time{app.failures === 1 ? '' : 's'} in a row, last {ago(app.lastErrorAt)}: {app.lastError}
          </p>
        )}
        <Usage app={app} />
      </section>
      {global.length > 0 && (
        <section className="card">
          <h2>Commands</h2>
          <div className="commandButtons">
            {global.map((c) => (
              <Button
                key={c.id}
                disabled={!!busy || app.mode === 'off'}
                onClick={() =>
                  run('command', async () => {
                    const r = await api<{ cards: Card[]; outcomes: Outcome[]; error: string | null }>('app/command', { id: app.id, command: c.id })
                    setResult({ title: c.label, ...r })
                  })
                }
              >
                <Play size={15} /> {c.label}
              </Button>
            ))}
          </div>
          {app.commands.some((c) => c.context === 'message') && (
            <p className="hint">Message commands are in the Apps menu of an open conversation.</p>
          )}
        </section>
      )}
      <Replay app={app} />
      {(app.requested.includes('mail.send') || app.requested.includes('ai')) && (
        <section className="card">
          <h2>Limits</h2>
          <form
            className="settingsForm"
            onSubmit={(e) => {
              e.preventDefault()
              void update(
                {
                  aiDailyLimit: Math.max(0, Number(limit) || 0),
                  ...(app.requested.includes('mail.send')
                    ? {
                        autopilot: {
                          minConfidence: Math.max(0, Math.min(100, Number(confidence) || 0)) / 100,
                          intents: intents.split('\n').map((s) => s.trim()).filter(Boolean),
                        },
                      }
                    : {}),
                },
                'Limits saved',
              )
            }}
          >
            {app.requested.includes('mail.send') && (
              <>
                <Field>
                  <FieldLabel>Autopilot sends only at confidence of at least (%)</FieldLabel>
                  <Input inputMode="numeric" value={confidence} onValueChange={setConfidence} />
                  <FieldDescription>Less confident replies are saved as drafts.</FieldDescription>
                </Field>
                <Field>
                  <FieldLabel>Autopilot only for these kinds of message</FieldLabel>
                  <Textarea value={intents} onValueChange={setIntents} rows={3} placeholder="Leave empty for all, or one per line, like shipping_question" />
                  <FieldDescription>The app labels each reply with a kind; see them in Activity.</FieldDescription>
                </Field>
              </>
            )}
            {app.requested.includes('ai') && (
              <Field>
                <FieldLabel>AI calls per day</FieldLabel>
                <Input inputMode="numeric" value={limit} onValueChange={setLimit} />
              </Field>
            )}
            <div>
              <Button type="submit" disabled={!!busy}>
                Save limits
              </Button>
            </div>
          </form>
        </section>
      )}
      <Dialog open={!!result} onOpenChange={(open) => !open && setResult(null)}>
        <DialogBackdrop className="backdrop" />
        <DialogContent className="dialog">
          <DialogTitle>{result?.title}</DialogTitle>
          {result?.error && <p className="error">{result.error}</p>}
          {result?.cards.map((c, i) => <CardView key={i} card={c} />)}
          {!!result?.outcomes.length && <OutcomeList outcomes={result.outcomes} />}
          <div className="dialogActions">
            <DialogClose className="primary">Done</DialogClose>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}

function SettingsTab({ app, apply, session }: { app: AppDetail; apply: (a: AppDetail) => void; session: Session }) {
  const { busy, run } = useRun()
  const [settings, setSettings] = useState(app.settings)
  const [granted, setGranted] = useState<Permission[]>(app.granted)
  const [addresses, setAddresses] = useState(app.addresses)
  const [network, setNetwork] = useState(app.network.join('\n'))
  const [forwardTo, setForwardTo] = useState(app.forwardTo.join('\n'))
  useEffect(() => {
    setSettings(app.settings)
    setGranted(app.granted)
    setAddresses(app.addresses)
  }, [app])
  const lines = (v: string) => v.split(/\n|,/).map((s) => s.trim()).filter(Boolean)
  return (
    <form
      className="tabStack"
      onSubmit={(e) => {
        e.preventDefault()
        void run(
          'save',
          async () =>
            apply(
              await api<AppDetail>('app/update', {
                id: app.id,
                settings,
                granted,
                addresses,
                network: lines(network),
                ...(app.requested.includes('mail.forward') ? { forwardTo: lines(forwardTo) } : {}),
              }),
            ),
          'Saved',
        )
      }}
    >
      {(app.manifest.settings?.length ?? 0) > 0 && (
        <section className="card">
          <h2>Settings</h2>
          <SettingsForm fields={app.manifest.settings ?? []} values={settings} onChange={setSettings} session={session} />
        </section>
      )}
      <section className="card">
        <h2>Permissions</h2>
        <PermissionPicker requested={app.requested} granted={granted} onChange={setGranted} />
        {app.requested.includes('mail.forward') && (
          <Field>
            <FieldLabel>May forward to</FieldLabel>
            <Textarea value={forwardTo} onValueChange={setForwardTo} rows={3} placeholder="One address per line" />
            <FieldDescription>Forwards to any other address are refused.</FieldDescription>
          </Field>
        )}
        <Field>
          <FieldLabel>
            <Globe size={14} /> Websites it may contact
          </FieldLabel>
          {(app.manifest.network?.length ?? 0) > 0 && <FieldDescription>From the app: {app.manifest.network!.join(', ')}</FieldDescription>}
          <Textarea value={network} onValueChange={setNetwork} rows={2} placeholder="More hostnames, one per line, like hooks.example.com" />
        </Field>
      </section>
      <section className="card">
        <h2>Addresses</h2>
        <AddressPicker session={session} value={addresses} onChange={setAddresses} />
      </section>
      <div>
        <Button type="submit" className="primary" disabled={!!busy}>
          {busy ? 'Saving…' : 'Save changes'}
        </Button>
      </div>
    </form>
  )
}

function upload(appId: string, file: File) {
  return new Promise<AppDetail>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', '/api/app/source/upload')
    xhr.setRequestHeader('x-app-id', appId)
    xhr.setRequestHeader('x-file-name', encodeURIComponent(file.name))
    xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream')
    xhr.onload = () => {
      const data = JSON.parse(xhr.responseText || '{}') as AppDetail & { error?: string }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data)
      else reject(new Error(data.error || 'Upload failed.'))
    }
    xhr.onerror = () => reject(new Error('Upload failed. Check your connection.'))
    xhr.send(file)
  })
}

const SOURCE_KIND = { page: 'Page', site: 'Website', text: 'Text', file: 'File', thread: 'Conversation' }

function KnowledgeTab({ app, apply }: { app: AppDetail; apply: (a: AppDetail) => void }) {
  const { busy, run } = useRun()
  const router = useRouter()
  const [url, setUrl] = useState('')
  const [kind, setKind] = useState<'site' | 'page'>('site')
  const [title, setTitle] = useState('')
  const [text, setText] = useState('')
  const file = useRef<HTMLInputElement>(null)
  const pending = app.sources.some((s) => s.status === 'pending' || s.status === 'indexing')
  useEffect(() => {
    if (!pending) return
    const timer = setInterval(() => void router.invalidate(), 4000)
    return () => clearInterval(timer)
  }, [pending, router])
  if (!app.requested.includes('knowledge'))
    return <p className="hint card">This app doesn’t use a knowledge base.</p>
  return (
    <div className="tabStack">
      {!app.granted.includes('knowledge') && <p className="notice warn">The knowledge permission is off, so the app can’t search these yet.</p>}
      <section className="card">
        <h2>Add a website</h2>
        <form
          className="settingsForm"
          onSubmit={(e) => {
            e.preventDefault()
            void run(
              'url',
              async () => {
                apply(await api<AppDetail>('app/source', { id: app.id, kind, url: url.trim() }))
                setUrl('')
              },
              'Reading it now',
            )
          }}
        >
          <Field>
            <FieldLabel>Address</FieldLabel>
            <Input value={url} onValueChange={setUrl} type="url" placeholder="https://your-business.com" required />
          </Field>
          <SegmentedControl value={kind} onValueChange={(v) => v && setKind(v as 'site' | 'page')} aria-label="How much to read">
            <SegmentedControlIndicator />
            <SegmentedControlItem value="site">Whole site (up to 25 pages)</SegmentedControlItem>
            <SegmentedControlItem value="page">Just this page</SegmentedControlItem>
          </SegmentedControl>
          <div>
            <Button type="submit" className="primary" disabled={!!busy}>
              Add
            </Button>
          </div>
        </form>
      </section>
      <section className="card">
        <h2>Add text or a document</h2>
        <form
          className="settingsForm"
          onSubmit={(e) => {
            e.preventDefault()
            void run(
              'text',
              async () => {
                apply(await api<AppDetail>('app/source', { id: app.id, kind: 'text', title: title.trim() || undefined, text }))
                setText('')
                setTitle('')
              },
              'Added',
            )
          }}
        >
          <Field>
            <FieldLabel>Title</FieldLabel>
            <Input value={title} onValueChange={setTitle} placeholder="Return policy" />
          </Field>
          <Field>
            <FieldLabel>Text</FieldLabel>
            <Textarea value={text} onValueChange={setText} rows={6} placeholder="Paste an FAQ, a policy or notes the app should know." required />
          </Field>
          <div className="inlineForm">
            <Button type="submit" disabled={!!busy || !text.trim()}>
              Add text
            </Button>
            <Button className="ghost" disabled={!!busy} onClick={() => file.current?.click()}>
              <FileUp size={16} /> Upload a PDF, Word or text file
            </Button>
            <input
              ref={file}
              type="file"
              hidden
              accept=".pdf,.doc,.docx,.txt,.md,.csv,.html,.htm,.xlsx,.odt"
              onChange={(e) => {
                const f = e.target.files?.[0]
                e.target.value = ''
                if (f) void run('file', async () => apply(await upload(app.id, f)), 'Uploaded; reading it now')
              }}
            />
          </div>
        </form>
      </section>
      <section className="card">
        <h2>Sources</h2>
        {app.sources.length ? (
          <ul className="sources">
            {app.sources.map((s) => (
              <li key={s.id}>
                <div className="domainMain">
                  <b>{s.title}</b>
                  <small>
                    {SOURCE_KIND[s.kind]}
                    {s.url && (s.kind === 'page' || s.kind === 'site') ? ' · ' + s.url : ''}
                    {s.status === 'ready' ? ` · ${s.chunks} passages · read ${ago(s.refreshedAt)}` : ''}
                    {s.refreshHours ? ` · rereads every ${s.refreshHours >= 24 ? s.refreshHours / 24 + ' days' : s.refreshHours + ' hours'}` : ''}
                  </small>
                  {s.error && <small className="danger">{s.error}</small>}
                </div>
                <span className="status" data-state={s.status === 'ready' ? 'ready' : s.status === 'failed' ? 'action' : undefined}>
                  {s.status === 'ready' ? 'Ready' : s.status === 'failed' ? 'Failed' : 'Reading…'}
                </span>
                <Button className="ghost icon" aria-label={'Read ' + s.title + ' again'} disabled={!!busy} onClick={() => run('refresh', async () => apply(await api<AppDetail>('app/source/action', { source: s.id, action: 'refresh' })))}>
                  <RefreshCcw size={16} />
                </Button>
                <Button className="ghost icon" aria-label={'Remove ' + s.title} disabled={!!busy} onClick={() => run('remove', async () => apply(await api<AppDetail>('app/source/action', { source: s.id, action: 'remove' })), 'Removed')}>
                  <Trash2 size={16} />
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="hint">Nothing yet. You can also add a conversation from its Apps menu.</p>
        )}
      </section>
    </div>
  )
}

function MemoryTab({ app, apply }: { app: AppDetail; apply: (a: AppDetail) => void }) {
  const { busy, run } = useRun()
  const [fact, setFact] = useState('')
  const ORIGIN = { owner: 'You', learned: 'From your edits', app: 'The app' }
  return (
    <div className="tabStack">
      <section className="card">
        <h2>Lessons</h2>
        <p className="hint">
          The app follows these. When you edit a draft it wrote and send it, Powerbox compares the two and adds what it learns here.
        </p>
        <form
          className="inlineForm"
          onSubmit={(e) => {
            e.preventDefault()
            void run('add', async () => {
              apply(await api<AppDetail>('app/memory', { id: app.id, fact }))
              setFact('')
            })
          }}
        >
          <Field>
            <FieldLabel>New lesson</FieldLabel>
            <Input value={fact} onValueChange={setFact} placeholder="Always offer a call for orders over $500" required />
          </Field>
          <Button type="submit" className="primary" disabled={!!busy || !fact.trim()}>
            Add
          </Button>
        </form>
        {app.memory.length ? (
          <ul className="sources">
            {app.memory.map((m) => (
              <li key={m.id}>
                <div className="domainMain">
                  <b>{m.fact}</b>
                  <small>
                    {ORIGIN[m.origin]} · {ago(m.created_at)}
                  </small>
                </div>
                <Button className="ghost icon" aria-label={'Forget: ' + m.fact} disabled={!!busy} onClick={() => run('delete', async () => apply(await api<AppDetail>('app/memory/delete', { id: app.id, memory: m.id })))}>
                  <Trash2 size={16} />
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="hint">No lessons yet.</p>
        )}
      </section>
      {app.requested.includes('storage') && (
        <section className="card">
          <h2>Stored data</h2>
          <p className="hint">The app keeps {app.storedKeys} item{app.storedKeys === 1 ? '' : 's'} of its own data.</p>
          <div>
            <Button className="ghost danger" disabled={!!busy || !app.storedKeys} onClick={() => run('clear', async () => apply(await api<AppDetail>('app/storage/clear', { id: app.id })), 'Stored data cleared')}>
              Clear stored data
            </Button>
          </div>
        </section>
      )}
    </div>
  )
}

const FILTERS = [
  { value: '', label: 'All' },
  { value: 'applied', label: 'Done' },
  { value: 'downgraded', label: 'Drafted' },
  { value: 'dry-run', label: 'Would do' },
  { value: 'blocked', label: 'Refused' },
  { value: 'failed', label: 'Failed' },
]

function ActivityTab({ app }: { app: AppDetail }) {
  const [status, setStatus] = useState('')
  const [items, setItems] = useState<Activity[]>([])
  const [runs, setRuns] = useState<Run[]>([])
  const [more, setMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const { busy, run } = useRun()
  const load = async (before?: number) => {
    setLoading(true)
    try {
      const r = await api<{ items: Activity[]; more: boolean; runs: Run[] }>(
        'app/activity?' + new URLSearchParams({ id: app.id, status, ...(before ? { before: String(before) } : {}) }),
      )
      setItems((list) => (before ? [...list, ...r.items] : r.items))
      setMore(r.more)
      if (!before) setRuns(r.runs)
    } catch (e) {
      toast((e as Error).message, { type: 'error' })
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    void load()
  }, [app.id, status])
  return (
    <div className="tabStack">
      <section className="card">
        <div className="cardHead">
          <h2>
            <History size={18} /> Activity
          </h2>
          <Button className="ghost icon" aria-label="Refresh" onClick={() => void load()}>
            <RefreshCcw size={16} />
          </Button>
        </div>
        <SegmentedControl value={status} onValueChange={(v) => setStatus(v ?? '')} aria-label="Show" className="filters">
          <SegmentedControlIndicator />
          {FILTERS.map((f) => (
            <SegmentedControlItem key={f.value} value={f.value}>
              {f.label}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
        {items.length ? (
          <ul className="activity">
            {items.map((a) => (
              <li key={a.id} data-status={a.status}>
                <div className="activityHead">
                  <span className="status" data-state={a.status === 'blocked' || a.status === 'failed' ? 'action' : a.status === 'undone' ? undefined : 'ready'}>
                    {STATUS_TEXT[a.status]}
                  </span>
                  <time dateTime={new Date(a.at).toISOString()} title={longDate(a.at)}>
                    {ago(a.at)}
                  </time>
                  <small>{EVENT_TEXT[a.event] ?? a.event}</small>
                </div>
                <p>{a.detail}</p>
                <div className="activityFoot">
                  {a.threadId && (
                    <Link
                      to="/mail/$folder/$thread"
                      params={{ folder: ['sent', 'archive', 'quarantine'].includes(a.folder ?? '') ? a.folder! : 'inbox', thread: a.threadId }}
                      className="link"
                    >
                      {a.subject || '(No subject)'}
                    </Link>
                  )}
                  {a.undoable && (
                    <Button
                      className="small ghost"
                      disabled={!!busy}
                      onClick={() =>
                        run('undo', async () => {
                          await api('app/undo', { activity: a.id })
                          setItems((list) => list.map((x) => (x.id === a.id ? { ...x, status: 'undone', undoable: false } : x)))
                        }, 'Undone')
                      }
                    >
                      <Undo2 size={14} /> Undo
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="hint">{loading ? 'Loading…' : 'Nothing here yet.'}</p>
        )}
        {more && (
          <Button className="ghost" disabled={loading} onClick={() => void load(items.at(-1)?.id)}>
            Show more
          </Button>
        )}
      </section>
      <section className="card">
        <h2>Recent runs</h2>
        {runs.length ? (
          <ul className="runs">
            {runs.map((r) => (
              <li key={r.id} data-error={r.error ? '' : undefined}>
                <div className="activityHead">
                  <b>{EVENT_TEXT[r.event as keyof typeof EVENT_TEXT] ?? r.event}</b>
                  <small>
                    {ago(r.at)} · {r.duration_ms} ms · {r.effects} effect{r.effects === 1 ? '' : 's'}
                  </small>
                </div>
                {r.error && <p className="danger">{r.error}</p>}
                {r.logs.length > 0 && <pre className="logs">{r.logs.join('\n')}</pre>}
              </li>
            ))}
          </ul>
        ) : (
          <p className="hint">It hasn’t run yet.</p>
        )}
      </section>
    </div>
  )
}

function CodeTab({ app, apply }: { app: AppDetail; apply: (a: AppDetail) => void }) {
  const { busy, run } = useRun()
  return (
    <div className="tabStack">
      <section className="card">
        <div className="cardHead">
          <div>
            <h2>Code</h2>
            <p className="hint">
              {app.template
                ? 'A built-in app. It updates with Powerbox. Change it in the builder to make your own version.'
                : `Version ${app.version} · manifest version ${app.appVersion}`}
            </p>
          </div>
          <Link to="/apps/build" search={{ app: app.id }} className="button">
            <Sparkles size={16} /> Change with the builder
          </Link>
        </div>
        <pre className="code">{app.code}</pre>
      </section>
      {app.versions.length > 0 && (
        <section className="card">
          <h2>Versions</h2>
          <ul className="sources">
            {app.versions.map((v) => (
              <li key={v.version}>
                <div className="domainMain">
                  <b>Version {v.version}</b>
                  <small>
                    {longDate(v.created_at)}
                    {v.note ? ' · ' + v.note : ''}
                  </small>
                </div>
                {v.version !== app.version && (
                  <Button className="small" disabled={!!busy} onClick={() => run('rollback', async () => apply(await api<AppDetail>('app/rollback', { id: app.id, version: v.version })), `Restored version ${v.version}`)}>
                    Restore
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}

function AppPage() {
  const loaded = Route.useLoaderData()
  const { session } = Route.useRouteContext()
  const { tab } = Route.useSearch()
  // On a phone the tabs scroll sideways: keep the chosen one in view.
  useEffect(() => {
    // After the tabs mark the new one as selected.
    const frame = requestAnimationFrame(() =>
      document
        .querySelector('.appTabs [data-slot="tabs-tab"][data-selected]')
        ?.scrollIntoView({ block: 'nearest', inline: 'nearest' }),
    )
    return () => cancelAnimationFrame(frame)
  }, [tab])
  const navigate = Route.useNavigate()
  const router = useRouter()
  const [app, setApp] = useState(loaded)
  useEffect(() => setApp(loaded), [loaded])
  const apply = (next: AppDetail) => {
    setApp(next)
    void router.invalidate()
  }
  return (
    <div className="settingsPage">
      <header className="paneHeader">
        <div className="paneTitle">
          <Link to="/apps" className="button ghost icon" aria-label="Back">
            <ArrowLeft size={20} />
          </Link>
          <AppIcon app={app} />
          <div className="domainTitle">
            <h1>{app.name}</h1>
            <small>
              {scopeText(app.addresses)} · {app.events.map((e) => EVENT_TEXT[e]).join(', ')}
            </small>
          </div>
        </div>
      </header>
      <div className="settingsBody">
        {app.description && <p className="lead">{app.description}</p>}
        {!session.admin && (
          <p className="hint">You can see what this app did and undo it. Only admins of this workspace can change the app.</p>
        )}
        <Tabs
          value={session.admin ? (tab ?? 'overview') : 'activity'}
          onValueChange={(value) => void navigate({ search: { tab: value === 'overview' ? undefined : (value as Tab) }, replace: true })}
          className="appTabs"
        >
          <TabsList aria-label={app.name}>
            {session.admin && <TabsTab value="overview">Overview</TabsTab>}
            {session.admin && <TabsTab value="settings">Settings</TabsTab>}
            {session.admin && app.requested.includes('knowledge') && <TabsTab value="knowledge">Knowledge</TabsTab>}
            {session.admin && <TabsTab value="memory">Memory</TabsTab>}
            <TabsTab value="activity">Activity</TabsTab>
            {session.admin && <TabsTab value="code">Code</TabsTab>}
          </TabsList>
          {session.admin && (
            <>
              <TabsPanel value="overview">
                <Overview app={app} apply={apply} />
              </TabsPanel>
              <TabsPanel value="settings">
                <SettingsTab app={app} apply={apply} session={session} />
              </TabsPanel>
              {app.requested.includes('knowledge') && (
                <TabsPanel value="knowledge">
                  <KnowledgeTab app={app} apply={apply} />
                </TabsPanel>
              )}
              <TabsPanel value="memory">
                <MemoryTab app={app} apply={apply} />
              </TabsPanel>
            </>
          )}
          <TabsPanel value="activity">
            <ActivityTab app={app} />
          </TabsPanel>
          {session.admin && (
            <TabsPanel value="code">
              <CodeTab app={app} apply={apply} />
            </TabsPanel>
          )}
        </Tabs>
        {session.admin && (
          <div className="dangerZone">
            <Remove
              app={app}
              onDone={async () => {
                try {
                  await api('app/remove', { id: app.id })
                  toast(`${app.name} removed`)
                  await navigate({ to: '/apps' })
                } catch (e) {
                  toast((e as Error).message, { type: 'error' })
                }
              }}
            />
          </div>
        )}
      </div>
    </div>
  )
}
