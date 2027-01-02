import { createFileRoute, Link, redirect } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import {
  ArrowUpRight,
  Blocks,
  Check,
  Clock,
  FileEdit,
  GripVertical,
  House,
  Inbox,
  Maximize2,
  Minimize2,
  PictureInPicture2,
  Plus,
  RefreshCcw,
  ShieldAlert,
  X,
} from 'lucide-react'
import { useMemo, useState } from 'react'
import type { AppWidget, HomeWidget } from '../apps-model'
import type { Session } from '../model'
import { AppIcon } from '../ui/app-icon'
import {
  arrangeHome,
  refreshPlaces,
  setOnHome,
  usePlaces,
  usePlacesKnown,
} from '../ui/app-places'
import { WidgetBody } from '../ui/app-widget'
import { reloadAllWidgets, widgetKey } from '../ui/app-widgets'
import { useCounts } from '../ui/counts'
import { float } from '../ui/float-store'
import { HomeCustomizeDialog, HomeLayoutMenu } from '../ui/home-customize'
import { toast } from '../ui/toast'
import { WidgetGrid, WidgetGridItem, WidgetHandle } from '../ui/widget-grid'

export const Route = createFileRoute('/_app/home')({
  beforeLoad: ({ context }) => {
    if (!context.session.apps)
      throw redirect({ to: '/mail/$folder', params: { folder: 'inbox' } })
  },
  component: HomePage,
})

const say = (e: Error) => toast(e.message, { type: 'error' })
const keyOf = (h: HomeWidget) => widgetKey(h.app, h.widget)

function firstName(session: Session) {
  const primary = session.identities.find(
    (i) => i.address === (session.primaryAddress || session.email),
  )
  const raw = primary?.display_name?.trim() || ''
  if (raw) return raw.split(/\s+/)[0]
  const local = session.email.split('@')[0] ?? ''
  return local ? local[0]!.toUpperCase() + local.slice(1) : ''
}

function greetingFor(hour: number) {
  if (hour < 12) return 'Good morning'
  if (hour < 18) return 'Good afternoon'
  return 'Good evening'
}

