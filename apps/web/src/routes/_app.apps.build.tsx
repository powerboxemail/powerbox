import { createFileRoute, Link, redirect } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import { Field, FieldLabel } from '@ui-sdk/react/field'
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from '@ui-sdk/react/segmented-control'
import { Tabs, TabsList, TabsPanel, TabsTab } from '@ui-sdk/react/tabs'
import { Textarea } from '@ui-sdk/react/textarea'
import { ArrowLeft, CheckCircle2, FlaskConical, Play, Sparkles } from 'lucide-react'
import { LogoMark } from '../ui/brand'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api } from '../mail-api'
import {
  EVENT_TEXT,
  modesFor,
  permissionText,
  startMode,
  type AppDetail,
  type BuildSession,
  type Manifest,
  type Mode,
  type Permission,
  type ReplayItem,
} from '../apps-model'
import { AddressPicker, defaultsOf, ModePicker, PermissionPicker, ReplayResults, SettingsForm } from '../ui/apps'
import { toast } from '../ui/toast'
import { ChatMessage, Composer, freshTurn, LiveChatTurn, Suggestions, type LiveTurn } from '../ui/builder-chat'
import { streamBuild, type BuildEvent } from '../ui/builder-stream'

type Search = { id?: string; app?: string }

export const Route = createFileRoute('/_app/apps/build')({
  // Only admins change the workspace's setup; the server refuses others too.
  beforeLoad: ({ context }) => {
    if (!context.session.admin) throw redirect({ to: '/apps' })
  },
  validateSearch: (search: Record<string, unknown>): Search => ({
    id: typeof search.id === 'string' ? search.id : undefined,
    app: typeof search.app === 'string' ? search.app : undefined,
  }),
  loaderDeps: ({ search }) => search,
  loader: async ({ deps }) => {
    const build = deps.id ? await api<BuildSession>('builder?' + new URLSearchParams({ id: deps.id })) : null
    const appId = build?.appId ?? deps.app ?? null
    const app = appId ? await api<AppDetail>('app?' + new URLSearchParams({ id: appId })).catch(() => null) : null
    return { build, app }
  },
  staleTime: 0,
  component: BuilderPage,
})

const IDEAS = [
  'Auto-draft replies to customers at my business address, using my website and FAQ.',
  'When an invoice arrives, label it and forward it to my accountant.',
  'Warn me before I send an email that mentions an attachment but has none.',
  'Tag mail from my clients, star it, and send me a Telegram message.',
  'Every Friday, post a summary of the conversations still waiting for my reply.',
]

function ManifestSummary({ manifest }: { manifest: Manifest }) {
  return (
    <div className="manifestSummary">
      <h3>{manifest.name}</h3>
      {manifest.description && <p>{manifest.description}</p>}
      <dl className="appCardFields">
        <div>
          <dt>Runs on</dt>
          <dd>
            {manifest.events.map((e) => EVENT_TEXT[e]).join(', ') || 'When you open it'}
            {manifest.gate ? ' (before mail reaches the inbox)' : ''}
            {manifest.schedule ? ` · every ${manifest.schedule.every} minutes` : ''}
          </dd>
        </div>
        <div>
          <dt>Asks to</dt>
          <dd>{manifest.permissions.map((p) => permissionText(p).label).join(', ') || 'Nothing'}</dd>
        </div>
        {!!manifest.network?.length && (
          <div>
            <dt>Contacts</dt>
            <dd>{manifest.network.join(', ')}</dd>
          </div>
        )}
        {!!manifest.commands?.length && (
          <div>
            <dt>Commands</dt>
            <dd>{manifest.commands.map((c) => c.label).join(', ')}</dd>
          </div>
        )}
        {!!manifest.settings?.length && (
          <div>
            <dt>Settings</dt>
            <dd>{manifest.settings.map((s) => s.label).join(', ')}</dd>
          </div>
        )}
      </dl>
    </div>
  )
}

