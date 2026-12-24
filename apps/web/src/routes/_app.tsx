import {
  createFileRoute,
  Link,
  Outlet,
  redirect,
  useNavigate,
  useParams,
  useRouter,
  useRouterState,
} from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import {
  Blocks,
  House,
  Inbox as Inboxes,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  RotateCw,
  Settings2,
} from 'lucide-react'
import {
  useEffect,
  useState,
  useSyncExternalStore,
  type ComponentType,
} from 'react'
import clientEdition from '#edition/client'
import { api } from '../mail-api'
import type { Session } from '../model'
import { Brand, LogoMark } from '../ui/brand'
import { DomainIcon } from '../ui/domain-icon'
import { folders, groupByDomain, loadSession } from '../ui/data'
import { AppIcon } from '../ui/app-icon'
import { refreshPlaces, usePlaces } from '../ui/app-places'
import { refreshWidgets } from '../ui/app-widgets'
import { Floats } from '../ui/app-floats'
import { setCounts, unreadIn, useCounts, type Counts } from '../ui/counts'
import { Toasts } from '../ui/toast'
import { useUpdateCheck } from '../ui/update'
import { listen } from '../ui/live'
import { chimeForMail, readyChime } from '../ui/chime'
import { FilePreviews } from '../ui/file-preview'
import {
  applyPresenceNotice,
  clearPresence,
  registerPresenceSender,
} from '../ui/presence'
import { composeNew, useOpenDrafts } from '../ui/compose-store'
import { useAppHotkeys, useHotkey } from '@tanstack/react-hotkeys'
import { AppHotkeys } from '../ui/hotkeys'
import { Notifications } from '../ui/notifications'
import { AccountMenu } from '../ui/account-menu'
import { MailDialogs } from '../ui/mail-actions'
import { QuickActions, QuickActionsBar } from '../ui/quick-actions'
import { useOpenConversation } from '../ui/open-conversation'
import {
  searchField,
  setHelpOpen,
  ShortcutHelp,
  useShortcutOn,
} from '../ui/shortcuts'

// The editor is big and reading mail doesn't need it, so it loads once the
// inbox is up (see useIdleWork), or with the first draft if that's sooner.
let Dock: ComponentType<{ session: Session }> | undefined
const loadCompose = () =>
  import('../Compose').then((m) => {
    Dock = m.ComposeDock
  })

/**
 * The compose dock. Not `lazy`: React holds back what replaces a Suspense
 * fallback for 300 ms, even when the code is already here.
 */
function ComposeDock({ session }: { session: Session }) {
  const [, setLoaded] = useState(!!Dock)
  const drafts = useOpenDrafts()
  const waiting = !Dock && drafts.length > 0
  useEffect(() => {
    if (!waiting) return
    let live = true
    loadCompose().then(
      () => live && setLoaded(true),
      (e) =>
        live &&
        setLoaded(() => {
          throw e
        }),
    )
    return () => {
      live = false
    }
  }, [waiting])
  if (!drafts.length) return null
  if (Dock) return <Dock session={session} />
  if (drafts.every((d) => d.minimized)) return null
  return (
    <div className="dock">
      <section
        className="composeWindow"
        aria-label="New message"
        aria-busy="true"
      >
        <header className="composeBar">
          <h2>New message</h2>
        </header>
      </section>
    </div>
  )
}

export const Route = createFileRoute('/_app')({
  ssr: false,
  beforeLoad: async ({ location }) => {
    const session = await loadSession()
    if (!session)
      // A full load, so an edition can serve its own sign-in page there.
      throw redirect({
        to: '/login',
        search: { next: location.href },
        reloadDocument: true,
      })
    if (!session.apps && /^\/apps(\/|$)/.test(location.pathname))
      throw redirect({ to: '/mail/$folder', params: { folder: 'inbox' } })
    return { session }
  },
  pendingComponent: Splash,
  errorComponent: ({ error, reset }) => (
    <main className="splash">
      <LogoMark size={44} />
      <h1>powerbox didn’t open</h1>
      <p>
        {(error as Error).message || 'Check your connection, then try again.'}
      </p>
      <Button
        className="primary"
        onClick={() => {
          void loadSession(true)
          reset()
        }}
      >
        <RotateCw size={16} />
        Try again
      </Button>
    </main>
  ),
  component: () => (
    <AppHotkeys>
      <Shell />
    </AppHotkeys>
  ),
})

