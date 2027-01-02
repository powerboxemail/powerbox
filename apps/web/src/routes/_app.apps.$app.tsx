import { createFileRoute, Link, useRouter } from '@tanstack/react-router'
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '@ui-sdk/react/alert-dialog'
import { Button } from '@ui-sdk/react/button'
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field'
import { Input } from '@ui-sdk/react/input'
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuItemIcon,
  MenuSeparator,
  MenuTrigger,
} from '@ui-sdk/react/menu'
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from '@ui-sdk/react/segmented-control'
import { Tabs, TabsList, TabsPanel, TabsTab, TabsTabIcon } from '@ui-sdk/react/tabs'
import { Textarea } from '@ui-sdk/react/textarea'
import {
  Activity as ActivityIcon,
  AlertTriangle,
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  Brain,
  Check,
  Code2,
  Copy,
  Database,
  Ellipsis,
  FileUp,
  FlaskConical,
  Globe,
  History,
  LayoutGrid,
  Mail,
  Pin,
  PinOff,
  Play,
  RefreshCcw,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Undo2,
  Zap,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../mail-api'
import type { Session } from '../model'
import {
  EVENT_TEXT,
  eventText,
  modeText,
  permissionText,
  type Activity,
  type AppDetail,
  type PendingWork,
  type Permission,
  type ReplayItem,
  type Run,
} from '../apps-model'
import {
  AddressPicker,
  ChipList,
  ModePicker,
  PermissionPicker,
  ReplayResults,
  scopeText,
  SaveStatus,
  SettingsForm,
  StringSelect,
  useAutosave,
} from '../ui/apps'
import { STATUS_TEXT } from '../ui/app-cards'
import { AppHomeCards, PastMail, WaitingWork } from '../ui/app-home'
import { AppIcon } from '../ui/app-icon'
import { setPlace, usePlaces } from '../ui/app-places'
import { WhereItShows } from '../ui/app-where'
import { CodeEditor } from '../ui/code-editor'
import { ago, longDate } from '../ui/data'
import { toast } from '../ui/toast'

const RUNS_ON = ['mail.received', 'mail.sent', 'schedule'] as const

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

function appHealth(app: AppDetail): { label: string; tone: 'ok' | 'warn' | 'danger' | 'muted' } {
  if (app.lastError && app.failures > 0) return { label: 'Failing', tone: 'danger' }
  if (app.mode === 'off') return { label: 'Off', tone: 'muted' }
  if (app.mode === 'dry-run') return { label: 'Test only', tone: 'warn' }
  return { label: modeText(app.mode, app).label, tone: 'ok' }
}

function formatCompact(n: number) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 10_000) return `${Math.round(n / 1_000)}k`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`
  return n.toLocaleString()
}

function last7Days(usage: AppDetail['usage']) {
  const byDay = new Map(usage.map((u) => [u.day, u]))
  const days: { day: string; label: string; events: number; ai_calls: number; tokens: number }[] = []
  for (let i = 6; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86_400_000)
    const day = d.toISOString().slice(0, 10)
    const row = byDay.get(day)
    days.push({
      day,
      label: d.toLocaleDateString(undefined, { weekday: 'short' }),
      events: row?.events ?? 0,
      ai_calls: row?.ai_calls ?? 0,
      tokens: row?.tokens ?? 0,
    })
  }
  return days
}

function RemoveDialog({
  app,
  open,
  onOpenChange,
  onConfirm,
}: {
  app: AppDetail
  open: boolean
  onOpenChange: (open: boolean) => void
  onConfirm: () => void
}) {
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next, details) => {
        onOpenChange(next)
        if (!next && details.returnValue === 'confirm') onConfirm()
      }}
    >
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

function KpiStrip({ app }: { app: AppDetail }) {
  const days = useMemo(() => last7Days(app.usage), [app.usage])
  const runs = days.reduce((n, d) => n + d.events, 0)
  const ai = days.reduce((n, d) => n + d.ai_calls, 0)
  const tokens = days.reduce((n, d) => n + d.tokens, 0)
  const peak = Math.max(1, ...days.map((d) => d.events))
  const usesAi = app.requested.includes('ai')
  const health = appHealth(app)
  return (
    <div className="appKpiGrid">
      <div className="appKpiCard">
        <div className="appKpiTop">
          <span className="appKpiLabel">Runs (7d)</span>
          <div
            className="appSpark"
            role="img"
            aria-label={`Daily runs over the past 7 days: ${days.map((d) => `${d.label} ${d.events}`).join(', ')}`}
          >
            {days.map((d) => (
              <span
                key={d.day}
                className="appSparkBar"
                data-empty={!d.events || undefined}
                title={`${d.day}: ${d.events} run${d.events === 1 ? '' : 's'}`}
                style={{ height: `${Math.max(14, Math.round((d.events / peak) * 100))}%` }}
              />
            ))}
          </div>
        </div>
        <strong className="appKpiVal">{runs.toLocaleString()}</strong>
        <span className="appKpiSub">
          {app.waiting + app.failed > 0
            ? `${app.waiting + app.failed} need attention`
            : `${app.stats.applied.toLocaleString()} applied`}
        </span>
      </div>
      {usesAi && (
        <div className="appKpiCard">
          <span className="appKpiLabel">AI calls (7d)</span>
          <strong className="appKpiVal">{ai.toLocaleString()}</strong>
          <span className="appKpiSub">Cap: {app.aiDailyLimit.toLocaleString()} / day</span>
        </div>
      )}
      {usesAi && (
        <div className="appKpiCard">
          <span className="appKpiLabel">Tokens (7d)</span>
          <strong className="appKpiVal">{formatCompact(tokens)}</strong>
          <span className="appKpiSub">{tokens ? `${tokens.toLocaleString()} total` : 'No usage yet'}</span>
        </div>
      )}
      <div className="appKpiCard">
        <span className="appKpiLabel">Last ran</span>
        <strong className="appKpiVal">{app.lastRunAt ? ago(app.lastRunAt) : 'Not yet'}</strong>
        <span className="appKpiSub" data-tone={health.tone}>
          {health.label} · {app.granted.length}/{app.requested.length} perms
        </span>
      </div>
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
            <FlaskConical size={17} aria-hidden="true" /> Test on recent mail
          </h2>
          <p className="hint">Dry-runs on your latest messages and shows proposed actions. Nothing changes.</p>
        </div>
      </div>
      <div className="appReplayBar">
        <SegmentedControl value={limit} onValueChange={(v) => v && setLimit(v)} aria-label="Messages to test">
          <SegmentedControlIndicator />
          {['5', '15', '30'].map((n) => (
            <SegmentedControlItem key={n} value={n}>
              {n} msgs
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
        <Button className="primary" disabled={busy} onClick={start}>
          <Play size={14} /> {busy ? 'Testing…' : 'Run test'}
        </Button>
      </div>
      {items && <ReplayResults items={items} />}
    </section>
  )
}

function AppProfileCard({ app, admin }: { app: AppDetail; admin: boolean }) {
  const off = app.requested.filter((p) => !app.granted.includes(p))
  return (
    <section className="card appAsideCard">
      <div className="cardHead">
        <h2>App profile</h2>
        {admin && (
          <Link to="/apps/$app" params={{ app: app.id }} search={{ tab: 'settings' }} className="link smallLink">
            Configure
          </Link>
        )}
      </div>
      <dl className="appFacts">
        <div>
          <dt>Source</dt>
          <dd>{app.template ? `Built-in · v${app.appVersion}` : `Custom · Version ${app.version}`}</dd>
        </div>
        <div>
          <dt>Mailbox scope</dt>
          <dd>{scopeText(app.addresses)}</dd>
        </div>
        <div>
          <dt>Permissions</dt>
          <dd>
            <span className="appPermCount" data-warn={off.length > 0 || undefined}>
              {app.granted.length} of {app.requested.length} allowed
            </span>
          </dd>
        </div>
        {app.events.length > 0 && (
          <div>
            <dt>Triggers & surfaces</dt>
            <dd className="appTagRow">
              {app.events.map((e) => (
                <span key={e} className="appSoftTag">
                  {eventText(e)}
                </span>
              ))}
            </dd>
          </div>
        )}
        {(app.requested.includes('knowledge') || app.memory.length > 0 || app.requested.includes('storage')) && (
          <div>
            <dt>Data</dt>
            <dd className="appDataLinks">
              {app.requested.includes('knowledge') && (
                <Link to="/apps/$app" params={{ app: app.id }} search={{ tab: 'knowledge' }} className="appSoftTag linkTag">
                  {app.sources.length} source{app.sources.length === 1 ? '' : 's'}
                </Link>
              )}
              <Link to="/apps/$app" params={{ app: app.id }} search={{ tab: 'memory' }} className="appSoftTag linkTag">
                {app.memory.length} lesson{app.memory.length === 1 ? '' : 's'}
              </Link>
              {app.requested.includes('storage') && (
                <Link to="/apps/$app" params={{ app: app.id }} search={{ tab: 'memory' }} className="appSoftTag linkTag">
                  {app.storedKeys} stored key{app.storedKeys === 1 ? '' : 's'}
                </Link>
              )}
            </dd>
          </div>
        )}
      </dl>
    </section>
  )
}

function Overview({
  app,
  apply,
  admin,
  team,
  showHome,
}: {
  app: AppDetail
  apply: (a: AppDetail) => void
  admin: boolean
  team: boolean
  showHome: boolean
}) {
  const { busy, run } = useRun()
  const [confidence, setConfidence] = useState(String(Math.round(app.autopilot.minConfidence * 100)))
  const [intents, setIntents] = useState(app.autopilot.intents)
  const [limit, setLimit] = useState(String(app.aiDailyLimit))
  const update = (patch: object, done: string) =>
    run('update', async () => apply(await api<AppDetail>('app/update', { id: app.id, ...patch })), done)
  const limits = useAutosave(async (patch: object) => apply(await api<AppDetail>('app/update', { id: app.id, ...patch })))
  const autopilot = (next: { confidence?: string; intents?: string[] }) => ({
    autopilot: {
      minConfidence: Math.max(0, Math.min(100, Number(next.confidence ?? confidence) || 0)) / 100,
      intents: next.intents ?? intents,
    },
  })
  const off = app.requested.filter((p) => !app.granted.includes(p))
  const sends = app.requested.includes('mail.send')
  const hasLimits = sends || app.requested.includes('ai')

  return (
    <div className="appOverviewStack">
      {(app.lastError && app.failures > 0) || app.waiting + app.failed > 0 || off.length > 0 ? (
        <div className="appAlerts">
          {app.lastError && app.failures > 0 && (
            <div className="appBanner" data-tone="danger">
              <ShieldAlert size={16} aria-hidden="true" />
              <div className="appBannerBody">
                <b>
                  Failed {app.failures} time{app.failures === 1 ? '' : 's'} in a row
                </b>
                <span>
                  Last {ago(app.lastErrorAt)}: {app.lastError}
                </span>
              </div>
              <Link to="/apps/$app" params={{ app: app.id }} search={{ tab: 'activity' }} className="button small ghost">
                Inspect
              </Link>
            </div>
          )}
          {app.waiting + app.failed > 0 && (
            <div className="appBanner" data-tone="warn">
              <AlertTriangle size={16} aria-hidden="true" />
              <div className="appBannerBody">
                <b>
                  {[
                    app.waiting
                      ? `${app.waiting} ${app.waiting === 1 ? 'message is' : 'messages are'} waiting to retry`
                      : '',
                    app.failed
                      ? `${app.failed} ${app.failed === 1 ? 'message' : 'messages'} couldn’t be handled`
                      : '',
                  ]
                    .filter(Boolean)
                    .join(', and ')}
                </b>
                <span>Mail delivery wasn’t affected.</span>
              </div>
              <Link to="/apps/$app" params={{ app: app.id }} search={{ tab: 'activity' }} className="button small ghost">
                See which
              </Link>
            </div>
          )}
          {off.length > 0 && admin && (
            <div className="appBanner" data-tone="info">
              <ShieldCheck size={16} aria-hidden="true" />
              <div className="appBannerBody">
                <b>
                  {off.length} permission{off.length === 1 ? '' : 's'} turned off
                </b>
                <span>Not allowed: {off.map((p) => permissionText(p).label.toLowerCase()).join(', ')}.</span>
              </div>
              <Link to="/apps/$app" params={{ app: app.id }} search={{ tab: 'settings' }} className="button small ghost">
                Permissions
              </Link>
            </div>
          )}
        </div>
      ) : null}

      <KpiStrip app={app} />

      <div className="appDetailGrid">
        <div className="appDetailMain">
          {showHome && <AppHomeCards app={app} />}
          {admin && (
            <section className="card">
              <div className="cardHead">
                <div>
                  <h2>Execution & guardrails</h2>
                  <p className="hint">Control how this app acts on incoming mail and set safety boundaries.</p>
                </div>
                <SaveStatus status={limits.status} error={limits.error} />
              </div>
              <ModePicker
                value={app.mode}
                app={app}
                disabled={!!busy}
                onChange={(mode) => update({ mode }, `${app.name}: ${modeText(mode, app).label}`)}
              />
              {hasLimits && (
                <div className="appSectionDivider">
                  <div className="settingsForm">
                    {sends && (
                      <div className="appTwoColFields">
                        <Field>
                          <FieldLabel>Autopilot confidence</FieldLabel>
                          <StringSelect
                            value={confidence}
                            onChange={(v) => {
                              setConfidence(v)
                              limits.queue(autopilot({ confidence: v }), true)
                            }}
                            items={[
                              { value: '60', label: 'Fairly sure (60%)' },
                              { value: '80', label: 'Sure (80%)' },
                              { value: '90', label: 'Very sure (90%)' },
                              { value: '97', label: 'Almost certain (97%)' },
                            ].concat(
                              ['60', '80', '90', '97'].includes(confidence)
                                ? []
                                : [{ value: confidence, label: `${confidence}%` }],
                            )}
                          />
                          <FieldDescription>Lower confidence replies save as drafts instead.</FieldDescription>
                        </Field>
                        {app.requested.includes('ai') && (
                          <Field>
                            <FieldLabel>Daily AI call cap</FieldLabel>
                            <Input
                              inputMode="numeric"
                              value={limit}
                              onValueChange={(v) => {
                                setLimit(v)
                                limits.queue({ aiDailyLimit: Math.max(0, Number(v) || 0) })
                              }}
                            />
                            <FieldDescription>Skips AI until tomorrow once reached.</FieldDescription>
                          </Field>
                        )}
                      </div>
                    )}
                    {!sends && app.requested.includes('ai') && (
                      <Field>
                        <FieldLabel>Daily AI call cap</FieldLabel>
                        <Input
                          inputMode="numeric"
                          value={limit}
                          onValueChange={(v) => {
                            setLimit(v)
                            limits.queue({ aiDailyLimit: Math.max(0, Number(v) || 0) })
                          }}
                        />
                        <FieldDescription>When it reaches this, it skips AI until tomorrow.</FieldDescription>
                      </Field>
                    )}
                    {sends && (
                      <Field>
                        <FieldLabel>Send on its own only for these kinds of message</FieldLabel>
                        <ChipList
                          label="kinds of message"
                          value={intents}
                          onChange={(v) => {
                            setIntents(v)
                            limits.queue(autopilot({ intents: v }), true)
                          }}
                          placeholder="All kinds. Add one to limit it, like shipping_question"
                        />
                        <FieldDescription>The app names the kind of each reply; you’ll see them in Activity.</FieldDescription>
                      </Field>
                    )}
                  </div>
                </div>
              )}
            </section>
          )}
          {admin && <Replay app={app} />}
          {admin && <PastMail app={app} apply={apply} />}
        </div>

        <aside className="appDetailAside">
          <WhereItShows app={app} team={team} />
          <AppProfileCard app={app} admin={admin} />
        </aside>
      </div>
    </div>
  )
}

function SettingsTab({
  app,
  apply,
  session,
  onRequestRemove,
}: {
  app: AppDetail
  apply: (a: AppDetail) => void
  session: Session
  onRequestRemove: () => void
}) {
  // Local state starts from the app once so an autosave landing mid-typing doesn't overwrite keystrokes.
  const [settings, setSettings] = useState(app.settings)
  const [granted, setGranted] = useState<Permission[]>(app.granted)
  const [addresses, setAddresses] = useState(app.addresses)
  const [network, setNetwork] = useState(app.network)
  const [forwardTo, setForwardTo] = useState(app.forwardTo)
  const save = useAutosave(async (patch: object) => apply(await api<AppDetail>('app/update', { id: app.id, ...patch })))
  const hasSettings = (app.manifest.settings?.length ?? 0) > 0

  const permissionsCard = (
    <section className="card appPermCard">
      <div className="cardHead">
        <div>
          <h2>
            <ShieldCheck size={17} aria-hidden="true" /> Permissions
            <span className="appCountBadge">
              {granted.length}/{app.requested.length}
            </span>
          </h2>
          <p className="hint">Turn off anything you don’t want it to do. Enforced at runtime.</p>
        </div>
        {!hasSettings && <SaveStatus status={save.status} error={save.error} />}
      </div>
      <PermissionPicker
        requested={app.requested}
        granted={granted}
        onChange={(next) => {
          setGranted(next)
          save.queue({ granted: next }, true)
        }}
      />
      {app.requested.includes('mail.forward') && (
        <Field>
          <FieldLabel>May forward to</FieldLabel>
          <ChipList
            label="forwarding addresses"
            value={forwardTo}
            onChange={(v) => {
              setForwardTo(v)
              save.queue({ forwardTo: v }, true)
            }}
            placeholder="An address, like books@accountant.example"
          />
          <FieldDescription>Forwards to any other address are refused.</FieldDescription>
        </Field>
      )}
      <Field>
        <FieldLabel>
          <Globe size={14} aria-hidden="true" /> Websites it may contact
        </FieldLabel>
        {(app.manifest.network?.length ?? 0) > 0 && (
          <FieldDescription>Asked for by the app: {app.manifest.network!.join(', ')}</FieldDescription>
        )}
        <ChipList
          label="websites"
          value={network}
          onChange={(v) => {
            setNetwork(v)
            save.queue({ network: v }, true)
          }}
          placeholder={
            (app.manifest.network?.length ?? 0) > 0
              ? 'Add another, like hooks.example.com'
              : 'None. Add one, like hooks.example.com'
          }
        />
      </Field>
    </section>
  )

  const scopeAndDanger = (
    <>
      <section className="card">
        <div className="cardHead">
          <div>
            <h2>
              <Mail size={17} aria-hidden="true" /> Mailbox scope
            </h2>
            <p className="hint">This app only sees and acts on mail for these addresses.</p>
          </div>
        </div>
        <AddressPicker
          session={session}
          value={addresses}
          onChange={(next) => {
            setAddresses(next)
            save.queue({ addresses: next }, true)
          }}
        />
      </section>
      <section className="card appDangerCard">
        <div className="cardHead">
          <div>
            <h2>Remove app</h2>
            <p className="hint">Deletes settings, knowledge, memory, stored data and activity. Labels on messages stay.</p>
          </div>
          <Button className="ghost danger small" onClick={onRequestRemove}>
            <Trash2 size={15} /> Remove app
          </Button>
        </div>
      </section>
    </>
  )

  if (!hasSettings) {
    return (
      <div className="appSettingsGrid">
        <div className="appDetailMain">{permissionsCard}</div>
        <div className="appDetailMain">{scopeAndDanger}</div>
      </div>
    )
  }

  return (
    <div className="appSettingsGrid">
      <div className="appDetailMain">
        <section className="card">
          <div className="cardHead">
            <div>
              <h2>
                <SlidersHorizontal size={17} aria-hidden="true" /> App settings
              </h2>
              <p className="hint">Changes save automatically.</p>
            </div>
            <SaveStatus status={save.status} error={save.error} />
          </div>
          <SettingsForm
            fields={app.manifest.settings ?? []}
            values={settings}
            session={session}
            onChange={(next) => {
              setSettings(next)
              const changed = (app.manifest.settings ?? []).find((f) => next[f.key] !== settings[f.key])
              save.queue(
                { settings: next },
                !!changed && ['boolean', 'select', 'hour', 'address', 'list'].includes(changed.type),
              )
            }}
          />
        </section>
        {scopeAndDanger}
      </div>
      <div className="appDetailMain">{permissionsCard}</div>
    </div>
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
  const [composer, setComposer] = useState<'website' | 'text'>('website')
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
    <div className="appOverviewStack">
      {!app.granted.includes('knowledge') && (
        <div className="appBanner" data-tone="warn">
          <AlertTriangle size={16} aria-hidden="true" />
          <div className="appBannerBody">
            <b>Knowledge permission is turned off</b>
            <span>The app can’t search these sources until you allow “Use what you teach it” in Settings.</span>
          </div>
          <Link to="/apps/$app" params={{ app: app.id }} search={{ tab: 'settings' }} className="button small ghost">
            Permissions
          </Link>
        </div>
      )}
      <div className="appKnowledgeGrid">
        <section className="card">
          <div className="cardHead">
            <div>
              <h2>
                <BookOpen size={17} aria-hidden="true" /> Sources
                <span className="appCountBadge">{app.sources.length}</span>
              </h2>
              <p className="hint">Indexed passages this app searches when handling messages.</p>
            </div>
            <Button className="small" disabled={!!busy} onClick={() => file.current?.click()}>
              <FileUp size={14} /> Upload file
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
                      {s.refreshHours
                        ? ` · rereads every ${s.refreshHours >= 24 ? s.refreshHours / 24 + ' days' : s.refreshHours + ' hours'}`
                        : ''}
                    </small>
                    {s.error && <small className="danger">{s.error}</small>}
                  </div>
                  <span
                    className="status"
                    data-state={s.status === 'ready' ? 'ready' : s.status === 'failed' ? 'action' : undefined}
                  >
                    {s.status === 'ready' ? 'Ready' : s.status === 'failed' ? 'Failed' : 'Reading…'}
                  </span>
                  <Button
                    className="ghost icon small"
                    aria-label={'Read ' + s.title + ' again'}
                    disabled={!!busy}
                    onClick={() =>
                      run('refresh', async () => apply(await api<AppDetail>('app/source/action', { source: s.id, action: 'refresh' })))
                    }
                  >
                    <RefreshCcw size={15} />
                  </Button>
                  <Button
                    className="ghost icon small"
                    aria-label={'Remove ' + s.title}
                    disabled={!!busy}
                    onClick={() =>
                      run('remove', async () => apply(await api<AppDetail>('app/source/action', { source: s.id, action: 'remove' })), 'Removed')
                    }
                  >
                    <Trash2 size={15} />
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <div className="appEmptyBox">
              <BookOpen size={20} aria-hidden="true" />
              <b>No knowledge sources yet</b>
              <p className="hint">Add a website, paste policies, upload a document, or add a conversation from its Apps menu.</p>
            </div>
          )}
        </section>

        <section className="card">
          <div className="cardHead">
            <div>
              <h2>Add knowledge</h2>
              <p className="hint">Teach this app facts it can cite accurately.</p>
            </div>
          </div>
          <SegmentedControl
            value={composer}
            onValueChange={(v) => v && setComposer(v as 'website' | 'text')}
            aria-label="Knowledge type"
            className="appFitSegment"
          >
            <SegmentedControlIndicator />
            <SegmentedControlItem value="website">Website</SegmentedControlItem>
            <SegmentedControlItem value="text">Text or notes</SegmentedControlItem>
          </SegmentedControl>
          {composer === 'website' ? (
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
                <FieldLabel>Website URL</FieldLabel>
                <Input value={url} onValueChange={setUrl} type="url" placeholder="https://your-business.com" required />
              </Field>
              <SegmentedControl
                value={kind}
                onValueChange={(v) => v && setKind(v as 'site' | 'page')}
                aria-label="How much to read"
                className="appFitSegment"
              >
                <SegmentedControlIndicator />
                <SegmentedControlItem value="site">Whole site (up to 25 pages)</SegmentedControlItem>
                <SegmentedControlItem value="page">Single page</SegmentedControlItem>
              </SegmentedControl>
              <div>
                <Button type="submit" className="primary" disabled={!!busy || !url.trim()}>
                  Add website
                </Button>
              </div>
            </form>
          ) : (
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
                <FieldLabel>Content</FieldLabel>
                <Textarea value={text} onValueChange={setText} rows={6} placeholder="Paste an FAQ, policy, or handbook notes." required />
              </Field>
              <div className="appActionRow">
                <Button type="submit" className="primary" disabled={!!busy || !text.trim()}>
                  Add text
                </Button>
                <Button className="ghost" disabled={!!busy} onClick={() => file.current?.click()}>
                  <FileUp size={15} /> Upload PDF / doc
                </Button>
              </div>
            </form>
          )}
        </section>
      </div>
    </div>
  )
}

function MemoryTab({ app, apply }: { app: AppDetail; apply: (a: AppDetail) => void }) {
  const { busy, run } = useRun()
  const [fact, setFact] = useState('')
  const ORIGIN = { owner: 'You', learned: 'From your edits', app: 'The app' }
  const hasStorage = app.requested.includes('storage')
  return (
    <div className={hasStorage ? 'appMemoryGrid' : 'appOverviewStack'}>
      <section className="card">
        <div className="cardHead">
          <div>
            <h2>
              <Brain size={17} aria-hidden="true" /> Lessons
              <span className="appCountBadge">{app.memory.length}</span>
            </h2>
            <p className="hint">
              Rules the app follows. When you edit a draft it wrote and send it, powerbox learns from the diff.
            </p>
          </div>
        </div>
        <form
          className="appControlBar"
          onSubmit={(e) => {
            e.preventDefault()
            void run('add', async () => {
              apply(await api<AppDetail>('app/memory', { id: app.id, fact }))
              setFact('')
            })
          }}
        >
          <Field className="appControlGrow">
            <FieldLabel>New lesson</FieldLabel>
            <Input value={fact} onValueChange={setFact} placeholder="Always offer a call for orders over $500" required />
          </Field>
          <Button type="submit" className="primary" disabled={!!busy || !fact.trim()}>
            Add lesson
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
                <Button
                  className="ghost icon small"
                  aria-label={'Forget: ' + m.fact}
                  disabled={!!busy}
                  onClick={() =>
                    run('delete', async () => apply(await api<AppDetail>('app/memory/delete', { id: app.id, memory: m.id })))
                  }
                >
                  <Trash2 size={15} />
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <div className="appEmptyBox">
            <Brain size={20} aria-hidden="true" />
            <b>No lessons yet</b>
            <p className="hint">Add an explicit rule above, or edit a draft this app creates so it learns your style.</p>
          </div>
        )}
      </section>
      {hasStorage && (
        <section className="card appAsideCard">
          <div className="cardHead">
            <div>
              <h2>
                <Database size={16} aria-hidden="true" /> Private storage
              </h2>
              <p className="hint">Isolated key-value storage only this app can read.</p>
            </div>
          </div>
          <div className="appStorageStat">
            <strong>{app.storedKeys.toLocaleString()}</strong>
            <span>stored item{app.storedKeys === 1 ? '' : 's'}</span>
          </div>
          <div>
            <Button
              className="ghost danger small"
              disabled={!!busy || !app.storedKeys}
              onClick={() =>
                run('clear', async () => apply(await api<AppDetail>('app/storage/clear', { id: app.id })), 'Stored data cleared')
              }
            >
              <Trash2 size={14} /> Clear stored data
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

function ActivityTab({ app, admin }: { app: AppDetail; admin: boolean }) {
  const [status, setStatus] = useState('')
  const [items, setItems] = useState<Activity[]>([])
  const [runs, setRuns] = useState<Run[]>([])
  const [work, setWork] = useState<PendingWork[]>([])
  const [more, setMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const { busy, run } = useRun()
  const load = async (before?: number) => {
    setLoading(true)
    try {
      const r = await api<{ items: Activity[]; more: boolean; runs: Run[]; work: PendingWork[] }>(
        'app/activity?' + new URLSearchParams({ id: app.id, status, ...(before ? { before: String(before) } : {}) }),
      )
      setItems((list) => (before ? [...list, ...r.items] : r.items))
      setMore(r.more)
      if (!before) {
        setRuns(r.runs)
        setWork(r.work)
      }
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
    <div className="appOverviewStack">
      <WaitingWork app={app} work={work} admin={admin} onRetried={() => setWork([])} />
      <div className="appActivityGrid">
        <section className="card">
          <div className="cardHead">
            <div>
              <h2>
                <History size={17} aria-hidden="true" /> Activity log
              </h2>
              <p className="hint">Every effect proposed, applied, refused, or undone.</p>
            </div>
            <Button className="ghost icon small" aria-label="Refresh activity" onClick={() => void load()}>
              <RefreshCcw size={15} />
            </Button>
          </div>
          <SegmentedControl value={status} onValueChange={(v) => setStatus(v ?? '')} aria-label="Filter activity" className="filters">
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
                    <span
                      className="status"
                      data-state={
                        a.status === 'blocked' || a.status === 'failed'
                          ? 'action'
                          : a.status === 'undone'
                            ? undefined
                            : 'ready'
                      }
                    >
                      {STATUS_TEXT[a.status]}
                    </span>
                    <small>{eventText(a.event)}</small>
                    <time dateTime={new Date(a.at).toISOString()} title={longDate(a.at)} className="appTimeRight">
                      {ago(a.at)}
                    </time>
                  </div>
                  <p>{a.detail}</p>
                  {(a.threadId || a.undoable) && (
                    <div className="activityFoot">
                      {a.threadId ? (
                        <Link
                          to="/mail/$folder/$thread"
                          params={{
                            folder: ['sent', 'archive', 'quarantine'].includes(a.folder ?? '') ? a.folder! : 'inbox',
                            thread: a.threadId,
                          }}
                          className="link"
                        >
                          {a.subject || '(No subject)'}
                        </Link>
                      ) : (
                        <span />
                      )}
                      {a.undoable && (
                        <Button
                          className="small ghost"
                          disabled={!!busy}
                          onClick={() =>
                            run(
                              'undo',
                              async () => {
                                await api('app/undo', { activity: a.id })
                                setItems((list) =>
                                  list.map((x) => (x.id === a.id ? { ...x, status: 'undone', undoable: false } : x)),
                                )
                              },
                              'Undone',
                            )
                          }
                        >
                          <Undo2 size={14} /> Undo
                        </Button>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <div className="appEmptyBox">
              <History size={20} aria-hidden="true" />
              <b>{loading ? 'Loading activity…' : 'No activity yet'}</b>
              {!loading && <p className="hint">Actions this app takes on matching mail will appear here with undo controls.</p>}
            </div>
          )}
          {more && (
            <div>
              <Button className="ghost small" disabled={loading} onClick={() => void load(items.at(-1)?.id)}>
                Show more
              </Button>
            </div>
          )}
        </section>

        <section className="card appAsideCard">
          <div className="cardHead">
            <div>
              <h2>
                <ActivityIcon size={16} aria-hidden="true" /> Recent runs
              </h2>
              <p className="hint">Sandbox execution timings and logs.</p>
            </div>
          </div>
          {runs.length ? (
            <ul className="runs">
              {runs.map((r) => (
                <li key={r.id} data-error={r.error ? '' : undefined}>
                  <div className="activityHead">
                    <span className="appRunDot" data-error={r.error ? '' : undefined} aria-hidden="true" />
                    <b>{eventText(r.event)}</b>
                    <span className="appMonoPill">
                      {r.duration_ms < 1000 ? `${r.duration_ms} ms` : `${(r.duration_ms / 1000).toFixed(1)} s`}
                    </span>
                    <small className="appTimeRight">{ago(r.at)}</small>
                  </div>
                  {!r.error && (
                    <small className="appRunMeta">
                      {r.effects ? `${r.effects} change${r.effects === 1 ? '' : 's'}` : 'No changes'}
                    </small>
                  )}
                  {r.error && <p className="danger">{r.error}</p>}
                  {r.logs.length > 0 && <pre className="logs">{r.logs.join('\n')}</pre>}
                </li>
              ))}
            </ul>
          ) : (
            <div className="appEmptyBox">
              <ActivityIcon size={20} aria-hidden="true" />
              <b>No runs yet</b>
              <p className="hint">Execution telemetry will appear once this app handles an event.</p>
            </div>
          )}
        </section>
      </div>
    </div>
  )
}

function CodeTab({ app, apply }: { app: AppDetail; apply: (a: AppDetail) => void }) {
  const { busy, run } = useRun()
  const [copied, setCopied] = useState(false)
  const lineCount = useMemo(() => Math.max(1, app.code.split('\n').length), [app.code])
  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(app.code)
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    } catch {
      toast('Could not copy to clipboard', { type: 'error' })
    }
  }
  return (
    <div className="appCodeGrid">
      <section className="appCodeFrame">
        <div className="appCodeHeader">
          <div className="appCodeTab">
            <Code2 size={14} aria-hidden="true" />
            <span>app.js</span>
            <span className="appSoftTag">{lineCount} lines</span>
            <span className="appSoftTag">ES Module</span>
          </div>
          <div className="appCodeActions">
            <Button className="ghost small" onClick={() => void copyCode()} aria-label="Copy code">
              {copied ? <Check size={14} /> : <Copy size={14} />}
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </Button>
            <Link to="/apps/build" search={{ app: app.id }} className="button primary small">
              <Sparkles size={14} /> Open in Studio
            </Link>
          </div>
        </div>
        <div className="appCodeViewer">
          <CodeEditor value={app.code} readOnly language="js" label={`${app.name} code`} />
        </div>
      </section>

      <aside className="appDetailAside">
        <section className="card appAsideCard">
          <h2>Manifest</h2>
          <p className="hint">
            {app.template
              ? 'Built-in app. Updates automatically with powerbox. Open it in Studio to fork your own version.'
              : `Custom app · version ${app.version} (manifest ${app.appVersion}).`}
          </p>
          <dl className="appFacts">
            <div>
              <dt>Identifier</dt>
              <dd className="appMonoText">{app.id}</dd>
            </div>
            <div>
              <dt>Manifest version</dt>
              <dd className="appMonoText">{app.appVersion}</dd>
            </div>
            <div>
              <dt>Handlers</dt>
              <dd className="appTagRow">
                {app.events.map((e) => (
                  <span key={e} className="appMonoPill">
                    {e}
                  </span>
                ))}
              </dd>
            </div>
            <div>
              <dt>Requested permissions</dt>
              <dd className="appTagRow">
                {app.requested.length ? (
                  app.requested.map((p) => (
                    <span
                      key={p}
                      className="appMonoPill"
                      data-off={!app.granted.includes(p) || undefined}
                    >
                      {p}
                    </span>
                  ))
                ) : (
                  <span className="hint">None</span>
                )}
              </dd>
            </div>
          </dl>
        </section>

        {app.versions.length > 0 && (
          <section className="card appAsideCard">
            <h2>
              Version history
              <span className="appCountBadge">{app.versions.length}</span>
            </h2>
            <ul className="sources">
              {app.versions.map((v) => (
                <li key={v.version}>
                  <div className="domainMain">
                    <b>
                      v{v.version}
                      {v.version === app.version && <span className="appSoftTag">Current</span>}
                    </b>
                    <small>
                      {longDate(v.created_at)}
                      {v.note ? ' · ' + v.note : ''}
                    </small>
                  </div>
                  {v.version !== app.version && (
                    <Button
                      className="small"
                      disabled={!!busy}
                      onClick={() =>
                        run(
                          'rollback',
                          async () => apply(await api<AppDetail>('app/rollback', { id: app.id, version: v.version })),
                          `Restored version ${v.version}`,
                        )
                      }
                    >
                      Restore
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
      </aside>
    </div>
  )
}

function RunState({ app, admin }: { app: AppDetail; admin: boolean }) {
  const failing = app.failures > 0 && app.lastError
  const text = failing
    ? `${app.name} is failing: ${app.lastError}`
    : app.mode === 'dry-run'
      ? 'Test only: it shows what it would do, and saves nothing.'
      : app.waiting > 0
        ? `${app.waiting} ${app.waiting === 1 ? 'message is' : 'messages are'} waiting to be tried again.`
        : ''
  if (!text) return null
  const tab = failing || app.waiting > 0 ? 'activity' : 'overview'
  return (
    <div className="appBanner" data-tone={failing ? 'danger' : 'warn'}>
      <AlertTriangle size={16} aria-hidden="true" />
      <div className="appBannerBody">
        <span>{text}</span>
      </div>
      {(admin || tab === 'activity') && (
        <Link to="/apps/$app" params={{ app: app.id }} search={{ tab }} className="button small ghost">
          {tab === 'activity' ? 'See activity' : 'Turn it on'}
        </Link>
      )}
    </div>
  )
}

function OwnPage({ app, admin }: { app: AppDetail; admin: boolean }) {
  const { sidebar } = usePlaces()
  const pinned = sidebar.some((a) => a.id === app.id)
  const { busy, run } = useRun()
  const navigate = Route.useNavigate()
  const health = appHealth(app)
  return (
    <div className="settingsPage appDetailPage">
      <header className="appTopBar">
        <div className="appTopBarInner">
          <div className="appTopLeft">
            <Link to="/apps" className="button ghost icon small" aria-label="All apps">
              <ArrowLeft size={18} />
            </Link>
            <AppIcon app={app} size="small" />
            <h1 className="appTopTitle">{app.name}</h1>
            <span className="appStatusBadge" data-tone={health.tone}>
              {health.label}
            </span>
          </div>
          <div className="appTopActions">
            <Button
              className="ghost small appPin"
              aria-pressed={pinned}
              disabled={!!busy}
              onClick={() =>
                run('pin', () => setPlace(app.id, 'sidebar', !pinned), pinned ? 'Removed from sidebar' : 'Pinned to sidebar')
              }
            >
              {pinned ? <PinOff size={15} /> : <Pin size={15} />}
              <span>{pinned ? 'Pinned' : 'Pin'}</span>
            </Button>
            <Link
              to="/apps/$app"
              params={{ app: app.id }}
              search={{ tab: 'overview' }}
              className="button small"
            >
              <SlidersHorizontal size={14} />
              <span>{admin ? 'Manage' : 'Details'}</span>
            </Link>
            <Menu
              onAction={(value) => {
                if (value === 'activity') void navigate({ to: '/apps/$app', params: { app: app.id }, search: { tab: 'activity' } })
                if (value === 'code') void navigate({ to: '/apps/$app', params: { app: app.id }, search: { tab: 'code' } })
                if (value === 'studio') void navigate({ to: '/apps/build', search: { app: app.id } })
              }}
            >
              <MenuTrigger className="button ghost icon small" aria-label="App actions">
                <Ellipsis size={16} />
              </MenuTrigger>
              <MenuContent className="menu" align="end" sideOffset={6}>
                <MenuItem value="activity">
                  <MenuItemIcon>
                    <History size={14} />
                  </MenuItemIcon>
                  Activity & runs
                </MenuItem>
                {admin && (
                  <MenuItem value="code">
                    <MenuItemIcon>
                      <Code2 size={14} />
                    </MenuItemIcon>
                    View code
                  </MenuItem>
                )}
                {admin && (
                  <MenuItem value="studio">
                    <MenuItemIcon>
                      <Sparkles size={14} />
                    </MenuItemIcon>
                    Open in Studio
                  </MenuItem>
                )}
              </MenuContent>
            </Menu>
          </div>
        </div>
      </header>
      <div className="appDetailBody">
        <RunState app={app} admin={admin} />
        <AppHomeCards app={app} />
      </div>
    </div>
  )
}

function CollapsibleDescription({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement>(null)
  const [open, setOpen] = useState(false)
  const [clamped, setClamped] = useState(false)

  useEffect(() => {
    setOpen(false)
  }, [text])

  useEffect(() => {
    const el = ref.current
    if (!el || open) return
    const check = () => setClamped(el.scrollHeight > el.clientHeight + 1)
    check()
    const observer = new ResizeObserver(check)
    observer.observe(el)
    return () => observer.disconnect()
  }, [text, open])

  return (
    <div className="appHeroDescWrap" data-open={open || undefined}>
      <p ref={ref} className="appHeroDesc" data-clamped={!open || undefined}>
        {text}
      </p>
      {(clamped || open) && (
        <Button
          className="appDescToggle"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? 'Show less' : 'Show more'}
        </Button>
      )}
    </div>
  )
}

function AppPage() {
  const loaded = Route.useLoaderData()
  const { session } = Route.useRouteContext()
  const { tab } = Route.useSearch()
  const navigate = Route.useNavigate()
  const router = useRouter()
  const [app, setApp] = useState(loaded)
  const [removeOpen, setRemoveOpen] = useState(false)
  const { sidebar } = usePlaces()
  const { run } = useRun()
  useEffect(() => setApp(loaded), [loaded])

  useEffect(() => {
    const frame = requestAnimationFrame(() =>
      document
        .querySelector('.appTabBar [data-slot="tabs-tab"][data-selected]')
        ?.scrollIntoView({ block: 'nearest', inline: 'nearest' }),
    )
    return () => cancelAnimationFrame(frame)
  }, [tab])

  const apply = (next: AppDetail) => {
    setApp(next)
    void router.invalidate()
  }

  const page = app.events.includes('home') && app.mode !== 'off'
  if (page && !tab) return <OwnPage app={app} admin={session.admin} />

  const shown = !tab || (!session.admin && tab !== 'activity') ? 'overview' : tab
  const [activeTab, setActiveTab] = useState<Tab>(shown)
  useEffect(() => setActiveTab(shown), [shown])
  const health = appHealth(app)
  const pinned = sidebar.some((a) => a.id === app.id)
  const runsOnText = RUNS_ON.filter((e) => app.events.includes(e))
    .map((e) => EVENT_TEXT[e])
    .join(', ')
  const offCount = app.requested.length - app.granted.length
  const issueCount = app.waiting + app.failed

  const handleRemove = async () => {
    try {
      await api('app/remove', { id: app.id })
      toast(`${app.name} removed`)
      await navigate({ to: '/apps' })
    } catch (e) {
      toast((e as Error).message, { type: 'error' })
    }
  }

  return (
    <div className="settingsPage appDetailPage">
      <header className="appTopBar">
        <div className="appTopBarInner">
          <div className="appTopLeft">
            {page ? (
              <Link to="/apps/$app" params={{ app: app.id }} className="button ghost icon small" aria-label={'Back to ' + app.name}>
                <ArrowLeft size={18} />
              </Link>
            ) : (
              <Link to="/apps" className="button ghost icon small" aria-label="All apps">
                <ArrowLeft size={18} />
              </Link>
            )}
            <nav className="appBreadcrumbs" aria-label="Breadcrumb">
              <Link to="/apps" className="appCrumbLink">
                Apps
              </Link>
              <span className="appCrumbSep" aria-hidden="true">
                /
              </span>
              <span className="appCrumbCurrent">{app.name}</span>
            </nav>
          </div>
          <div className="appTopActions">
            {page && (
              <Link
                to="/apps/$app"
                params={{ app: app.id }}
                className="button ghost small"
                aria-label="Open app"
                title="Open app"
              >
                <ArrowUpRight size={14} aria-hidden="true" />
                <span className="appActionLabel">Open app</span>
              </Link>
            )}
            {session.admin && (
              <Link
                to="/apps/build"
                search={{ app: app.id }}
                className="button primary small"
                aria-label="Open in Studio"
                title="Open in Studio"
              >
                <Sparkles size={14} aria-hidden="true" />
                <span className="appActionLabel">Open in Studio</span>
              </Link>
            )}
            {(session.admin || app.events.includes('home')) && (
              <Menu
                onAction={(value) => {
                  if (value === 'pin')
                    void run(
                      'pin',
                      () => setPlace(app.id, 'sidebar', !pinned),
                      pinned ? 'Removed from sidebar' : 'Pinned to sidebar',
                    )
                  if (value === 'open') void navigate({ to: '/apps/$app', params: { app: app.id } })
                  if (value === 'studio') void navigate({ to: '/apps/build', search: { app: app.id } })
                  if (value === 'remove') setRemoveOpen(true)
                }}
              >
                <MenuTrigger className="button ghost icon small" aria-label="More app actions">
                  <Ellipsis size={16} />
                </MenuTrigger>
                <MenuContent className="menu" align="end" sideOffset={6}>
                  {page && (
                    <MenuItem value="open">
                      <MenuItemIcon>
                        <ArrowUpRight size={14} />
                      </MenuItemIcon>
                      Open app page
                    </MenuItem>
                  )}
                  {app.events.includes('home') && (
                    <MenuItem value="pin">
                      <MenuItemIcon>{pinned ? <PinOff size={14} /> : <Pin size={14} />}</MenuItemIcon>
                      {pinned ? 'Remove from sidebar' : 'Pin to sidebar'}
                    </MenuItem>
                  )}
                  {session.admin && (
                    <MenuItem value="studio">
                      <MenuItemIcon>
                        <Sparkles size={14} />
                      </MenuItemIcon>
                      Open in Studio
                    </MenuItem>
                  )}
                  {session.admin && <MenuSeparator />}
                  {session.admin && (
                    <MenuItem value="remove" destructive>
                      <MenuItemIcon>
                        <Trash2 size={14} />
                      </MenuItemIcon>
                      Remove app
                    </MenuItem>
                  )}
                </MenuContent>
              </Menu>
            )}
          </div>
        </div>
      </header>

      <Tabs
        value={activeTab}
        onValueChange={(value) => {
          if (!value) return
          setActiveTab(value as Tab)
          void navigate({ search: { tab: value as Tab }, replace: true })
        }}
        className="appDetailTabs"
      >
        <section className="appHeroBand">
          <div className="appHeroInner">
            <div className="appHeroMain">
              <AppIcon app={app} size="large" />
              <div className="appHeroText">
                <div className="appHeroTitleRow">
                  <h1>{app.name}</h1>
                  <span className="appStatusBadge" data-tone={health.tone}>
                    {health.label}
                  </span>
                  <span className="appSoftTag">
                    {app.template ? `Built-in · v${app.appVersion}` : `Custom · v${app.version}`}
                  </span>
                </div>
                {app.description && <CollapsibleDescription text={app.description} />}
                <div className="appHeroMeta">
                  <span className="appMetaChip">
                    <Mail size={13} aria-hidden="true" />
                    {scopeText(app.addresses)}
                  </span>
                  {runsOnText && (
                    <span className="appMetaChip">
                      <Zap size={13} aria-hidden="true" />
                      {runsOnText}
                    </span>
                  )}
                  <span className="appMetaChip" data-warn={offCount > 0 || undefined}>
                    <ShieldCheck size={13} aria-hidden="true" />
                    {app.granted.length}/{app.requested.length} permissions
                  </span>
                </div>
              </div>
            </div>
            <TabsList aria-label={app.name} className="appTabBar">
              <TabsTab value="overview">
                <TabsTabIcon>
                  <LayoutGrid size={15} />
                </TabsTabIcon>
                Overview
              </TabsTab>
              {session.admin && (
                <TabsTab value="settings">
                  <TabsTabIcon>
                    <SlidersHorizontal size={15} />
                  </TabsTabIcon>
                  Settings
                  {offCount > 0 && (
                    <span className="appTabCount" data-tone="warn">
                      {offCount}
                    </span>
                  )}
                </TabsTab>
              )}
              {session.admin && app.requested.includes('knowledge') && (
                <TabsTab value="knowledge">
                  <TabsTabIcon>
                    <BookOpen size={15} />
                  </TabsTabIcon>
                  Knowledge
                  {app.sources.length > 0 && <span className="appTabCount">{app.sources.length}</span>}
                </TabsTab>
              )}
              {session.admin && (
                <TabsTab value="memory">
                  <TabsTabIcon>
                    <Brain size={15} />
                  </TabsTabIcon>
                  Memory
                  {app.memory.length > 0 && <span className="appTabCount">{app.memory.length}</span>}
                </TabsTab>
              )}
              <TabsTab value="activity">
                <TabsTabIcon>
                  <ActivityIcon size={15} />
                </TabsTabIcon>
                Activity
                {issueCount > 0 && (
                  <span className="appTabCount" data-tone="warn">
                    {issueCount}
                  </span>
                )}
              </TabsTab>
              {session.admin && (
                <TabsTab value="code">
                  <TabsTabIcon>
                    <Code2 size={15} />
                  </TabsTabIcon>
                  Code
                  {!app.template && <span className="appTabCount">v{app.version}</span>}
                </TabsTab>
              )}
            </TabsList>
          </div>
        </section>

        <div className="appDetailBody">
          {!session.admin && (
            <p className="hint">You can use this app, see what it did and undo it. Only admins of this workspace can change the app.</p>
          )}
          <TabsPanel value="overview">
            <Overview app={app} apply={apply} admin={session.admin} team={!!session.team} showHome={!page} />
          </TabsPanel>
          {session.admin && (
            <>
              <TabsPanel value="settings">
                <SettingsTab app={app} apply={apply} session={session} onRequestRemove={() => setRemoveOpen(true)} />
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
            <ActivityTab app={app} admin={session.admin} />
          </TabsPanel>
          {session.admin && (
            <TabsPanel value="code">
              <CodeTab app={app} apply={apply} />
            </TabsPanel>
          )}
        </div>
      </Tabs>

      {session.admin && (
        <RemoveDialog app={app} open={removeOpen} onOpenChange={setRemoveOpen} onConfirm={() => void handleRemove()} />
      )}
    </div>
  )
}
