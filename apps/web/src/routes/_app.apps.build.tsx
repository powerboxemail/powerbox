import { createFileRoute, Link, redirect } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import {
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemIcon,
  MenuItemIndicator,
  MenuSeparator,
  MenuTrigger,
} from '@ui-sdk/react/menu'
import {
  createResizableController,
  Resizable,
  ResizableHandle,
  ResizablePanel,
} from '@ui-sdk/react/resizable'
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from '@ui-sdk/react/segmented-control'
import { Tabs, TabsList, TabsPanel, TabsTab, TabsTabIcon } from '@ui-sdk/react/tabs'
import { Toolbar, ToolbarButton, ToolbarSeparator } from '@ui-sdk/react/toolbar'
import {
  AlertCircle,
  ArrowLeft,
  Braces,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  FileCode2,
  FlaskConical,
  LayoutPanelLeft,
  LoaderCircle,
  Play,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  Wrench,
} from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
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
import { LogoMark } from '../ui/brand'
import { ChatMessage, Composer, freshTurn, LiveChatTurn, Suggestions, type LiveTurn } from '../ui/builder-chat'
import { streamBuild, type BuildEvent } from '../ui/builder-stream'
import { CodeEditor, type CursorState } from '../ui/code-editor'
import { toast } from '../ui/toast'

type Search = { id?: string; app?: string }
type OutputEntry = { id: string; at: string; level: 'info' | 'ok' | 'warn' | 'error'; text: string }