function BuilderPage() {
  const { build, app } = Route.useLoaderData()
  const search = Route.useSearch()
  const { session } = Route.useRouteContext()
  const navigate = Route.useNavigate()
  const [state, setState] = useState<BuildSession>(
    build ?? { id: '', appId: app?.id ?? null, messages: [], code: app?.code ?? null, manifest: app?.manifest ?? null, problem: null },
  )
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState('')
  const [tab, setTab] = useState('summary')
  const [code, setCode] = useState(state.code ?? '')
  const [settings, setSettings] = useState<Record<string, unknown>>(app?.settings ?? defaultsOf(state.manifest?.settings ?? []))
  const [granted, setGranted] = useState<Permission[]>(app?.granted ?? state.manifest?.permissions ?? [])
  const [addresses, setAddresses] = useState<string[]>(app?.addresses ?? ['*'])
  const [mode, setMode] = useState<Mode>('dry-run')
  const [replay, setReplay] = useState<ReplayItem[] | null>(null)
  const [limit, setLimit] = useState('15')
  const [live, setLive] = useState<LiveTurn | null>(null)
  const log = useRef<HTMLOListElement>(null)
  const codeBox = useRef<HTMLTextAreaElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const turn = useRef<{ live: LiveTurn; frame: number; abort: AbortController; retry: { message?: string } } | null>(null)
  const streaming = !!live && !live.stopped && !live.error
  // Follow the conversation as it grows, unless someone scrolled up to read.
  const pinned = useRef(true)

  useLayoutEffect(() => {
    const el = log.current
    if (el && pinned.current) el.scrollTop = el.scrollHeight
  }, [state.messages.length, live])
  // The prompt box and suggestions resize the log after it scrolled.
  useEffect(() => {
    const el = log.current
    if (!el) return
    const observer = new ResizeObserver(() => {
      if (pinned.current) el.scrollTop = el.scrollHeight
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  // The code box follows the code as it's written.
  useLayoutEffect(() => {
    const el = codeBox.current
    if (el && live?.code != null) el.scrollTop = el.scrollHeight
  }, [live?.code])
  useEffect(() => {
    input.current?.focus()
    return () => turn.current?.abort.abort()
  }, [])

  const adopt = (next: BuildSession) => {
    setState(next)
    setCode(next.code ?? '')
    if (next.manifest) {
      const manifest = next.manifest
      setGranted((g) => (app ? [...new Set([...g.filter((p) => manifest.permissions.includes(p)), ...manifest.permissions.filter((p) => !app.requested.includes(p))])] : manifest.permissions))
      setSettings((s) => ({ ...defaultsOf(manifest.settings ?? []), ...s }))
    }
    if (next.id && next.id !== search.id) void navigate({ search: { id: next.id }, replace: true })
  }

  /** Paints streamed text once a frame, however fast it arrives. */
  const paint = () => {
    const t = turn.current
    if (!t || t.frame) return
    t.frame = requestAnimationFrame(() => {
      t.frame = 0
      if (turn.current === t) setLive({ ...t.live })
    })
  }

  const onEvent = (event: BuildEvent) => {
    const t = turn.current
    if (!t) return
    const l = t.live
    switch (event.type) {
      case 'start':
        // Saved on the server now: Try again answers it without sending it twice.
        t.retry = {}
        if (event.id !== state.id) {
          setState((s) => ({ ...s, id: event.id }))
          if (event.id !== search.id) void navigate({ search: { id: event.id }, replace: true })
        }
        break
      case 'phase':
        if (event.phase !== 'thinking' && l.thoughtMs === null) l.thoughtMs = Date.now() - l.started
        if (event.phase === 'coding') {
          l.code = ''
          setTab('code')
        }
        l.phase = event.phase
        break
      case 'thinking':
        if (l.fix === null) l.thinking += event.text
        break
      case 'message':
        if (l.fix === null) l.message += event.text
        else l.fixMessage += event.text
        break
      case 'code':
        l.code = (l.code ?? '') + event.text
        break
      case 'fix':
        l.fix = event.problem
        l.code = null
        break
      case 'done': {
        cancelAnimationFrame(t.frame)
        turn.current = null
        setLive(null)
        adopt(event.session)
        if (event.session.changed) setTab(event.session.problem ? 'code' : 'summary')
        requestAnimationFrame(() => input.current?.focus({ preventScroll: true }))
        return
      }
    }
    paint()
  }

  const run = async (body: { message?: string }) => {
    turn.current?.abort.abort()
    const t = { live: freshTurn(), frame: 0, abort: new AbortController(), retry: body }
    turn.current = t
    pinned.current = true
    setLive(t.live)
    try {
      await streamBuild(
        {
          id: state.id || undefined,
          appId: state.appId ?? undefined,
          message: body.message,
          code: code !== (state.code ?? '') ? code : undefined,
        },
        onEvent,
        t.abort.signal,
      )
    } catch (e) {
      if (turn.current !== t) return
      cancelAnimationFrame(t.frame)
      t.frame = 0
      if (t.abort.signal.aborted) t.live.stopped = true
      else t.live.error = (e as Error).message
      setLive({ ...t.live })
    }
  }

  const send = (text: string) => {
    const message = text.trim()
    if (!message || streaming) return
    setDraft('')
    setState((s) => ({ ...s, messages: [...s.messages, { role: 'user', content: message }] }))
    void run({ message })
  }
  const stop = () => turn.current?.abort.abort()
  const retry = () => {
    if (turn.current) void run(turn.current.retry)
  }

  const check = async () => {
    setBusy('check')
    try {
      const r = await api<{ manifest: Manifest | null; problem: string | null }>('builder/inspect', { code, id: state.id || undefined })
      adopt({ ...state, code, manifest: r.manifest, problem: r.problem })
      if (!r.problem) toast('The code loads', { type: 'success' })
    } catch (e) {
      toast((e as Error).message, { type: 'error' })
    } finally {
      setBusy('')
    }
  }

  const test = async () => {
    setBusy('test')
    try {
      const r = await api<{ items: ReplayItem[] }>('app/replay', {
        code,
        id: state.appId ?? undefined,
        settings: app ? undefined : settings,
        addresses,
        limit: Number(limit),
      })
      setReplay(r.items)
    } catch (e) {
      toast((e as Error).message, { type: 'error' })
    } finally {
      setBusy('')
    }
  }

  const install = async () => {
    setBusy('install')
    try {
      const result = app
        ? await api<AppDetail>('app/code', { id: app.id, code, granted, confirm: true, buildId: state.id || undefined, note: 'From the builder' })
        : await api<AppDetail>('app/install', { code, granted, addresses, settings, mode, buildId: state.id || undefined })
      toast(app ? `${result.name} updated` : `${result.name} installed`, { type: 'success' })
      await navigate({ to: '/apps/$app', params: { app: result.id } })
    } catch (e) {
      toast((e as Error).message, { type: 'error' })
    } finally {
      setBusy('')
    }
  }

  const manifest = state.manifest
  // A new app starts where it makes sense for what it does.
  useEffect(() => {
    if (manifest && !modesFor(manifest).includes(mode)) setMode(startMode(manifest))
  }, [manifest])
  const latestChange = state.messages.findLastIndex((m) => m.changed)
  const ready = !streaming && !!manifest && !state.problem && code === (state.code ?? '')
  const newPermissions = app && manifest ? manifest.permissions.filter((p) => !app.requested.includes(p)) : []
  const newHosts =
    app && manifest
      ? (manifest.network ?? []).filter((h) => !(app.manifest.network ?? []).includes(h) && !app.network.includes(h))
      : []
  const nowGate = !!app && !!manifest?.gate && !app.manifest.gate

  return (
    <div className="settingsPage builderPage">
      <header className="paneHeader">
        <div className="paneTitle">
          <Link to={app ? '/apps/$app' : '/apps'} params={app ? { app: app.id } : undefined} className="button ghost icon" aria-label="Back">
            <ArrowLeft size={20} />
          </Link>
          <div className="domainTitle">
            <h1>{app ? `Change ${app.name}` : 'Build an app'}</h1>
            <small>Describe what you want. powerbox writes the app, checks it runs and tests it on your mail.</small>
          </div>
        </div>
      </header>
      <div className="builder">
        <section className="builderChat" aria-label="Conversation with the builder">
          <ol
            ref={log}
            className="chatLog"
            aria-live="polite"
            onScroll={(e) => {
              const el = e.currentTarget
              pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
            }}
          >
            {state.messages.length === 0 && (
              <li className="chatIntro">
                <LogoMark size={24} />
                <div>
                  <p>{app ? `What should change in ${app.name}?` : 'What should your app do? Here are some ideas:'}</p>
                  {!app && (
                    <div className="ideas">
                      {IDEAS.map((idea) => (
                        <Button key={idea} className="idea" onClick={() => send(idea)} disabled={streaming}>
                          {idea}
                        </Button>
                      ))}
                    </div>
                  )}
                </div>
              </li>
            )}
            {state.messages.map((m, i) => (
              <ChatMessage
                key={i}
                message={m}
                code={i === latestChange ? code : null}
                problem={i === latestChange && !live ? state.problem : null}
                onShowCode={() => setTab('code')}
                onFix={() => send(`The code doesn’t load: ${state.problem} Fix it.`)}
              />
            ))}
            {live && <LiveChatTurn turn={live} onShowCode={() => setTab('code')} onRetry={retry} />}
          </ol>
          <div className="chatFoot">
            {!live && (
              <Suggestions
                items={state.messages.at(-1)?.role === 'assistant' ? (state.messages.at(-1)?.next ?? []) : []}
                onPick={send}
              />
            )}
            <Composer
              input={input}
              value={draft}
              onChange={setDraft}
              onSend={() => send(draft)}
              onStop={stop}
              streaming={streaming}
              placeholder={state.messages.length ? 'Ask for a change…' : 'Describe your app…'}
            />
          </div>
        </section>

        <section className="builderPreview" aria-label="The app">
          <Tabs value={tab} onValueChange={(v) => v && setTab(String(v))} className="appTabs">
            <TabsList aria-label="App">
              <TabsTab value="summary">Summary</TabsTab>
              <TabsTab value="code">Code</TabsTab>
              <TabsTab value="test">Test</TabsTab>
            </TabsList>
            <TabsPanel value="summary">
              <div className="card">
                {manifest ? (
                  <ManifestSummary manifest={manifest} />
                ) : (
                  <p className="hint">The app appears here once the builder writes it.</p>
                )}
                {state.problem && <p className="error">{state.problem}</p>}
              </div>
            </TabsPanel>
            <TabsPanel value="code">
              <div className="card">
                <Field>
                  <FieldLabel>app.js</FieldLabel>
                  <Textarea
                    ref={codeBox}
                    value={live?.code ?? code}
                    onValueChange={setCode}
                    readOnly={live?.code != null}
                    rows={22}
                    spellCheck={false}
                    className="codeEditor"
                    placeholder="export const manifest = { … }"
                  />
                </Field>
                {state.problem && <p className="error">{state.problem}</p>}
                <div className="inlineForm">
                  <Button disabled={!!busy || streaming || !code.trim()} onClick={check}>
                    <CheckCircle2 size={16} /> {busy === 'check' ? 'Checking…' : 'Check code'}
                  </Button>
                  {code !== (state.code ?? '') && <span className="hint">Edited. Check it before installing.</span>}
                </div>
              </div>
            </TabsPanel>
            <TabsPanel value="test">
              <div className="card">
                <h2>
                  <FlaskConical size={18} /> Test on recent mail
                </h2>
                {manifest?.events.includes('mail.received') ? (
                  <>
                    {!app && (manifest.settings?.length ?? 0) > 0 && (
                      <SettingsForm fields={manifest.settings ?? []} values={settings} onChange={setSettings} session={session} />
                    )}
                    <div className="inlineForm">
                      <SegmentedControl value={limit} onValueChange={(v) => v && setLimit(v)} aria-label="Messages to test">
                        <SegmentedControlIndicator />
                        {['5', '15', '30'].map((n) => (
                          <SegmentedControlItem key={n} value={n}>
                            {n} messages
                          </SegmentedControlItem>
                        ))}
                      </SegmentedControl>
                      <Button className="primary" disabled={!!busy || !ready} onClick={test}>
                        <Play size={15} /> {busy === 'test' ? 'Testing…' : 'Run test'}
                      </Button>
                    </div>
                    {replay && <ReplayResults items={replay} />}
                  </>
                ) : (
                  <p className="hint">Testing on recent mail works for apps that handle new mail. Install other apps in Dry run mode and watch their Activity.</p>
                )}
              </div>
            </TabsPanel>
          </Tabs>

          {manifest && (
            <div className="card installPanel">
              <h2>
                <Sparkles size={18} /> {app ? 'Update the app' : 'Install'}
              </h2>
              {newHosts.length > 0 && (
                <p className="notice warn">This version would also contact {newHosts.join(', ')}.</p>
              )}
              {nowGate && <p className="notice warn">This version checks new mail before it reaches your inbox.</p>}
              {(!app || newPermissions.length > 0) && (
                <>
                  {newPermissions.length > 0 && <p className="notice warn">This version asks for new permissions. Review them before updating.</p>}
                  <PermissionPicker requested={manifest.permissions} granted={granted} onChange={setGranted} />
                </>
              )}
              {!app && (
                <>
                  <AddressPicker session={session} value={addresses} onChange={setAddresses} />
                  <ModePicker label="Start in" value={mode} onChange={setMode} app={manifest} />
                </>
              )}
              <div>
                <Button
                  className="primary"
                  disabled={!!busy || !ready}
                  onClick={install}
                  data-agent-confirm={app ? `Updates ${app.name} to this code` : `Installs ${manifest.name} and lets it act on your mail`}
                >
                  {busy === 'install' ? 'Saving…' : app ? `Update ${app.name}` : `Install ${manifest.name}`}
                </Button>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
