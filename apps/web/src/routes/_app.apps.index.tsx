import { createFileRoute, Link, useRouter } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from '@ui-sdk/react/collapsible'
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field'
import { Input } from '@ui-sdk/react/input'
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from '@ui-sdk/react/segmented-control'
import { Switch, SwitchThumb } from '@ui-sdk/react/switch'
import { Tabs, TabsList, TabsPanel, TabsTab, TabsTabIcon } from '@ui-sdk/react/tabs'
import {
  Activity as ActivityIcon,
  AlertTriangle,
  Blocks,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Compass,
  Cpu,
  MessageSquareCode,
  Plus,
  Search,
  Server,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { api } from '../mail-api'
import { appsCopy, modeText, type AppsOverview, type TemplateSummary } from '../apps-model'
import { scopeText } from '../ui/apps'
import { AppIcon } from '../ui/app-icon'
import { ago, loadSession } from '../ui/data'
import { PowerappsSwitch, ProviderPicker } from '../ui/powerapps-controls'
import { toast } from '../ui/toast'

const HUB_TABS = ['installed', 'discover', 'performance', 'settings'] as const
type HubTab = (typeof HUB_TABS)[number]

export const Route = createFileRoute('/_app/apps/')({
  validateSearch: (search: Record<string, unknown>): { tab?: HubTab } => ({
    tab: HUB_TABS.includes(search.tab as HubTab) ? (search.tab as HubTab) : undefined,
  }),
  loader: () => api<AppsOverview>('apps'),
  staleTime: 0,
  component: AppsPage,
})

function formatCompact(n: number) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 10_000) return `${Math.round(n / 1_000)}k`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`
  return n.toLocaleString()
}

function Missing({ bindings }: { bindings: AppsOverview['bindings'] }) {
  if (!bindings.loader)
    return (
      <div className="appBanner" data-tone="warn" role="status">
        <AlertTriangle size={16} aria-hidden="true" />
        <div className="appBannerBody">
          <b>Dynamic Worker Loader unavailable</b>
          <span>Apps need the Cloudflare Workers Paid plan, so they’re off. Your mail works as usual.</span>
        </div>
      </div>
    )
  if (!bindings.ai)
    return (
      <div className="appBanner" data-tone="warn" role="status">
        <AlertTriangle size={16} aria-hidden="true" />
        <div className="appBannerBody">
          <b>Selected AI provider unavailable</b>
          <span>Check the Worker configuration or choose another provider in Settings.</span>
        </div>
      </div>
    )
  return null
}

function traits(t: TemplateSummary) {
  const out: string[] = []
  if (t.gate) out.push('Before inbox')
  if (t.events.includes('schedule')) out.push('Scheduled')
  if (t.permissions.includes('ai')) out.push('Uses AI')
  if (t.permissions.includes('mail.send')) out.push('Can reply')
  return out
}

function InstalledTab({
  overview,
  admin,
  paused,
  statusFilter,
  onStatusFilterChange,
  onSwitchTab,
}: {
  overview: AppsOverview
  admin: boolean
  paused: boolean
  statusFilter: 'all' | 'active' | 'failing' | 'inactive'
  onStatusFilterChange: (next: 'all' | 'active' | 'failing' | 'inactive') => void
  onSwitchTab: (tab: HubTab) => void
}) {
  const router = useRouter()
  const [query, setQuery] = useState('')
  const iconOf = (id: string | null) => overview.apps.find((a) => a.id === id)

  const failingApps = useMemo(
    () => overview.apps.filter((a) => a.lastError && a.failures > 0),
    [overview.apps],
  )
  const activeApps = useMemo(
    () => overview.apps.filter((a) => !paused && a.mode !== 'off' && a.mode !== 'dry-run'),
    [overview.apps, paused],
  )
  const activeProvider = overview.providers.find((p) => p.id === overview.config.provider)
  const totalTokens = overview.metrics.providers.reduce((sum, p) => sum + p.tokens, 0)

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return overview.apps.filter((a) => {
      if (statusFilter === 'failing' && !(a.lastError && a.failures > 0)) return false
      if (statusFilter === 'active' && (paused || a.mode === 'off' || a.mode === 'dry-run')) return false
      if (statusFilter === 'inactive' && !paused && a.mode !== 'off' && a.mode !== 'dry-run') return false
      if (!q) return true
      return (
        a.name.toLowerCase().includes(q) ||
        a.description.toLowerCase().includes(q) ||
        scopeText(a.addresses).toLowerCase().includes(q)
      )
    })
  }, [overview.apps, query, statusFilter, paused])

  return (
    <div className="appOverviewStack">
      <Missing bindings={overview.bindings} />

      {admin && (
        <div className="appKpiGrid">
          <Button
            className="appKpiCard appKpiButton"
            onClick={() => onStatusFilterChange(failingApps.length ? 'failing' : 'all')}
          >
            <span className="appKpiLabel">Installed apps</span>
            <strong className="appKpiVal">{overview.apps.length}</strong>
            <span className="appKpiSub" data-tone={failingApps.length ? 'danger' : 'ok'}>
              {failingApps.length
                ? `${failingApps.length} failing · ${activeApps.length} active`
                : paused
                  ? 'All paused'
                  : `${activeApps.length} active`}
            </span>
          </Button>
          <Button
            className="appKpiCard appKpiButton"
            onClick={() => onSwitchTab('performance')}
          >
            <span className="appKpiLabel">Runs (7d)</span>
            <strong className="appKpiVal">{overview.metrics.runs.toLocaleString()}</strong>
            <span className="appKpiSub">
              {overview.metrics.runs ? `${overview.metrics.averageMs.toLocaleString()} ms avg` : 'No runs yet'}
            </span>
          </Button>
          <Button
            className="appKpiCard appKpiButton"
            onClick={() => onSwitchTab('performance')}
          >
            <span className="appKpiLabel">Failed runs (7d)</span>
            <strong className="appKpiVal">{overview.metrics.errors.toLocaleString()}</strong>
            <span className="appKpiSub" data-tone={overview.metrics.errors ? 'warn' : undefined}>
              {overview.metrics.waiting
                ? `${overview.metrics.waiting} waiting now`
                : `${formatCompact(totalTokens)} AI tokens`}
            </span>
          </Button>
          <Button
            className="appKpiCard appKpiButton"
            onClick={() => onSwitchTab('settings')}
          >
            <span className="appKpiLabel">AI provider</span>
            <strong className="appKpiVal appKpiValText">
              {activeProvider?.name ?? overview.config.provider}
            </strong>
            <span className="appKpiSub">
              {activeProvider?.model || activeProvider?.host || 'Cloudflare edge'}
            </span>
          </Button>
        </div>
      )}

      {admin && overview.builds.length > 0 && (
        <section className="card appsDraftsCard">
          <div className="cardHead">
            <div>
              <h2>
                <MessageSquareCode size={17} aria-hidden="true" /> In the builder
                <span className="appCountBadge">{overview.builds.length}</span>
              </h2>
              <p className="hint">Drafts and MCP agent proposals waiting for your review.</p>
            </div>
          </div>
          <ul className="appList">
            {overview.builds.map((b) => {
              const app = iconOf(b.appId)
              const isMcp = b.title.startsWith('MCP ')
              return (
                <li key={b.id} className="appRowWithAction">
                  <Link to="/apps/build" search={{ id: b.id }} className="appRow">
                    {app ? (
                      <AppIcon app={app} />
                    ) : (
                      <span className="appIcon draft" aria-hidden="true">
                        <MessageSquareCode size={20} />
                      </span>
                    )}
                    <span className="appRowMain">
                      <b className="clamp2">{b.title}</b>
                      <small>
                        {app ? 'Editing ' + app.name : 'New app'} · {ago(b.updatedAt)}
                      </small>
                    </span>
                    {isMcp && <span className="appSoftTag appsMcpBadge">MCP review</span>}
                    <ChevronRight size={17} className="appRowChevron" aria-hidden="true" />
                  </Link>
                  <Button
                    className="ghost icon small"
                    aria-label={'Discard ' + b.title}
                    onClick={async () => {
                      await api('builder/delete', { id: b.id })
                      await router.invalidate()
                    }}
                  >
                    <Trash2 size={15} />
                  </Button>
                </li>
              )
            })}
          </ul>
        </section>
      )}

      {overview.apps.length > 0 ? (
        <section className="appsSection">
          <div className="appsToolbar">
            <div className="appsSearchWrap">
              <Search size={15} className="appsSearchIcon" aria-hidden="true" />
              <Input
                value={query}
                onValueChange={setQuery}
                placeholder="Search installed apps…"
                aria-label="Search installed apps"
                className="appsSearchInput"
              />
              {query && (
                <Button
                  className="ghost icon small appsSearchClear"
                  aria-label="Clear search"
                  onClick={() => setQuery('')}
                >
                  <X size={14} />
                </Button>
              )}
            </div>
            <SegmentedControl
              value={statusFilter}
              onValueChange={(v) => v && onStatusFilterChange(v as typeof statusFilter)}
              aria-label="Filter apps by status"
              className="appsFilterControl"
            >
              <SegmentedControlIndicator />
              <SegmentedControlItem value="all">All ({overview.apps.length})</SegmentedControlItem>
              <SegmentedControlItem value="active">Active</SegmentedControlItem>
              {failingApps.length > 0 && (
                <SegmentedControlItem value="failing">Failing ({failingApps.length})</SegmentedControlItem>
              )}
              <SegmentedControlItem value="inactive">Off / Test</SegmentedControlItem>
            </SegmentedControl>
          </div>

          {filtered.length > 0 ? (
            <ul className="appsCardGrid" data-paused={paused || undefined}>
              {filtered.map((a) => {
                const failing = !!(a.lastError && a.failures > 0)
                const modeLabel = paused ? 'Paused' : modeText(a.mode, a).label
                const tone = failing
                  ? 'danger'
                  : paused || a.mode === 'off'
                    ? 'muted'
                    : a.mode === 'dry-run'
                      ? 'warn'
                      : 'ok'
                return (
                  <li key={a.id}>
                    <Link to="/apps/$app" params={{ app: a.id }} className="appsGridCard">
                      <div className="appsGridCardTop">
                        <AppIcon app={a} />
                        <div className="appsGridCardTitle">
                          <b>{a.name}</b>
                          <small>{scopeText(a.addresses)}</small>
                        </div>
                        <div className="appsGridBadges">
                          {failing && (
                            <span className="appStatusBadge" data-tone="danger">
                              Failing
                            </span>
                          )}
                          <span className="appStatusBadge" data-tone={failing ? 'muted' : tone}>
                            {modeLabel}
                          </span>
                        </div>
                      </div>
                      <div className="appsGridCardFoot">
                        <span>
                          {a.stats.events.toLocaleString()} {a.stats.events === 1 ? 'run' : 'runs'} (7d)
                          {a.lastRunAt ? ' · ' + ago(a.lastRunAt) : ' · Not run yet'}
                        </span>
                        <ChevronRight size={15} className="appRowChevron" aria-hidden="true" />
                      </div>
                    </Link>
                  </li>
                )
              })}
            </ul>
          ) : (
            <div className="appEmptyBox">
              <Search size={20} aria-hidden="true" />
              <b>No matching apps</b>
              <p className="hint">Try a different search term or reset your status filter.</p>
              <Button
                className="small"
                onClick={() => {
                  setQuery('')
                  onStatusFilterChange('all')
                }}
              >
                Reset filters
              </Button>
            </div>
          )}
        </section>
      ) : (
        <div className="appsEmpty">
          <span className="appsEmptyIcon">
            <Blocks size={24} />
          </span>
          <b>No apps installed yet</b>
          <p className="hint">
            {admin
              ? 'Install a ready-made app from Discover, or describe what you want in Studio.'
              : 'An admin of this workspace adds apps.'}
          </p>
          {admin && (
            <div className="appActionRow">
              <Button className="small" onClick={() => onSwitchTab('discover')}>
                <Compass size={14} /> Browse catalog
              </Button>
              <Link to="/apps/build" search={{}} className="button primary small">
                <Sparkles size={14} /> Build an app
              </Link>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function DiscoverTab({
  overview,
  gallery,
  onSwitchTab,
}: {
  overview: AppsOverview
  gallery: TemplateSummary[]
  onSwitchTab: (tab: HubTab) => void
}) {
  const [query, setQuery] = useState('')
  const [trait, setTrait] = useState('all')

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return gallery.filter((t) => {
      if (trait !== 'all' && !traits(t).includes(trait)) return false
      if (!q) return true
      return t.name.toLowerCase().includes(q) || t.description.toLowerCase().includes(q)
    })
  }, [gallery, query, trait])

  return (
    <div className="appOverviewStack">
      <section className="card appsStudioBanner">
        <span className="appIcon draft" data-size="large" aria-hidden="true">
          <Sparkles size={22} />
        </span>
        <div className="appsStudioBannerBody">
          <h2>Build your own Powerapp</h2>
          <p className="hint">
            Describe what you want in plain words — like “flag VIP invoices over €1,000” — or let an MCP-connected agent submit a draft for review.
          </p>
        </div>
        <Link to="/apps/build" search={{}} className="button primary">
          <Sparkles size={15} /> Open Studio
        </Link>
      </section>

      {gallery.length > 0 ? (
        <section className="appsSection">
          <div className="appsToolbar">
            <div className="appsSearchWrap">
              <Search size={15} className="appsSearchIcon" aria-hidden="true" />
              <Input
                value={query}
                onValueChange={setQuery}
                placeholder="Search templates…"
                aria-label="Search templates"
                className="appsSearchInput"
              />
            </div>
            <SegmentedControl
              value={trait}
              onValueChange={(v) => v && setTrait(v)}
              aria-label="Filter templates by capability"
              className="appsFilterControl"
            >
              <SegmentedControlIndicator />
              <SegmentedControlItem value="all">All ({gallery.length})</SegmentedControlItem>
              <SegmentedControlItem value="Before inbox">Before inbox</SegmentedControlItem>
              <SegmentedControlItem value="Uses AI">Uses AI</SegmentedControlItem>
              <SegmentedControlItem value="Can reply">Can reply</SegmentedControlItem>
              <SegmentedControlItem value="Scheduled">Scheduled</SegmentedControlItem>
            </SegmentedControl>
          </div>
          <ul className="gallery">
            {filtered.map((t) => (
              <li key={t.id}>
                <Link to="/apps/install/$template" params={{ template: t.id }} className="galleryItem">
                  <span className="galleryHead">
                    <AppIcon app={t} />
                    <b>{t.name}</b>
                  </span>
                  <span className="galleryText">{t.description}</span>
                  <span className="galleryFoot">
                    {traits(t).map((x) => (
                      <em key={x} className="galleryTag">
                        {x}
                      </em>
                    ))}
                    <span className="galleryAdd">
                      <Plus size={15} /> Add
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : (
        <div className="appEmptyBox">
          <CheckCircle2 size={22} aria-hidden="true" />
          <b>All {overview.templates.length} built-in apps are installed</b>
          <p className="hint">Manage any installed app from Installed, or build custom apps tailored to your inbox in Studio.</p>
          <Button className="small" onClick={() => onSwitchTab('installed')}>
            View installed apps
          </Button>
        </div>
      )}
    </div>
  )
}

function PerformanceTab({ overview }: { overview: AppsOverview }) {
  const m = overview.metrics
  const purpose = { app: 'Apps', builder: 'Builder', learning: 'Draft feedback' }
  const totalCalls = m.providers.reduce((sum, r) => sum + r.calls, 0)
  const totalTokens = m.providers.reduce((sum, r) => sum + r.tokens, 0)
  const failPct = m.runs ? Math.round((m.errors / m.runs) * 100) : 0

  const rankedApps = useMemo(
    () =>
      [...overview.apps].sort((a, b) => {
        const af = a.lastError && a.failures > 0 ? 1 : 0
        const bf = b.lastError && b.failures > 0 ? 1 : 0
        if (af !== bf) return bf - af
        return b.stats.events - a.stats.events || a.name.localeCompare(b.name)
      }),
    [overview.apps],
  )

  return (
    <div className="appOverviewStack">
      <div className="appKpiGrid">
        <div className="appKpiCard">
          <span className="appKpiLabel">Runs (7d)</span>
          <strong className="appKpiVal">{m.runs.toLocaleString()}</strong>
          <span className="appKpiSub">UTC rolling 7 days</span>
        </div>
        <div className="appKpiCard">
          <span className="appKpiLabel">Failed runs (7d)</span>
          <strong className="appKpiVal">{m.errors.toLocaleString()}</strong>
          <span className="appKpiSub" data-tone={m.errors ? 'danger' : 'ok'}>
            {m.errors ? `${failPct}% of runs` : '0% error rate'}
          </span>
        </div>
        <div className="appKpiCard">
          <span className="appKpiLabel">Average latency</span>
          <strong className="appKpiVal">{m.runs ? `${m.averageMs.toLocaleString()} ms` : '—'}</strong>
          <span className="appKpiSub">Per sandbox execution</span>
        </div>
        <div className="appKpiCard">
          <span className="appKpiLabel">Waiting queue</span>
          <strong className="appKpiVal">{m.waiting.toLocaleString()}</strong>
          <span className="appKpiSub">{m.waiting ? 'Retrying automatically' : 'All caught up'}</span>
        </div>
      </div>

      <div className="appActivityGrid">
        <section className="card">
          <div className="cardHead">
            <div>
              <h2>
                <Cpu size={17} aria-hidden="true" /> AI provider telemetry
              </h2>
              <p className="hint">Calls, latency, errors, and reported tokens across providers (no message text stored).</p>
            </div>
            <span className="appSoftTag">
              {totalCalls.toLocaleString()} calls · {formatCompact(totalTokens)} tok
            </span>
          </div>
          {m.providers.length > 0 ? (
            <ul className="appsTelemetryList">
              {m.providers.map((row) => {
                const name = overview.providers.find((p) => p.id === row.provider)?.name ?? row.provider
                return (
                  <li key={row.provider + row.purpose} className="appsTelemetryRow">
                    <div className="appsTelemetryMain">
                      <div className="appsTelemetryHead">
                        <b>{name}</b>
                        <span className="appSoftTag">{purpose[row.purpose]}</span>
                      </div>
                      <small>
                        {row.calls.toLocaleString()} call{row.calls === 1 ? '' : 's'} ·{' '}
                        {row.tokens.toLocaleString()} reported tokens
                      </small>
                    </div>
                    <div className="appsTelemetryStats">
                      <span className="appMonoPill">{row.averageMs.toLocaleString()} ms</span>
                      {row.errors > 0 ? (
                        <span className="appStatusBadge" data-tone="danger">
                          {row.errors} failed
                        </span>
                      ) : (
                        <span className="appStatusBadge" data-tone="ok">
                          0 failed
                        </span>
                      )}
                    </div>
                  </li>
                )
              })}
            </ul>
          ) : (
            <div className="appEmptyBox">
              <Cpu size={20} aria-hidden="true" />
              <b>No AI calls recorded yet</b>
              <p className="hint">Provider latency and token metrics will appear here as apps and Studio run.</p>
            </div>
          )}
        </section>

        <section className="card appAsideCard">
          <div className="cardHead">
            <div>
              <h2>
                <ActivityIcon size={16} aria-hidden="true" /> By app (7d)
              </h2>
              <p className="hint">Failing and highest-volume apps first.</p>
            </div>
          </div>
          {rankedApps.length > 0 ? (
            <ul className="appsBreakdownList">
              {rankedApps.slice(0, 10).map((a) => {
                const failing = !!(a.lastError && a.failures > 0)
                return (
                  <li key={a.id}>
                    <Link
                      to="/apps/$app"
                      params={{ app: a.id }}
                      search={{ tab: 'activity' }}
                      className="appsBreakdownRow"
                    >
                      <AppIcon app={a} size="small" />
                      <span className="appsBreakdownMain">
                        <b>{a.name}</b>
                        <small>
                          {a.stats.events.toLocaleString()} runs
                          {a.stats.ai_calls ? ` · ${a.stats.ai_calls.toLocaleString()} AI` : ''}
                        </small>
                      </span>
                      {failing && (
                        <span className="appStatusBadge" data-tone="danger">
                          Failing
                        </span>
                      )}
                      <ChevronRight size={15} className="appRowChevron" aria-hidden="true" />
                    </Link>
                  </li>
                )
              })}
            </ul>
          ) : (
            <p className="hint">No apps installed yet.</p>
          )}
        </section>
      </div>
    </div>
  )
}

function WorkspaceSettingsTab({ overview, appsAvailable }: { overview: AppsOverview; appsAvailable?: boolean }) {
  const router = useRouter()
  const c = overview.config
  const [timezone, setTimezone] = useState(c.timezone)
  const [days, setDays] = useState(String(c.quarantineDays))
  const [models, setModels] = useState(c.models)
  const [provider, setProvider] = useState(c.provider)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    setTimezone(c.timezone)
    setDays(String(c.quarantineDays))
    setModels(c.models)
    setProvider(c.provider)
  }, [c.timezone, c.quarantineDays, c.provider, c.models.text, c.models.code, c.models.embedding])
  const detected = Intl.DateTimeFormat().resolvedOptions().timeZone

  const toggleProgram = async (powerappsEnabled: boolean) => {
    setBusy(true)
    try {
      await api('workspace/settings', { powerappsEnabled })
      await loadSession(true)
      toast(
        powerappsEnabled
          ? 'Powerapps turned on'
          : 'Powerapps turned off. Turn it back on in Settings → General → Workspace.',
        { type: 'success' },
      )
      await router.invalidate()
    } catch (e) {
      toast((e as Error).message, { type: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const save = async () => {
    setBusy(true)
    try {
      await api('apps/config', {
        provider: provider === c.provider ? undefined : provider,
        timezone: timezone.trim(),
        quarantineDays: Math.max(1, Math.min(365, Number(days) || 30)),
        models: Object.fromEntries(Object.entries(models).map(([k, v]) => [k, v.trim()])),
      })
      toast('Settings saved', { type: 'success' })
      await router.invalidate()
    } catch (e) {
      toast((e as Error).message, { type: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const runtimeChecks = [
    { label: 'Dynamic Worker Loader', ok: overview.bindings.loader, detail: 'Isolated app sandboxes' },
    { label: 'AI provider', ok: overview.bindings.ai, detail: overview.outside ? overview.outside.host : 'Cloudflare Workers AI' },
    { label: 'Knowledge search (Vectorize)', ok: overview.bindings.vectorize, detail: 'Document & website embeddings' },
    { label: 'Background queue', ok: overview.bindings.queue, detail: 'Retries & past-mail processing' },
  ]

  return (
    <div className="appSettingsGrid">
      <section className="card">
        <div className="cardHead">
          <div>
            <h2>
              <Cpu size={17} aria-hidden="true" /> AI & workspace defaults
            </h2>
            <p className="hint">Shared across all apps and Powerapps Studio.</p>
          </div>
        </div>
        <form
          className="settingsForm"
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          <ProviderPicker providers={overview.providers} value={provider} busy={busy} onChange={setProvider} />
          <div className="appTwoColFields">
            <Field>
              <FieldLabel>Time zone</FieldLabel>
              <Input value={timezone} onValueChange={setTimezone} spellCheck={false} />
              <FieldDescription>
                Used by scheduled apps.
                {detected && detected !== timezone && (
                  <>
                    {' '}
                    <Button className="link" onClick={() => setTimezone(detected)}>
                      Use {detected}
                    </Button>
                  </>
                )}
              </FieldDescription>
            </Field>
            <Field>
              <FieldLabel>Quarantine retention (days)</FieldLabel>
              <Input inputMode="numeric" value={days} onValueChange={setDays} />
              <FieldDescription>Days before quarantined mail is cleared.</FieldDescription>
            </Field>
          </div>

          <Collapsible className="appQueueMore">
            <CollapsibleTrigger className="appQueueTrigger">
              <span>Cloudflare model overrides</span>
              <ChevronDown size={15} className="appQueueChevron" aria-hidden="true" />
            </CollapsibleTrigger>
            <CollapsiblePanel>
              <div className="advancedFields">
                {(
                  [
                    ['text', 'Writing and classifying'],
                    ['code', 'App builder'],
                    ['embedding', 'Knowledge search'],
                  ] as const
                )
                  .filter(([key]) => provider === 'workers-ai' || key === 'embedding')
                  .map(([key, label]) => (
                    <Field key={key}>
                      <FieldLabel>{label}</FieldLabel>
                      <Input
                        value={models[key]}
                        onValueChange={(v) => setModels({ ...models, [key]: v })}
                        spellCheck={false}
                      />
                      {models[key] !== c.defaults[key] && (
                        <FieldDescription>Default: {c.defaults[key]}</FieldDescription>
                      )}
                    </Field>
                  ))}
              </div>
            </CollapsiblePanel>
          </Collapsible>

          <div>
            <Button type="submit" className="primary" disabled={busy}>
              {busy ? 'Saving…' : 'Save settings'}
            </Button>
          </div>
        </form>
      </section>

      <aside className="appDetailMain">
        {appsAvailable && (
          <section className="card">
            <div className="cardHead">
              <div>
                <h2>Program control</h2>
                <p className="hint">One-click workspace shutoff for all apps, Studio, and MCP app tools.</p>
              </div>
              <span className="appStatusBadge" data-tone="ok">
                Enabled
              </span>
            </div>
            <PowerappsSwitch enabled busy={busy} onChange={(on) => void toggleProgram(on)} />
          </section>
        )}

        <section className="card appAsideCard">
          <div className="cardHead">
            <div>
              <h2>
                <Server size={16} aria-hidden="true" /> Runtime bindings
              </h2>
              <p className="hint">Cloudflare Worker capabilities detected for this deployment.</p>
            </div>
          </div>
          <ul className="appsBindingsList">
            {runtimeChecks.map((item) => (
              <li key={item.label}>
                <div className="appsBindingMain">
                  <b>{item.label}</b>
                  <small>{item.detail}</small>
                </div>
                <span className="appStatusBadge" data-tone={item.ok ? 'ok' : 'warn'}>
                  {item.ok ? 'Ready' : 'Off'}
                </span>
              </li>
            ))}
          </ul>
        </section>
      </aside>
    </div>
  )
}

function AppsPage() {
  const overview = Route.useLoaderData()
  const { session } = Route.useRouteContext()
  const { tab } = Route.useSearch()
  const navigate = Route.useNavigate()
  const admin = session.admin
  const router = useRouter()

  const [paused, setPaused] = useState(overview.config.paused)
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'failing' | 'inactive'>('all')
  useEffect(() => setPaused(overview.config.paused), [overview])

  const shown: HubTab = !tab || (!admin && tab !== 'installed') ? 'installed' : tab
  const [activeTab, setActiveTab] = useState<HubTab>(shown)
  useEffect(() => setActiveTab(shown), [shown])

  const switchTab = (next: HubTab) => {
    setActiveTab(next)
    void navigate({ search: next === 'installed' ? {} : { tab: next }, replace: true })
  }

  const installed = new Set(overview.apps.map((a) => a.template).filter(Boolean))
  const gallery = overview.templates.filter((t) => !installed.has(t.id))
  const failingCount = overview.apps.filter((a) => a.lastError && a.failures > 0).length
  const activeProvider = overview.providers.find((p) => p.id === overview.config.provider)

  return (
    <div className="settingsPage appDetailPage">
      <header className="appTopBar">
        <div className="appTopBarInner">
          <div className="appTopLeft">
            <h1 className="appTopTitle">Apps</h1>
            <span
              className="appStatusBadge"
              data-tone={paused ? 'warn' : failingCount ? 'danger' : 'ok'}
            >
              {paused ? 'Paused' : failingCount ? `${failingCount} failing` : 'Running'}
            </span>
            {admin && activeProvider && (
              <Button
                className="appSoftTag linkTag appsProviderPill"
                onClick={() => switchTab('settings')}
                title="Change AI provider in Settings"
              >
                <Cpu size={12} aria-hidden="true" />
                {activeProvider.name}
              </Button>
            )}
          </div>
          <div className="appTopActions">
            {admin && overview.apps.length > 0 && (
              <Field className="appsPauseControl">
                <FieldLabel className="appsPauseLabel">{paused ? 'Paused' : 'Running'}</FieldLabel>
                <Switch
                  checked={!paused}
                  aria-label="Run all apps"
                  onCheckedChange={async (on) => {
                    setPaused(!on)
                    try {
                      await api('apps/config', { paused: !on })
                      toast(on ? 'Apps are running again' : 'All apps paused', { type: 'success' })
                      await router.invalidate()
                    } catch (e) {
                      setPaused(on)
                      toast((e as Error).message, { type: 'error' })
                    }
                  }}
                >
                  <SwitchThumb />
                </Switch>
              </Field>
            )}
            {admin && (
              <Link
                to="/apps/build"
                search={{}}
                className="button primary small"
                aria-label="Build an app"
                title="Build an app"
              >
                <Sparkles size={14} aria-hidden="true" />
                <span className="appActionLabel">Build an app</span>
              </Link>
            )}
          </div>
        </div>
      </header>

      <Tabs
        value={activeTab}
        onValueChange={(value) => value && switchTab(value as HubTab)}
        className="appDetailTabs"
      >
        <section className="appHeroBand">
          <div className="appHeroInner appsHubHeroInner">
            <p className="appsHubSub">
              {appsCopy.runtime}
              {overview.outside && overview.bindings.loader && (
                <>
                  {' '}
                  AI prompts route to <b>{overview.outside.host}</b> ({overview.outside.model}).
                </>
              )}
            </p>
            <TabsList aria-label="Apps workspace" className="appTabBar">
              <TabsTab value="installed">
                <TabsTabIcon>
                  <Blocks size={15} />
                </TabsTabIcon>
                Installed
                <span className="appTabCount">{overview.apps.length}</span>
              </TabsTab>
              {admin && (
                <TabsTab value="discover">
                  <TabsTabIcon>
                    <Compass size={15} />
                  </TabsTabIcon>
                  Discover
                  {gallery.length > 0 && <span className="appTabCount">{gallery.length}</span>}
                </TabsTab>
              )}
              {admin && (
                <TabsTab value="performance">
                  <TabsTabIcon>
                    <ActivityIcon size={15} />
                  </TabsTabIcon>
                  Performance
                  {overview.metrics.errors > 0 && (
                    <span className="appTabCount" data-tone="warn">
                      {overview.metrics.errors}
                    </span>
                  )}
                </TabsTab>
              )}
              {admin && (
                <TabsTab value="settings">
                  <TabsTabIcon>
                    <SlidersHorizontal size={15} />
                  </TabsTabIcon>
                  Settings
                </TabsTab>
              )}
            </TabsList>
          </div>
        </section>

        <div className="appDetailBody">
          <TabsPanel value="installed">
            <InstalledTab
              overview={overview}
              admin={admin}
              paused={paused}
              statusFilter={statusFilter}
              onStatusFilterChange={setStatusFilter}
              onSwitchTab={switchTab}
            />
          </TabsPanel>
          {admin && (
            <>
              <TabsPanel value="discover">
                <DiscoverTab overview={overview} gallery={gallery} onSwitchTab={switchTab} />
              </TabsPanel>
              <TabsPanel value="performance">
                <PerformanceTab overview={overview} />
              </TabsPanel>
              <TabsPanel value="settings">
                <WorkspaceSettingsTab overview={overview} appsAvailable={session.appsAvailable} />
              </TabsPanel>
            </>
          )}
        </div>
      </Tabs>
    </div>
  )
}