function HomePage() {
  const { session } = Route.useRouteContext()
  const { home, widgets, sidebar } = usePlaces()
  const known = usePlacesKnown()
  const counts = useCounts()
  const [editing, setEditing] = useState(false)
  const [customizing, setCustomizing] = useState(false)
  const [refreshing, setRefreshing] = useState(false)

  const find = (h: HomeWidget) =>
    widgets.find((w) => w.app === h.app && w.id === h.widget)
  const shown = home.flatMap((h) => {
    const widget = find(h)
    return widget ? [{ ...h, key: keyOf(h), info: widget }] : []
  })
  const byKey = new Map(shown.map((s) => [s.key, s]))
  const activeKeys = useMemo(() => new Set(byKey.keys()), [home, widgets])
  const rest = widgets.filter((w) => !byKey.has(widgetKey(w.app, w.id)))
  if (editing && known && !shown.length) setEditing(false)
  const arrange = editing && shown.length > 0

  const now = new Date()
  const name = firstName(session)
  const greeting = name ? `${greetingFor(now.getHours())}, ${name}` : greetingFor(now.getHours())
  const fullDate = now.toLocaleDateString([], {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  })

  const refreshAll = async () => {
    setRefreshing(true)
    try {
      await Promise.all([reloadAllWidgets(), refreshPlaces()])
    } finally {
      setRefreshing(false)
    }
  }

  const quarantineCount = counts.quarantine ?? 0
  const scheduledCount = counts.scheduled ?? 0
  const scheduledFailed = counts.scheduledFailed ?? 0
  const notifCount = counts.notifications ?? 0

  return (
    <div className="settingsPage homePage">
      <header className="appTopBar">
        <div className="appTopBarInner">
          <div className="appTopLeft">
            <h1 className="appTopTitle">Home</h1>
          </div>
          <div className="appTopActions">
            {shown.length > 0 && (
              <Button
                className="ghost icon small"
                aria-label="Refresh widgets"
                title="Refresh widgets"
                disabled={refreshing}
                onClick={() => void refreshAll()}
              >
                <RefreshCcw size={15} className={refreshing ? 'homeSpin' : undefined} />
              </Button>
            )}
            <HomeLayoutMenu
              editing={editing}
              canCustomize={widgets.length > 0}
              canArrange={shown.length > 0}
              onCustomize={() => setCustomizing(true)}
              onArrange={setEditing}
            />
          </div>
        </div>
      </header>

      <div className="homeBody">
        <section className="homeHero">
          <div className="homeHeroTop">
            <div className="homeGreeting">
              <h2>{greeting}</h2>
              <p className="hint">{fullDate}</p>
            </div>
            {sidebar.length > 0 && (
              <nav className="homePinnedRow" aria-label="Pinned apps">
                {sidebar.map((app) => (
                  <Link
                    key={app.id}
                    to="/apps/$app"
                    params={{ app: app.id }}
                    className="homePinnedChip"
                  >
                    <AppIcon app={app} size="small" />
                    <span>{app.name}</span>
                    {app.badge > 0 && (
                      <em className="homePinnedBadge" data-tone={app.tone ?? undefined}>
                        {app.badge}
                      </em>
                    )}
                  </Link>
                ))}
              </nav>
            )}
          </div>

          <div className="homePulseGrid">
            <Link to="/mail/$folder" params={{ folder: 'inbox' }} className="homePulseCard">
              <div className="homePulseHead">
                <span>Inbox</span>
                <Inbox size={15} aria-hidden="true" />
              </div>
              <strong>{counts.inbox.toLocaleString()}</strong>
              <small data-tone={counts.inbox > 0 ? 'accent' : undefined}>
                {counts.inbox === 1 ? '1 unread message' : counts.inbox > 0 ? `${counts.inbox.toLocaleString()} unread` : 'Inbox zero'}
              </small>
            </Link>

            <Link to="/mail/$folder" params={{ folder: 'drafts' }} className="homePulseCard">
              <div className="homePulseHead">
                <span>Drafts</span>
                <FileEdit size={15} aria-hidden="true" />
              </div>
              <strong>{counts.drafts.toLocaleString()}</strong>
              <small>{counts.drafts ? 'Ready to review' : 'No open drafts'}</small>
            </Link>

            {quarantineCount > 0 ? (
              <Link to="/mail/$folder" params={{ folder: 'quarantine' }} className="homePulseCard">
                <div className="homePulseHead">
                  <span>Quarantine</span>
                  <ShieldAlert size={15} aria-hidden="true" />
                </div>
                <strong>{quarantineCount.toLocaleString()}</strong>
                <small data-tone="warn">Held for safety</small>
              </Link>
            ) : (
              <Link to="/mail/$folder" params={{ folder: 'scheduled' }} className="homePulseCard">
                <div className="homePulseHead">
                  <span>Scheduled</span>
                  <Clock size={15} aria-hidden="true" />
                </div>
                <strong>{scheduledCount.toLocaleString()}</strong>
                <small data-tone={scheduledFailed > 0 ? 'warn' : undefined}>
                  {scheduledFailed > 0
                    ? `${scheduledFailed} failed to send`
                    : scheduledCount > 0
                      ? 'Queued to send'
                      : 'Nothing scheduled'}
                </small>
              </Link>
            )}

            <Link to="/apps" className="homePulseCard">
              <div className="homePulseHead">
                <span>Powerapps</span>
                <Blocks size={15} aria-hidden="true" />
              </div>
              <strong>{shown.length}</strong>
              <small data-tone={notifCount > 0 ? 'accent' : undefined}>
                {notifCount > 0
                  ? `${notifCount} new alert${notifCount === 1 ? '' : 's'}`
                  : `${widgets.length} widget${widgets.length === 1 ? '' : 's'} available`}
              </small>
            </Link>
          </div>
        </section>

        {!known ? (
          <div className="homeGrid" aria-busy="true">
            <div className="widget homeSkeleton" />
            <div className="widget homeSkeleton" />
            <span className="visuallyHidden">Loading widgets</span>
          </div>
        ) : !shown.length ? (
          <EmptyHome rest={rest} />
        ) : (
          <section className="homeBoardSection">
            {arrange && (
              <div className="homeArrangeBar" role="status">
                <span>
                  Drag handles to reorder, resize, or hide widgets.
                  <span className="notPhone"> Use Space + arrows with a keyboard.</span>
                </span>
                <div className="homeArrangeActions">
                  <Button className="ghost small" onClick={() => setCustomizing(true)}>
                    <Plus size={14} /> Add / hide
                  </Button>
                  <Button className="primary small" onClick={() => setEditing(false)}>
                    <Check size={14} /> Done
                  </Button>
                </div>
              </div>
            )}

            <WidgetGrid
              className="homeGrid"
              data-editing={arrange || undefined}
              value={shown.map((s) => s.key)}
              label={(key) => byKey.get(key)?.info.title}
              onValueChange={(order) =>
                void arrangeHome(
                  order.flatMap((key) => {
                    const s = byKey.get(key)
                    return s
                      ? [{ app: s.app, widget: s.widget, size: s.size }]
                      : []
                  }),
                ).catch(say)
              }
            >
              {({ order }) =>
                order.map((key) => {
                  const s = byKey.get(key)
                  if (!s) return null
                  return (
                    <WidgetGridItem
                      key={key}
                      value={key}
                      className="widget"
                      data-size={s.size}
                      aria-label={s.info.title}
                    >
                      <WidgetHead
                        info={s.info}
                        size={s.size}
                        editing={arrange}
                        itemKey={key}
                        onSize={() =>
                          void arrangeHome(
                            home.map((h) =>
                              keyOf(h) === key
                                ? {
                                    ...h,
                                    size: h.size === 'wide' ? 'small' : 'wide',
                                  }
                                : h,
                            ),
                          ).catch(say)
                        }
                      />
                      {/* While arranging, pointer presses stay on handles instead of firing widget commands. */}
                      <div className="widgetBody" inert={arrange}>
                        <WidgetBody
                          app={s.app}
                          widget={s.widget}
                          title={s.info.title}
                        />
                      </div>
                    </WidgetGridItem>
                  )
                })
              }
            </WidgetGrid>
          </section>
        )}
      </div>

      <HomeCustomizeDialog
        open={customizing}
        onOpenChange={setCustomizing}
        widgets={widgets}
        activeKeys={activeKeys}
        onToggle={(app, widget, on) => setOnHome(app, widget, on).catch(say)}
        footerLink={
          <Link to="/apps" search={{ tab: 'discover' }} className="link smallLink">
            Browse more apps
          </Link>
        }
      />
    </div>
  )
}

