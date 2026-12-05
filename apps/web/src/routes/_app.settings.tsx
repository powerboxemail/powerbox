import {
  createFileRoute,
  Link,
  Outlet,
  useLocation,
  useRouteContext,
} from '@tanstack/react-router'
import {
  Archive,
  Blocks,
  ChevronRight,
  Clock,
  ShieldAlert,
  Trash2,
  type LucideIcon,
} from 'lucide-react'
import type { ReactNode } from 'react'
import { Notifications } from '../ui/apps'
import { useCounts } from '../ui/counts'
import { sectionOf, sections } from '../ui/settings'

export const Route = createFileRoute('/_app/settings')({
  component: SettingsLayout,
})

/**
 * Settings as a list of sections beside the one that's open. On a phone the
 * list is the whole page at /settings, and a section opens over it.
 */
function SettingsLayout() {
  const path = useLocation({ select: (l) => l.pathname })
  const home = path.replace(/\/$/, '') === '/settings'
  const active = sectionOf(path)
  const { quarantine = 0 } = useCounts()
  const { session } = useRouteContext({ from: '/_app' })
  return (
    <div className="settingsLayout" data-home={home || undefined}>
      <nav className="settingsNav" aria-label="Settings">
        <header className="paneHeader">
          <div className="paneTitle">
            <h1>Settings</h1>
            {/* Phones have no sidebar, so notifications live here too. */}
            {session.apps && (
              <span className="phoneOnly">
                <Notifications />
              </span>
            )}
          </div>
        </header>
        <div className="settingsNavBody">
          <ul className="settingsNavGroup">
            {sections.map((s) => (
              <li key={s.id}>
                <Link
                  to="/settings/$section"
                  params={{ section: s.id }}
                  className="settingsNavItem"
                  data-active={active === s.id || undefined}
                  aria-current={active === s.id ? 'page' : undefined}
                >
                  <NavItem Icon={s.Icon} label={s.label} hint={s.hint} />
                </Link>
              </li>
            ))}
          </ul>
          {session.apps && (
            <>
              <p className="settingsNavHeading">More</p>
              <ul className="settingsNavGroup">
                <li>
                  <Link to="/apps" className="settingsNavItem">
                    <NavItem
                      Icon={Blocks}
                      label="Apps"
                      hint="Add features to your mail"
                    />
                  </Link>
                </li>
              </ul>
            </>
          )}
          {/* Phones have no sidebar: the folders the tab bar leaves out. */}
          <div className="phoneOnly settingsNavPhone">
            <p className="settingsNavHeading">Mailboxes</p>
            <ul className="settingsNavGroup">
              <li>
                <Link
                  to="/mail/$folder"
                  params={{ folder: 'quarantine' }}
                  className="settingsNavItem"
                >
                  <NavItem
                    Icon={ShieldAlert}
                    label="Quarantine"
                    extra={
                      quarantine > 0 && <em className="count">{quarantine}</em>
                    }
                  />
                </Link>
              </li>
              <li>
                <Link
                  to="/mail/$folder"
                  params={{ folder: 'archive' }}
                  className="settingsNavItem"
                >
                  <NavItem Icon={Archive} label="Archive" />
                </Link>
              </li>
              <li>
                <Link
                  to="/mail/$folder"
                  params={{ folder: 'snoozed' }}
                  className="settingsNavItem"
                >
                  <NavItem Icon={Clock} label="Snoozed" />
                </Link>
              </li>
              <li>
                <Link
                  to="/mail/$folder"
                  params={{ folder: 'trash' }}
                  className="settingsNavItem"
                >
                  <NavItem Icon={Trash2} label="Trash" />
                </Link>
              </li>
            </ul>
          </div>
        </div>
      </nav>
      <div className="settingsMain">
        <Outlet />
      </div>
    </div>
  )
}

function NavItem({
  Icon,
  label,
  hint,
  extra,
}: {
  Icon: LucideIcon
  label: string
  hint?: string
  extra?: ReactNode
}) {
  return (
    <>
      <span className="settingsNavIcon">
        <Icon size={17} />
      </span>
      <span className="settingsNavText">
        <b>{label}</b>
        {hint && <small>{hint}</small>}
      </span>
      {extra}
      <ChevronRight size={16} className="settingsNavChevron" />
    </>
  )
}