/** Shortcuts that work everywhere in the app. */
function useGlobalShortcuts(startCompose: () => void, scope?: string) {
  const keys = useAppHotkeys()
  const navigate = useNavigate()
  const go = (folder: string) => () =>
    void navigate({
      to: '/mail/$folder',
      params: { folder },
      search: scope ? { in: scope } : {},
    })
  useHotkey(keys['app.compose'], startCompose, {
    enabled: useShortcutOn('app.compose'),
  })
  useHotkey(
    keys['app.search'],
    () => {
      if (searchField.current) {
        searchField.current.focus()
        searchField.current.select()
      } else void go('inbox')()
    },
    { enabled: useShortcutOn('app.search') },
  )
  useHotkey(keys['app.help'], () => setHelpOpen(true), {
    enabled: useShortcutOn('app.help'),
  })
  useHotkey(keys['go.inbox'], go('inbox'), {
    enabled: useShortcutOn('go.inbox'),
  })
  useHotkey(keys['go.starred'], go('starred'), {
    enabled: useShortcutOn('go.starred'),
  })
  useHotkey(keys['go.sent'], go('sent'), { enabled: useShortcutOn('go.sent') })
  useHotkey(keys['go.drafts'], go('drafts'), {
    enabled: useShortcutOn('go.drafts'),
  })
  useHotkey(keys['go.scheduled'], go('scheduled'), {
    enabled: useShortcutOn('go.scheduled'),
  })
  useHotkey(keys['go.snoozed'], go('snoozed'), {
    enabled: useShortcutOn('go.snoozed'),
  })
  useHotkey(keys['go.trash'], go('trash'), {
    enabled: useShortcutOn('go.trash'),
  })
  useHotkey(keys['go.archive'], go('archive'), {
    enabled: useShortcutOn('go.archive'),
  })
  useHotkey(keys['go.outbox'], go('outbox'), {
    enabled: useShortcutOn('go.outbox'),
  })
  useHotkey(keys['go.settings'], () => void navigate({ to: '/settings' }), {
    enabled: useShortcutOn('go.settings'),
  })
}

function Splash() {
  // From the router, so the server's page and the browser's say the same.
  const path = useRouterState({ select: (s) => s.location.pathname })
  const what =
    path === '/home'
      ? 'Home'
      : path.startsWith('/settings')
        ? 'settings'
        : path.startsWith('/apps')
          ? 'your apps'
          : 'your inbox'
  return (
    <main className="splash" aria-busy="true">
      <LogoMark size={44} />
      <p role="status">Opening {what}…</p>
    </main>
  )
}

function useCountSync(apps: boolean) {
  const router = useRouter()
  useEffect(() => {
    let last = 0
    const fetchCounts = () => {
      if (Date.now() - last < 1500) return
      last = Date.now()
      api<Counts>('counts').then(setCounts, () => {})
      if (!apps) return
      void refreshPlaces()
      refreshWidgets()
    }
    fetchCounts()
    return router.subscribe('onResolved', fetchCounts)
  }, [router, apps])
}

/** Gets ahead on what's likely next, once what's on screen has loaded. */
function useIdleWork() {
  const router = useRouter()
  useEffect(
    () =>
      whenIdle(() => {
        void loadCompose().catch(() => {})
        for (const f of folders)
          void router
            .preloadRoute({ to: '/mail/$folder', params: { folder: f.key } })
            .catch(() => {})
      }),
    [router],
  )
}