export const Route = createFileRoute('/_app/apps/build')({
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

const COMPACT_QUERY = '(max-width: 1024px)'

function useCompactIde() {
  return useSyncExternalStore(
    (onChange) => {
      const q = matchMedia(COMPACT_QUERY)
      q.addEventListener('change', onChange)
      return () => q.removeEventListener('change', onChange)
    },
    () => matchMedia(COMPACT_QUERY).matches,
    () => false,
  )
}

const stamp = () => new Date().toLocaleTimeString([], { hour12: false })

function ManifestInspector({ manifest }: { manifest: Manifest }) {
  return (
    <div className="ideManifest">
      <div className="ideManifestHead">
        <h3>{manifest.name}</h3>
        <span className="ideMonoTag">v{manifest.version}</span>
      </div>
      {manifest.description && <p className="ideManifestDesc">{manifest.description}</p>}
      <dl className="ideProps">
        <div>
          <dt>Module ID</dt>
          <dd className="ideMono">{manifest.id}</dd>
        </div>
        <div>
          <dt>Events</dt>
          <dd className="ideTagList">
            {manifest.events.length ? (
              manifest.events.map((e) => (
                <span key={e} className="ideTag">
                  {EVENT_TEXT[e]}
                </span>
              ))
            ) : (
              <span className="hint">Manual</span>
            )}
          </dd>
        </div>
        <div>
          <dt>Capabilities</dt>
          <dd className="ideTagList">
            {manifest.gate && <span className="ideTag" data-tone="warn">Pre-inbox gate</span>}
            {manifest.chips && <span className="ideTag">Inbox chips</span>}
            {manifest.past && <span className="ideTag">Past mail</span>}
            {manifest.schedule && <span className="ideTag">Every {manifest.schedule.every}m</span>}
            {!manifest.gate && !manifest.chips && !manifest.past && !manifest.schedule && (
              <span className="hint">Standard sandbox</span>
            )}
          </dd>
        </div>
        <div>
          <dt>Permissions</dt>
          <dd className="ideTagList">
            {manifest.permissions.length ? (
              manifest.permissions.map((p) => (
                <span key={p} className="ideMonoTag">
                  {p}
                </span>
              ))
            ) : (
              <span className="hint">None</span>
            )}
          </dd>
        </div>
        <div>
          <dt>Network</dt>
          <dd className="ideTagList">
            {manifest.network?.length ? (
              manifest.network.map((h) => (
                <span key={h} className="ideMonoTag" data-tone="warn">
                  {h}
                </span>
              ))
            ) : (
              <span className="hint">Blocked (offline)</span>
            )}
          </dd>
        </div>
        {!!manifest.commands?.length && (
          <div>
            <dt>Commands</dt>
            <dd className="ideTagList">
              {manifest.commands.map((c) => (
                <span key={c.id} className="ideTag">
                  {c.label}
                </span>
              ))}
            </dd>
          </div>
        )}
        {!!manifest.widgets?.length && (
          <div>
            <dt>Widgets</dt>
            <dd className="ideTagList">
              {manifest.widgets.map((w) => (
                <span key={w.id} className="ideTag">
                  {w.title}
                </span>
              ))}
            </dd>
          </div>
        )}
        {!!manifest.settings?.length && (
          <div>
            <dt>Settings</dt>
            <dd className="ideTagList">
              {manifest.settings.map((s) => (
                <span key={s.key} className="ideMonoTag">
                  {s.key}
                </span>
              ))}
            </dd>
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
  const compact = useCompactIde()

  const [state, setState] = useState<BuildSession>(
    build ?? {
      id: '',
      appId: app?.id ?? null,
      messages: [],
      code: app?.code ?? null,
      manifest: app?.manifest ?? null,
      problem: null,
    },
  )
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState('')
  const [fileTab, setFileTab] = useState<'app.js' | 'manifest.json'>('app.js')
  const [consoleTab, setConsoleTab] = useState<'test' | 'problems' | 'output'>('test')
  const [inspectorTab, setInspectorTab] = useState<'deploy' | 'manifest'>('deploy')
  const [mobileTab, setMobileTab] = useState<'agent' | 'code' | 'console' | 'deploy'>('code')
  const [code, setCode] = useState(state.code ?? '')
  const [settings, setSettings] = useState<Record<string, unknown>>(
    app?.settings ?? defaultsOf(state.manifest?.settings ?? []),
  )
  const [granted, setGranted] = useState<Permission[]>(
    app?.granted ?? (build?.submittedByMcp ? [] : (state.manifest?.permissions ?? [])),
  )
  const [addresses, setAddresses] = useState<string[]>(app?.addresses ?? ['*'])
  const [mode, setMode] = useState<Mode>('dry-run')
  const [replay, setReplay] = useState<ReplayItem[] | null>(null)
  const [limit, setLimit] = useState('15')
  const [live, setLive] = useState<LiveTurn | null>(null)
  const [copied, setCopied] = useState(false)
  const [cursor, setCursor] = useState<CursorState>({
    line: 1,
    col: 1,
    lines: Math.max(1, (state.code ?? '').split('\n').length),
    chars: (state.code ?? '').length,
    selection: 0,
  })
  const [output, setOutput] = useState<OutputEntry[]>(() => {
    const entries: OutputEntry[] = [
      {
        id: 'init',
        at: stamp(),
        level: 'info',
        text: 'Dynamic Worker sandbox ready · network isolated during inspect & replay.',
      },
    ]
    if (build?.submittedByMcp) {
      entries.push({
        id: 'mcp',
        at: stamp(),
        level: 'warn',
        text: 'Loaded MCP draft proposal — all permissions unchecked pending manual review.',
      })
    } else if (build?.manifest) {
      entries.push({
        id: 'loaded',
        at: stamp(),
        level: 'ok',
        text: `Loaded ${build.manifest.id} v${build.manifest.version} (${(build.code ?? '').split('\n').length} lines).`,
      })
    }
    return entries
  })

  const [cols] = useState(createResizableController)
  const [rows] = useState(createResizableController)
  const [showAgent, setShowAgent] = useState(true)
  const [showConsole, setShowConsole] = useState(true)
  const [showInspector, setShowInspector] = useState(true)

  const log = useRef<HTMLOListElement>(null)
  const codeBox = useRef<HTMLTextAreaElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const turn = useRef<{ live: LiveTurn; frame: number; abort: AbortController; retry: { message?: string } } | null>(null)
  const streaming = !!live && !live.stopped && !live.error
  const pinned = useRef(true)

  const appendOutput = (level: OutputEntry['level'], text: string) =>
    setOutput((prev) => [...prev.slice(-120), { id: crypto.randomUUID(), at: stamp(), level, text }])

  const resetLayout = () => {
    cols.expand('agent')
    cols.expand('inspector')
    rows.expand('console')
    cols.resize('agent', 26)
    cols.resize('inspector', 28)
    rows.resize('console', 32)
  }

  const loadedKey = `${build?.id ?? ''}:${app?.id ?? ''}`
  const syncedKey = useRef(loadedKey)
  useEffect(() => {
    if (syncedKey.current === loadedKey) return
    syncedKey.current = loadedKey
    if (build?.id && build.id === state.id) return
    turn.current?.abort.abort()
    turn.current = null
    setLive(null)
    const next: BuildSession =
      build ?? {
        id: '',
        appId: app?.id ?? null,
        messages: [],
        code: app?.code ?? null,
        manifest: app?.manifest ?? null,
        problem: null,
      }
    setState(next)
    setCode(next.code ?? '')
    setSettings(app?.settings ?? defaultsOf(next.manifest?.settings ?? []))
    setGranted(app?.granted ?? (build?.submittedByMcp ? [] : (next.manifest?.permissions ?? [])))
    setAddresses(app?.addresses ?? ['*'])
    setMode(next.manifest ? startMode(next.manifest) : 'dry-run')
    setReplay(null)
    setFileTab('app.js')
    appendOutput(
      build?.submittedByMcp ? 'warn' : 'info',
      build?.submittedByMcp
        ? `Switched to MCP draft ${next.manifest?.id ?? next.id} — permissions reset for review.`
        : `Opened ${next.manifest?.id ?? app?.id ?? 'new workspace'}.`,
    )
  }, [loadedKey, build, app, state.id])

  useLayoutEffect(() => {
    const el = log.current
    if (el && pinned.current) el.scrollTop = el.scrollHeight
  }, [state.messages.length, live])

  useEffect(() => {
    const el = log.current
    if (!el) return
    const observer = new ResizeObserver(() => {
      if (pinned.current) el.scrollTop = el.scrollHeight
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  useEffect(() => () => turn.current?.abort.abort(), [])

  const isMcp = !!(state.submittedByMcp ?? build?.submittedByMcp)
  const manifest = state.manifest
  const latestChange = state.messages.findLastIndex((m) => m.changed)
  const dirty = code !== (state.code ?? '')
  const ready = !streaming && !!manifest && !state.problem && !dirty
  const canReplay = !!manifest?.events.includes('mail.received')
  const newPermissions = app && manifest ? manifest.permissions.filter((p) => !app.requested.includes(p)) : []
  const newHosts =
    app && manifest
      ? (manifest.network ?? []).filter((h) => !(app.manifest.network ?? []).includes(h) && !app.network.includes(h))
      : []
  const nowGate = !!app && !!manifest?.gate && !app.manifest.gate
  const manifestJson = useMemo(() => (manifest ? JSON.stringify(manifest, null, 2) : ''), [manifest])
  const problemCount = state.problem ? 1 : 0
  const moduleName = manifest?.id ?? app?.id ?? 'new-app'
  const editorValue = live?.code ?? code

  useEffect(() => {
    if (manifest && !modesFor(manifest).includes(mode)) setMode(startMode(manifest))
  }, [manifest])

  const adopt = (next: BuildSession) => {
    setState(next)
    setCode(next.code ?? '')
    if (next.manifest) {
      const manifest = next.manifest
      setGranted((g) =>
        isMcp
          ? g.filter((p) => manifest.permissions.includes(p))
          : app
            ? [
                ...new Set([
                  ...g.filter((p) => manifest.permissions.includes(p)),
                  ...manifest.permissions.filter((p) => !app.requested.includes(p)),
                ]),
              ]
            : manifest.permissions,
      )
      setSettings((s) => ({ ...defaultsOf(manifest.settings ?? []), ...s }))
    }
    if (next.id && next.id !== search.id) void navigate({ search: { id: next.id }, replace: true })
  }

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
          setFileTab('app.js')
          if (compact) setMobileTab('code')
        }
        if (event.phase === 'checking') appendOutput('info', 'Inspecting generated module in Dynamic Worker…')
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
        appendOutput('warn', `Auto-fixing build error: ${event.problem}`)
        break
      case 'done': {
        cancelAnimationFrame(t.frame)
        turn.current = null
        setLive(null)
        adopt(event.session)
        if (event.session.problem) {
          appendOutput('error', event.session.problem)
          setConsoleTab('problems')
          rows.expand('console')
        } else if (event.session.changed && event.session.manifest) {
          appendOutput('ok', `Verified ${event.session.manifest.id} v${event.session.manifest.version} in Dynamic Worker.`)
        }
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
    appendOutput('info', body.message ? `Agent prompt: "${body.message.slice(0, 80)}"` : 'Retrying builder turn…')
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
      if (t.abort.signal.aborted) {
        t.live.stopped = true
        appendOutput('warn', 'Generation stopped.')
      } else {
        t.live.error = (e as Error).message
        appendOutput('error', (e as Error).message)
      }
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
    if (!code.trim() || busy || streaming) return
    setBusy('check')
    appendOutput('info', 'Checking app.js in isolated Dynamic Worker…')
    try {
      const r = await api<{ manifest: Manifest | null; problem: string | null }>('builder/inspect', {
        code,
        id: state.id || undefined,
      })
      adopt({ ...state, code, manifest: r.manifest, problem: r.problem })
      if (r.problem) {
        appendOutput('error', r.problem)
        setConsoleTab('problems')
        rows.expand('console')
      } else {
        appendOutput('ok', `Verified ${r.manifest?.id ?? 'app.js'} — manifest and handlers are valid.`)
        toast('Code verified', { type: 'success' })
      }
    } catch (e) {
      const msg = (e as Error).message
      appendOutput('error', msg)
      toast(msg, { type: 'error' })
    } finally {
      setBusy('')
    }
  }

  const test = async () => {
    if (busy || !ready || !manifest?.events.includes('mail.received')) return
    setBusy('test')
    setConsoleTab('test')
    rows.expand('console')
    if (compact) setMobileTab('console')
    appendOutput('info', `Running dry-run replay against ${limit} recent messages (network blocked)…`)
    try {
      const r = await api<{ items: ReplayItem[] }>('app/replay', {
        code,
        id: state.appId ?? undefined,
        settings: app ? undefined : settings,
        granted,
        addresses,
        limit: Number(limit),
      })
      setReplay(r.items)
      const acted = r.items.filter((i) => i.outcomes.length > 0).length
      const errs = r.items.filter((i) => i.error).length
      appendOutput(
        errs ? 'warn' : 'ok',
        `Replay finished: ${r.items.length} messages · ${acted} matched · ${errs} errors.`,
      )
      for (const item of r.items) {
        for (const line of item.logs) appendOutput('info', `[${item.subject.slice(0, 32)}] ${line}`)
        if (item.error) appendOutput('error', `[${item.subject.slice(0, 32)}] ${item.error}`)
      }
    } catch (e) {
      const msg = (e as Error).message
      appendOutput('error', msg)
      toast(msg, { type: 'error' })
    } finally {
      setBusy('')
    }
  }

  const install = async () => {
    setBusy('install')
    try {
      const result = app
        ? await api<AppDetail>('app/code', {
            id: app.id,
            code,
            granted,
            confirm: true,
            buildId: state.id || undefined,
            note: 'From the builder',
          })
        : await api<AppDetail>('app/install', {
            code,
            granted,
            addresses,
            settings,
            mode,
            buildId: state.id || undefined,
          })
      toast(app ? `${result.name} updated` : `${result.name} installed`, { type: 'success' })
      await navigate({ to: '/apps/$app', params: { app: result.id } })
    } catch (e) {
      const msg = (e as Error).message
      appendOutput('error', msg)
      toast(msg, { type: 'error' })
    } finally {
      setBusy('')
    }
  }

  const copyCode = async () => {
    const text = fileTab === 'manifest.json' ? manifestJson : (live?.code ?? code)
    if (!text) return
    await navigator.clipboard.writeText(text).catch(() => {})
    setCopied(true)
    setTimeout(() => setCopied(false), 1400)
  }

  const agentPane = (
    <section className="idePane ideAgentPane" aria-label="Agent builder">
      <header className="idePaneHead">
        <span className="idePaneTitle">
          <Sparkles size={13} aria-hidden="true" />
          <span>Agent</span>
        </span>
        <span className="idePaneMeta">
          {streaming ? 'Working…' : state.messages.length ? `${state.messages.length} msgs` : 'Ready'}
        </span>
      </header>
      <ol
        ref={log}
        className="chatLog ideChatLog"
        aria-live="polite"
        onScroll={(e) => {
          const el = e.currentTarget
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
        }}
      >
        {state.messages.length === 0 && (
          <li className="chatIntro">
            <LogoMark size={22} />
            <div>
              <p>{app ? `What should change in ${app.name}?` : 'Describe your Powerapp or pick a starter:'}</p>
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
            onShowCode={() => {
              setFileTab('app.js')
              if (compact) setMobileTab('code')
            }}
            onFix={() => send(`The code doesn’t load: ${state.problem} Fix it.`)}
          />
        ))}
        {live && (
          <LiveChatTurn
            turn={live}
            onShowCode={() => {
              setFileTab('app.js')
              if (compact) setMobileTab('code')
            }}
            onRetry={retry}
          />
        )}
      </ol>
      <div className="chatFoot ideChatFoot">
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
  )

  const editorPane = (
    <section className="idePane ideEditorPane" aria-label="Code editor">
      <Tabs value={fileTab} onValueChange={(v) => v && setFileTab(v as 'app.js' | 'manifest.json')} className="ideTabsRoot">
        <div className="ideTabStrip">
          <TabsList aria-label="Open files" className="ideFileTabs">
            <TabsTab value="app.js" className="ideFileTab">
              <TabsTabIcon>
                <FileCode2 size={14} />
              </TabsTabIcon>
              <span>app.js</span>
              {dirty && <i className="ideDirtyDot" aria-label="Unchecked edits" />}
            </TabsTab>
            <TabsTab value="manifest.json" className="ideFileTab" disabled={!manifest}>
              <TabsTabIcon>
                <Braces size={14} />
              </TabsTabIcon>
              <span>manifest.json</span>
            </TabsTab>
          </TabsList>
          <div className="ideTabTools">
            <span className="ideCursorMeta" aria-hidden="true">
              Ln {cursor.line}, Col {cursor.col}
            </span>
            {dirty && (
              <Button className="ideMiniBtn" data-tone="accent" disabled={!!busy || streaming} onClick={check}>
                <CheckCircle2 size={13} /> {busy === 'check' ? 'Checking…' : 'Check (⌘S)'}
              </Button>
            )}
            <Button
              className="ideMiniBtn"
              aria-label={copied ? 'Copied code' : 'Copy code'}
              disabled={!editorValue && !manifestJson}
              onClick={() => void copyCode()}
            >
              {copied ? <Check size={13} /> : <Copy size={13} />}
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </Button>
          </div>
        </div>
        <TabsPanel value="app.js" className="ideEditorPanel">
          <CodeEditor
            value={editorValue}
            onChange={setCode}
            language="js"
            label="app.js"
            readOnly={live?.code != null}
            streaming={live?.code != null}
            textareaRef={codeBox}
            onSave={() => void check()}
            onCursorChange={setCursor}
            placeholder={'export const manifest = {\n  id: \'my-app\',\n  name: \'My App\',\n  events: [\'mail.received\'],\n  permissions: [\'mail.read\'],\n}\n\nexport default {\n  manifest,\n  async onMail(mail, pb) {\n    return []\n  },\n}'}
          />
        </TabsPanel>
        <TabsPanel value="manifest.json" className="ideEditorPanel">
          <CodeEditor
            value={manifestJson}
            language="json"
            label="manifest.json"
            readOnly
            onCursorChange={setCursor}
          />
        </TabsPanel>
      </Tabs>
    </section>
  )

  const consolePane = (
    <section className="idePane ideConsolePane" aria-label="Console and test runner">
      <Tabs
        value={consoleTab}
        onValueChange={(v) => v && setConsoleTab(v as 'test' | 'problems' | 'output')}
        className="ideTabsRoot"
      >
        <div className="ideTabStrip ideConsoleStrip">
          <TabsList aria-label="Console panels" className="ideDrawerTabs">
            <TabsTab value="test" className="ideDrawerTab">
              <TabsTabIcon>
                <FlaskConical size={13} />
              </TabsTabIcon>
              <span>Tests</span>
              {replay && <em className="ideBadge">{replay.length}</em>}
            </TabsTab>
            <TabsTab value="problems" className="ideDrawerTab">
              <TabsTabIcon>
                <AlertCircle size={13} />
              </TabsTabIcon>
              <span>Problems</span>
              <em className="ideBadge" data-tone={problemCount ? 'danger' : undefined}>
                {problemCount}
              </em>
            </TabsTab>
            <TabsTab value="output" className="ideDrawerTab">
              <TabsTabIcon>
                <Terminal size={13} />
              </TabsTabIcon>
              <span>Output</span>
            </TabsTab>
          </TabsList>
          <div className="ideTabTools">
            {canReplay && (
              <Button
                className="ideMiniBtn primary"
                disabled={!!busy || !ready}
                onClick={() => void test()}
              >
                <Play size={12} /> {busy === 'test' ? 'Running…' : 'Run test'}
              </Button>
            )}
            {!compact && (
              <Button
                className="ideIconBtn"
                aria-label="Collapse console"
                onClick={() => rows.collapse('console')}
              >
                <ChevronDown size={14} />
              </Button>
            )}
          </div>
        </div>
        <TabsPanel value="test" className="ideConsoleBody">
          {canReplay ? (
            <>
              <div className="ideTestBar">
                <span className="ideTestMeta">
                  Dry-run against recent mail · network blocked · zero mailbox changes
                </span>
                <SegmentedControl
                  value={limit}
                  onValueChange={(v) => v && setLimit(v)}
                  aria-label="Messages to test"
                  className="ideCompactSeg"
                >
                  <SegmentedControlIndicator />
                  {['5', '15', '30'].map((n) => (
                    <SegmentedControlItem key={n} value={n}>
                      {n} msgs
                    </SegmentedControlItem>
                  ))}
                </SegmentedControl>
              </div>
              {!app && (manifest?.settings?.length ?? 0) > 0 && (
                <SettingsForm
                  fields={manifest?.settings ?? []}
                  values={settings}
                  onChange={setSettings}
                  session={session}
                />
              )}
              {replay && <ReplayResults items={replay} />}
            </>
          ) : (
            <div className="ideConsoleEmpty">
              <FlaskConical size={16} aria-hidden="true" />
              <span>
                {manifest
                  ? 'Mail replay applies to apps handling mail.received. Install this app in Test only mode to watch its Activity.'
                  : 'Write or generate an app to test it against recent mail.'}
              </span>
            </div>
          )}
        </TabsPanel>
        <TabsPanel value="problems" className="ideConsoleBody">
          {state.problem ? (
            <div className="ideProblemRow">
              <AlertCircle size={15} className="ideProblemIcon" aria-hidden="true" />
              <div className="ideProblemText">
                <b>app.js</b>
                <span>{state.problem}</span>
              </div>
              <Button
                className="ideMiniBtn"
                disabled={streaming}
                onClick={() => send(`The code doesn’t load: ${state.problem} Fix it.`)}
              >
                <Wrench size={13} /> Ask Agent to fix
              </Button>
            </div>
          ) : (
            <div className="ideConsoleEmpty" data-tone="ok">
              <CheckCircle2 size={15} aria-hidden="true" />
              <span>
                {manifest
                  ? 'No problems detected in app.js — Dynamic Worker manifest and exports verified.'
                  : 'No problems reported yet.'}
              </span>
            </div>
          )}
        </TabsPanel>
        <TabsPanel value="output" className="ideConsoleBody ideOutputBody">
          <ol className="ideOutputLog">
            {output.map((entry) => (
              <li key={entry.id} data-level={entry.level}>
                <time>{entry.at}</time>
                <span>{entry.text}</span>
              </li>
            ))}
          </ol>
        </TabsPanel>
      </Tabs>
    </section>
  )

  const inspectorPane = (
    <section className="idePane ideInspectorPane" aria-label="Inspector and deploy">
      <Tabs
        value={inspectorTab}
        onValueChange={(v) => v && setInspectorTab(v as 'deploy' | 'manifest')}
        className="ideTabsRoot"
      >
        <div className="ideTabStrip">
          <TabsList aria-label="Inspector panels" className="ideDrawerTabs">
            <TabsTab value="deploy" className="ideDrawerTab">
              <TabsTabIcon>
                <ShieldCheck size={13} />
              </TabsTabIcon>
              <span>Deploy</span>
              {manifest && (
                <em className="ideBadge">
                  {granted.length}/{manifest.permissions.length}
                </em>
              )}
            </TabsTab>
            <TabsTab value="manifest" className="ideDrawerTab">
              <TabsTabIcon>
                <Braces size={13} />
              </TabsTabIcon>
              <span>Manifest</span>
            </TabsTab>
          </TabsList>
        </div>

        <TabsPanel value="deploy" className="ideInspectorPanel">
          {manifest ? (
            <>
              <div className="ideInspectorScroll">
                {isMcp && (
                  <p className="notice warn ideNotice">
                    <ShieldAlert size={15} aria-hidden="true" />
                    <span>
                      Submitted by an MCP agent. Review code and grant only needed permissions before testing or installing.
                      {!!manifest.network?.length && <> Allowed hosts after install: {manifest.network.join(', ')}.</>}
                    </span>
                  </p>
                )}
                {newHosts.length > 0 && (
                  <p className="notice warn ideNotice">This version would also contact {newHosts.join(', ')}.</p>
                )}
                {nowGate && (
                  <p className="notice warn ideNotice">This version checks new mail before it reaches your inbox.</p>
                )}
                {(!app || newPermissions.length > 0) && (
                  <div className="ideSection">
                    {newPermissions.length > 0 && (
                      <p className="notice warn ideNotice">
                        This version asks for new permissions. Review them before updating.
                      </p>
                    )}
                    <PermissionPicker requested={manifest.permissions} granted={granted} onChange={setGranted} />
                  </div>
                )}
                {!app && (
                  <div className="ideInspectorCard">
                    <AddressPicker session={session} value={addresses} onChange={setAddresses} />
                    <ModePicker label="Start in" value={mode} onChange={setMode} app={manifest} />
                  </div>
                )}
                {!app && (manifest.settings?.length ?? 0) > 0 && !canReplay && (
                  <div className="ideInspectorCard">
                    <SettingsForm
                      fields={manifest.settings ?? []}
                      values={settings}
                      onChange={setSettings}
                      session={session}
                    />
                  </div>
                )}
              </div>
              <footer className="ideDeployFoot">
                <Button
                  className="primary ideDeployBtn"
                  disabled={!!busy || !ready}
                  onClick={() => void install()}
                  data-agent-confirm={
                    app
                      ? `Updates ${app.name} to this code`
                      : `Installs ${manifest.name} and lets it act on your mail`
                  }
                >
                  <Sparkles size={15} />
                  {busy === 'install'
                    ? 'Saving…'
                    : app
                      ? `Update ${app.name}`
                      : `Install ${manifest.name}`}
                </Button>
              </footer>
            </>
          ) : (
            <div className="ideInspectorEmpty">
              <Sparkles size={18} aria-hidden="true" />
              <b>Waiting for module</b>
              <p className="hint">Describe an app in Agent or write code in app.js, then check it to configure permissions and deploy.</p>
            </div>
          )}
        </TabsPanel>

        <TabsPanel value="manifest" className="ideInspectorPanel">
          <div className="ideInspectorScroll">
            {manifest ? (
              <ManifestInspector manifest={manifest} />
            ) : (
              <div className="ideInspectorEmpty">
                <Braces size={18} aria-hidden="true" />
                <b>No manifest parsed</b>
                <p className="hint">Check app.js to inspect its manifest, events, permissions, and network policy.</p>
              </div>
            )}
          </div>
        </TabsPanel>
      </Tabs>
    </section>
  )

  return (
    <div className="ideShell">
      <header className="ideBar">
        <div className="ideBarLeft">
          <Link
            to={app ? '/apps/$app' : '/apps'}
            params={app ? { app: app.id } : undefined}
            className="ideBack"
            aria-label="Back to apps"
          >
            <ArrowLeft size={16} />
          </Link>
          <div className="ideCrumb" aria-label="Workspace file path">
            <span className="ideCrumbRoot">powerapps</span>
            <span className="ideCrumbSep ideCrumbRootSep">/</span>
            <span className="ideCrumbApp">{moduleName}</span>
            <span className="ideCrumbSep">/</span>
            <b className="ideCrumbFile">{fileTab}</b>
          </div>
          {isMcp && <span className="idePill idePillMcp" data-tone="warn">MCP Draft</span>}
          {streaming ? (
            <span className="idePill" data-tone="accent">
              <LoaderCircle size={12} className="spinIcon" /> Generating
            </span>
          ) : state.problem ? (
            <Button
              className="idePillBtn"
              data-tone="danger"
              onClick={() => {
                setConsoleTab('problems')
                rows.expand('console')
                if (compact) setMobileTab('console')
              }}
            >
              <AlertCircle size={12} /> 1 problem
            </Button>
          ) : dirty ? (
            <span className="idePill" data-tone="warn">Unchecked</span>
          ) : manifest ? (
            <span className="idePill" data-tone="ok">
              <CheckCircle2 size={12} /> Verified
            </span>
          ) : (
            <span className="idePill">New</span>
          )}
        </div>

        <Toolbar aria-label="IDE actions" className="ideToolbar">
          <ToolbarButton
            className="ideToolBtn"
            disabled={!!busy || streaming || !code.trim()}
            onClick={() => void check()}
            title="Check code in Dynamic Worker (⌘S)"
          >
            <CheckCircle2 size={14} />
            <span className="ideToolLabel">{busy === 'check' ? 'Checking…' : 'Check'}</span>
          </ToolbarButton>
          {canReplay && (
            <ToolbarButton
              className="ideToolBtn"
              disabled={!!busy || !ready}
              onClick={() => void test()}
              title="Dry-run on recent mail"
            >
              <Play size={13} />
              <span className="ideToolLabel">{busy === 'test' ? 'Testing…' : 'Test'}</span>
            </ToolbarButton>
          )}
          {!compact && (
            <>
              <ToolbarSeparator className="ideToolSep" />
              <Menu>
                <ToolbarButton
                  render={<MenuTrigger />}
                  className="ideToolBtn"
                  aria-label="Panels"
                  title="Show or hide workspace panels"
                >
                  <LayoutPanelLeft size={14} aria-hidden="true" />
                  <span className="ideToolLabel">Panels</span>
                  <ChevronDown size={12} aria-hidden="true" />
                </ToolbarButton>
                <MenuContent className="menu idePanelsMenu" align="end" sideOffset={6}>
                  <MenuGroup>
                    <MenuGroupLabel className="menuLabel">Panels</MenuGroupLabel>
                    <MenuCheckboxItem
                      value="agent"
                      checked={showAgent}
                      onCheckedChange={(open) => {
                        if (open) cols.expand('agent')
                        else cols.collapse('agent')
                      }}
                    >
                      <MenuItemIndicator keepMounted>
                        <Check size={14} aria-hidden="true" />
                      </MenuItemIndicator>
                      Agent chat
                    </MenuCheckboxItem>
                    <MenuCheckboxItem
                      value="console"
                      checked={showConsole}
                      onCheckedChange={(open) => {
                        if (open) rows.expand('console')
                        else rows.collapse('console')
                      }}
                    >
                      <MenuItemIndicator keepMounted>
                        <Check size={14} aria-hidden="true" />
                      </MenuItemIndicator>
                      Console &amp; tests
                    </MenuCheckboxItem>
                    <MenuCheckboxItem
                      value="inspector"
                      checked={showInspector}
                      onCheckedChange={(open) => {
                        if (open) cols.expand('inspector')
                        else cols.collapse('inspector')
                      }}
                    >
                      <MenuItemIndicator keepMounted>
                        <Check size={14} aria-hidden="true" />
                      </MenuItemIndicator>
                      Deploy inspector
                    </MenuCheckboxItem>
                  </MenuGroup>
                  <MenuSeparator />
                  <MenuItem value="reset" onSelect={resetLayout}>
                    <MenuItemIcon>
                      <RotateCcw size={14} />
                    </MenuItemIcon>
                    Reset layout
                  </MenuItem>
                </MenuContent>
              </Menu>
            </>
          )}
          {manifest && (compact || !showInspector) && (
            <>
              <ToolbarSeparator className="ideToolSep" />
              <ToolbarButton
                className="ideToolBtn primary"
                disabled={!!busy || !ready}
                onClick={() => void install()}
                data-agent-confirm={
                  app
                    ? `Updates ${app.name} to this code`
                    : `Installs ${manifest.name} and lets it act on your mail`
                }
              >
                <Sparkles size={13} />
                <span>{busy === 'install' ? 'Saving…' : app ? 'Update' : 'Install'}</span>
              </ToolbarButton>
            </>
          )}
        </Toolbar>
      </header>

      <div className="ideWorkbench">
        {compact ? (
          <Tabs
            value={mobileTab}
            onValueChange={(v) => v && setMobileTab(v as 'agent' | 'code' | 'console' | 'deploy')}
            className="ideMobileTabs"
          >
            <TabsList aria-label="Workspace views" className="ideMobileList">
              <TabsTab value="agent" className="ideMobileTab">Agent</TabsTab>
              <TabsTab value="code" className="ideMobileTab">
                Code {dirty ? '●' : ''}
              </TabsTab>
              <TabsTab value="console" className="ideMobileTab">
                Console {problemCount ? `(${problemCount})` : ''}
              </TabsTab>
              <TabsTab value="deploy" className="ideMobileTab">Deploy</TabsTab>
            </TabsList>
            <TabsPanel value="agent" className="ideMobilePanel">{agentPane}</TabsPanel>
            <TabsPanel value="code" className="ideMobilePanel">{editorPane}</TabsPanel>
            <TabsPanel value="console" className="ideMobilePanel">{consolePane}</TabsPanel>
            <TabsPanel value="deploy" className="ideMobilePanel">{inspectorPane}</TabsPanel>
          </Tabs>
        ) : (
          <Resizable
            className="ideCols"
            autoSaveId="powerbox-ide-cols-v2"
            controller={cols}
            onLayoutChange={(layout) => {
              setShowAgent((layout[0] ?? 1) > 1)
              setShowInspector((layout[2] ?? 1) > 1)
            }}
          >
            <ResizablePanel id="agent" defaultSize={26} minSize={18} maxSize={44} collapsible>
              {agentPane}
            </ResizablePanel>
            <ResizableHandle className="ideHandle" aria-label="Resize agent panel" />
            <ResizablePanel id="center" defaultSize={46} minSize={28}>
              <Resizable
                orientation="vertical"
                className="ideRows"
                autoSaveId="powerbox-ide-rows-v2"
                controller={rows}
                onLayoutChange={(layout) => setShowConsole((layout[1] ?? 1) > 1)}
              >
                <ResizablePanel id="editor" defaultSize={68} minSize={30}>
                  {editorPane}
                </ResizablePanel>
                <ResizableHandle className="ideHandle" aria-label="Resize console panel" />
                <ResizablePanel id="console" defaultSize={32} minSize={16} collapsible>
                  {consolePane}
                </ResizablePanel>
              </Resizable>
            </ResizablePanel>
            <ResizableHandle className="ideHandle" aria-label="Resize inspector panel" />
            <ResizablePanel id="inspector" defaultSize={28} minSize={22} maxSize={42} collapsible>
              {inspectorPane}
            </ResizablePanel>
          </Resizable>
        )}
      </div>
    </div>
  )
}
