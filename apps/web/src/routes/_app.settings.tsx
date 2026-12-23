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
  CalendarClock,
  ChevronRight,
  Clock,
  ShieldAlert,
  Trash2,
  type LucideIcon,
} from 'lucide-react'
import type { ReactNode } from 'react'
import clientEdition from '#edition/client'
import { Notifications } from '../ui/notifications'
import { useCounts } from '../ui/counts'
import { editionSections, sectionOf, sections } from '../ui/settings-sections'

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
  const { quarantine = 0, scheduled = 0 } = useCounts()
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
            {sections
              .filter((s) => session.admin || !('admin' in s))
              .map((s) => (
                <SectionItem key={s.id} section={s} active={active === s.id} />
              ))}
          </ul>
          {editionSections.length > 0 && (
            <>
              <p className="settingsNavHeading">
                {clientEdition.settings?.heading}
              </p>
              <ul className="settingsNavGroup">
                {editionSections.map((s) => (
                  <SectionItem
                    key={s.id}
                    section={s}
                    active={active === s.id}
                  />
                ))}
              </ul>
            </>
          )}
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
                  params={{ folder: 'scheduled' }}
                  className="settingsNavItem"
                >
                  <NavItem
                    Icon={CalendarClock}
                    label="Scheduled"
                    extra={
                      scheduled > 0 && <em className="count">{scheduled}</em>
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

function SectionItem({
  section,
  active,
}: {
  section: { id: string; label: string; hint: string; Icon: LucideIcon }
  active: boolean
}) {
  return (
    <li>
      <Link
        to="/settings/$section"
        params={{ section: section.id }}
        className="settingsNavItem"
        data-active={active || undefined}
        aria-current={active ? 'page' : undefined}
      >
        <NavItem
          Icon={section.Icon}
          label={section.label}
          hint={section.hint}
        />
      </Link>
    </li>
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