/** Runs `work` when the browser has nothing better to do. Returns a cancel. */
function whenIdle(work: () => void) {
  // Safari has no requestIdleCallback.
  if (typeof requestIdleCallback === 'undefined') {
    const timer = setTimeout(work, 600)
    return () => clearTimeout(timer)
  }
  const handle = requestIdleCallback(work, { timeout: 3000 })
  return () => cancelIdleCallback(handle)
}

function useLiveRefresh() {
  const router = useRouter()
  useEffect(() => {
    // New mail and changes from other tabs arrive over a live connection;
    // polling stands in while it's down. A change while the tab is hidden
    // waits until it's back in view.
    let connected = false
    let missed = false
    const refresh = () => {
      if (document.visibilityState !== 'visible') {
        missed = true
        return
      }
      missed = false
      void router.invalidate()
    }
    const live = listen(
      refresh,
      (value) => {
        connected = value
        if (!value) clearPresence()
      },
      applyPresenceNotice,
      () => void chimeForMail().catch(() => {}),
    )
    const stopChime = readyChime()
    registerPresenceSender((threadId, state) => live.presence(threadId, state))
    const timer = setInterval(() => !connected && refresh(), 45_000)
    const visible = () => {
      if (document.visibilityState !== 'visible') return
      live.wake()
      if (missed || !connected) refresh()
    }
    document.addEventListener('visibilitychange', visible)
    return () => {
      registerPresenceSender(null)
      clearPresence()
      live.stop()
      stopChime()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [router])
}

/* Sidebar: collapsed to the icon rail on wide screens by choice, and always
   between the phone and desktop breakpoints. */
const COLLAPSED = 'powerbox.sidebar.collapsed'
const TABLET = '(max-width: 1100px)'

function useSidebar() {
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(COLLAPSED) === '1'
    } catch {
      return false
    }
  })
  const tablet = useSyncExternalStore(
    (onChange) => {
      const query = matchMedia(TABLET)
      query.addEventListener('change', onChange)
      return () => query.removeEventListener('change', onChange)
    },
    () => matchMedia(TABLET).matches,
  )
  const toggle = () =>
    setCollapsed((c) => {
      try {
        localStorage.setItem(COLLAPSED, c ? '0' : '1')
      } catch {
        // Private mode: the choice lasts until reload.
      }
      return !c
    })
  return { collapsed, rail: collapsed || tablet, tablet, toggle }
}