function WidgetHead({
  info,
  size,
  editing,
  itemKey,
  onSize,
}: {
  info: AppWidget
  size: 'small' | 'wide'
  editing: boolean
  itemKey: string
  onSize: () => void
}) {
  return (
    <header className="widgetHead">
      {editing && (
        <WidgetHandle
          value={itemKey}
          className="widgetGrip"
          aria-label={'Move ' + info.title}
        >
          <GripVertical size={16} />
        </WidgetHandle>
      )}
      <AppIcon
        app={{ id: info.app, icon: info.icon, gate: info.gate }}
        size="small"
      />
      <div className="widgetTitleGroup">
        <h2>
          <Link to="/apps/$app" params={{ app: info.app }} title={info.name}>
            {info.title}
          </Link>
        </h2>
        {info.name !== info.title && <span className="widgetAppName">{info.name}</span>}
      </div>
      <div className="widgetActions" data-visible={editing || undefined}>
        {editing ? (
          <>
            <Button
              className="ghost small widgetSize"
              aria-label={`Make ${info.title} ${size === 'wide' ? 'compact' : 'wide'}`}
              title={size === 'wide' ? 'Switch to compact' : 'Switch to wide'}
              onClick={onSize}
            >
              {size === 'wide' ? (
                <Minimize2 size={13} aria-hidden="true" />
              ) : (
                <Maximize2 size={13} aria-hidden="true" />
              )}
              <span>{size === 'wide' ? 'Compact' : 'Wide'}</span>
            </Button>
            <Button
              className="ghost icon small"
              aria-label={`Hide ${info.title} from Home`}
              title="Hide from Home"
              onClick={() => void setOnHome(info.app, info.id, false).catch(say)}
            >
              <X size={15} />
            </Button>
          </>
        ) : (
          <>
            <Link
              to="/apps/$app"
              params={{ app: info.app }}
              className="button ghost icon small"
              aria-label={`Open ${info.name}`}
              title={`Open ${info.name}`}
            >
              <ArrowUpRight size={15} aria-hidden="true" />
            </Link>
            <Button
              className="ghost icon small"
              aria-label={`Keep ${info.title} floating`}
              title="Keep floating"
              onClick={() => float(info.app, info.id)}
            >
              <PictureInPicture2 size={15} />
            </Button>
          </>
        )}
      </div>
    </header>
  )
}

function TrayItem({ widget: w }: { widget: AppWidget }) {
  const [busy, setBusy] = useState(false)
  return (
    <li>
      <AppIcon app={{ id: w.app, icon: w.icon, gate: w.gate }} />
      <span className="appRowMain">
        <b>{w.title}</b>
        {w.name !== w.title && <small>{w.name}</small>}
      </span>
      <Button
        className="small"
        disabled={busy}
        aria-label={`Add ${w.title} to Home`}
        onClick={() => {
          setBusy(true)
          setOnHome(w.app, w.id, true)
            .catch(say)
            .finally(() => setBusy(false))
        }}
      >
        <Plus size={14} /> Add
      </Button>
    </li>
  )
}

function EmptyHome({ rest }: { rest: AppWidget[] }) {
  return (
    <section className="card homeEmpty">
      <div className="appsEmpty">
        <span className="appsEmptyIcon">
          <House size={24} />
        </span>
        <b>Build your Home dashboard</b>
        <p className="hint">
          {rest.length
            ? 'Add app widgets below to track briefs, deals, to-dos, and receipts in one glance.'
            : 'Apps with widgets show up here. Install one from Apps to personalize your dashboard.'}
        </p>
      </div>
      {rest.length ? (
        <ul className="tray">
          {rest.map((w) => (
            <TrayItem key={widgetKey(w.app, w.id)} widget={w} />
          ))}
        </ul>
      ) : (
        <div className="homeEmptyMore">
          <Link to="/apps" className="button primary small">
            Browse apps
          </Link>
        </div>
      )}
    </section>
  )
}