function Shell() {
  const { session } = Route.useRouteContext()
  useCountSync(session.apps)
  useLiveRefresh()
  useIdleWork()
  useUpdateCheck()
  const sidebar = useSidebar()
  const keys = useAppHotkeys()
  const sidebarKey = keys['app.sidebar'].hotkey
  useHotkey(sidebarKey, sidebar.toggle, {
    enabled: useShortcutOn('app.sidebar') && !sidebar.tablet,
  })
  const sidebarLabel =
    (sidebar.collapsed ? 'Expand sidebar' : 'Collapse sidebar') +
    ` (${[sidebarKey].flat().join(' then ')})`
  const counts = useCounts()
  const { sidebar: pinned, home } = usePlaces()
  const conversation = useOpenConversation()
  const path = useRouterState({ select: (s) => s.location.pathname })
  // Home is there once someone put something on it.
  const hasHome = session.apps && (home.length > 0 || path === '/home')
  const scope = useRouterState({
    select: (s) => (s.location.search as { in?: string }).in,
  })
  const params = useParams({ strict: false }) as { folder?: string }
  const folder = params.folder ?? 'inbox'
  const composing = path.startsWith('/compose')
  const reading = /^\/mail\/[^/]+\/.+/.test(path)
  const from = scope && !scope.startsWith('@') ? scope : undefined
  const startCompose = () => void composeNew(session, { from })
  useGlobalShortcuts(startCompose, scope)
  const badge = (key: string) =>
    key === 'inbox'
      ? unreadIn(counts, scope)
      : key === 'outbox'
        ? counts.outbox
        : key === 'drafts'
          ? counts.drafts
          : key === 'quarantine'
            ? (counts.quarantine ?? 0)
            : key === 'scheduled'
              ? (counts.scheduled ?? 0)
              : 0
  const groups = groupByDomain(session)
  return (
    <div
      className="app"
      data-rail={sidebar.rail || undefined}
      data-composing={composing || undefined}
      data-reading={reading || undefined}
      data-settings={
        path.startsWith('/settings') ||
        path.startsWith('/apps') ||
        path.startsWith('/x/') ||
        path.startsWith('/authorize') ||
        undefined
      }
    >
      <aside className="sidebar">
        <div className="sidebarHead">
          <Link to="/" className="home" aria-label="Home">
            <Brand size={26} />
          </Link>
          {!sidebar.tablet && (
            <Button
              className="ghost icon sidebarToggle"
              aria-label={
                sidebar.collapsed ? 'Expand sidebar' : 'Collapse sidebar'
              }
              aria-keyshortcuts={[sidebarKey].flat().join(' ')}
              aria-expanded={!sidebar.collapsed}
              title={sidebarLabel}
              onClick={sidebar.toggle}
            >
              {sidebar.collapsed ? (
                <PanelLeftOpen size={18} />
              ) : (
                <PanelLeftClose size={18} />
              )}
            </Button>
          )}
        </div>
        {/* Compose stays in view. */}
        <div className="sidebarActions">
          <Button className="primary composeButton" onClick={startCompose}>
            <Pencil size={17} />
            <span>Compose</span>
          </Button>
        </div>
        {/* Only the middle scrolls; the logo, Compose and the account stay in place. */}
        <div className="sidebarScroll">
          <nav aria-label="Folders" className="folderNav">
            {hasHome && (
              <Link to="/home" className="navItem" title="Home">
                <House size={19} />
                <span>Home</span>
              </Link>
            )}
            {folders.map(({ key, name, Icon }) => (
              <Link
                key={key}
                to="/mail/$folder"
                params={{ folder: key }}
                search={{ in: scope }}
                activeOptions={{ includeSearch: false }}
                className="navItem"
                title={name}
              >
                <Icon size={19} />
                <span>{name}</span>
                {key === 'scheduled' && !!counts.scheduledFailed && (
                  <i className="attention" aria-label="Some weren’t sent" />
                )}
                {badge(key) > 0 && <em className="count">{badge(key)}</em>}
              </Link>
            ))}
          </nav>
          {session.apps && pinned.length > 0 && (
            <nav aria-label="Your apps" className="appNav">
              <p className="navHeading">Your apps</p>
              {pinned.map((a) => (
                <Link
                  key={a.id}
                  to="/apps/$app"
                  params={{ app: a.id }}
                  className="navItem"
                  title={a.name}
                >
                  <AppIcon app={a} size="small" />
                  <span>{a.name}</span>
                  {a.badge > 0 && (
                    <em className="count soft" data-tone={a.tone ?? undefined}>
                      {a.badge}
                    </em>
                  )}
                </Link>
              ))}
            </nav>
          )}
          <nav aria-label="Inboxes" className="inboxNav">
            <p className="navHeading">Inboxes</p>
            <Link
              to="/mail/$folder"
              params={{ folder }}
              search={{}}
              className="navItem"
              data-current={!scope || undefined}
            >
              <Inboxes size={18} />
              <span>All inboxes</span>
              {counts.inbox > 0 && (
                <em className="count soft">{counts.inbox}</em>
              )}
            </Link>
            {groups.map(({ domain, identities }) => {
              const n = unreadIn(counts, '@' + domain.name)
              const attention =
                domain.receiving === 'action' || domain.sending === 'action'
              return (
                <div key={domain.name} className="inboxGroup">
                  <Link
                    to="/mail/$folder"
                    params={{ folder }}
                    search={{ in: '@' + domain.name }}
                    className="navItem"
                    data-current={scope === '@' + domain.name || undefined}
                    title={domain.name}
                  >
                    <DomainIcon domain={domain.name} />
                    <span>{domain.name}</span>
                    {attention && (
                      <i className="attention" aria-label="Setup needed" />
                    )}
                    {n > 0 && <em className="count soft">{n}</em>}
                  </Link>
                  {identities.length > 1 &&
                    identities.map((i) => {
                      const m = unreadIn(counts, i.address)
                      return (
                        <Link
                          key={i.address}
                          to="/mail/$folder"
                          params={{ folder }}
                          search={{ in: i.address }}
                          className="navItem sub"
                          data-current={scope === i.address || undefined}
                          title={i.address}
                        >
                          <span>{i.address.split('@')[0]}</span>
                          {m > 0 && <em className="count soft">{m}</em>}
                        </Link>
                      )
                    })}
                </div>
              )
            })}
            {session.admin && (
              <Link to="/settings/domains/new" className="navItem muted">
                <Plus size={18} />
                <span>Connect domain</span>
              </Link>
            )}
          </nav>
          {clientEdition.Sidebar && (
            <clientEdition.Sidebar rail={sidebar.rail} />
          )}
        </div>
        <div className="sidebarFoot">
          {session.apps && (
            <Link
              to="/apps"
              className="navItem"
              title="Apps"
              // One in the sidebar lights up its own item instead.
              activeOptions={{
                exact: pinned.some((a) => path === '/apps/' + a.id),
              }}
            >
              <Blocks size={19} />
              <span>Apps</span>
            </Link>
          )}
          {/* In the rail the avatar sits at the very bottom, under the rest. */}
          <div className="account">
            {(() => {
              const avatar = (
                <AccountMenu
                  key="avatar"
                  email={session.email}
                  rail={sidebar.rail}
                />
              )
              const rest = [
                <QuickActions key="quick" rail={sidebar.rail} />,
                clientEdition.AccountActions && (
                  <clientEdition.AccountActions
                    key="actions"
                    rail={sidebar.rail}
                  />
                ),
                session.apps && <Notifications key="bell" />,
              ]
              return sidebar.rail ? [...rest, avatar] : [avatar, ...rest]
            })()}
          </div>
        </div>
      </aside>
      <div className="stage">
        <Outlet />
      </div>
      <nav aria-label="Mailboxes" className="tabbar">
        {hasHome && (
          <Link to="/home" className="tab">
            <span className="tabIcon">
              <House size={21} />
            </span>
            <span>Home</span>
          </Link>
        )}
        {folders
          .filter(
            (f) =>
              ![
                'outbox',
                'scheduled',
                'starred',
                'quarantine',
                'snoozed',
                'trash',
                'archive',
              ].includes(f.key),
          )
          .map(({ key, name, Icon }) => (
            <Link
              key={key}
              to="/mail/$folder"
              params={{ folder: key }}
              search={{ in: scope }}
              activeOptions={{ includeSearch: false }}
              className="tab"
            >
              <span className="tabIcon">
                <Icon size={21} />
                {badge(key) > 0 && <em className="count">{badge(key)}</em>}
              </span>
              <span>{name}</span>
            </Link>
          ))}
        {clientEdition.Tab && <clientEdition.Tab />}
        {session.apps && (
          <Link to="/apps" className="tab">
            <span className="tabIcon">
              <Blocks size={21} />
            </span>
            <span>Apps</span>
          </Link>
        )}
        <Link to="/settings" className="tab">
          <span className="tabIcon">
            <Settings2 size={21} />
          </span>
          <span>Settings</span>
        </Link>
      </nav>
      <Button className="fab" aria-label="Compose" onClick={startCompose}>
        <Pencil size={22} />
      </Button>
      {session.apps && !composing && <Floats reading={reading} />}
      <ComposeDock session={session} />
      {clientEdition.Overlay && (
        <clientEdition.Overlay conversation={conversation} />
      )}
      <QuickActionsBar session={session} />
      <ShortcutHelp />
      <MailDialogs />
      <FilePreviews />
      <Toasts />
    </div>
  )
}
