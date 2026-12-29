import { Link, useNavigate, useRouterState } from '@tanstack/react-router'
import {
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemIndicator,
  MenuSeparator,
  MenuTrigger,
} from '@ui-sdk/react/menu'
import { AtSign, Check, ChevronDown, Plus } from 'lucide-react'
import { useRef, useState } from 'react'
import { inScope, scopeParts, toggleScope } from '../inbox-scope'
import type { Session } from '../model'
import { unreadIn, useCounts } from './counts'
import { groupByDomain, scopeLabel } from './data'

/**
 * Picks the inboxes on screen: all, or any mix of domains and addresses. An
 * icon beside Compose, or, over the list, the name of what's chosen.
 */
export function ScopeMenu({
  session,
  folder,
  icon,
}: {
  session: Session
  folder: string
  icon?: boolean
}) {
  const navigate = useNavigate()
  const counts = useCounts()
  // Where the router is going, not what has loaded, so quick ticks add up.
  const scope = useRouterState({
    select: (s) => (s.location.search as { in?: string }).in,
  })
  const [open, setOpen] = useState(false)
  // Back undoes everything chosen while the menu was open, in one step.
  const changed = useRef(false)
  const domains = groupByDomain(session)
  const groups = domains.map(({ domain, identities }) => ({
    domain: domain.name,
    addresses: identities.map((i) => i.address),
  }))
  const personal = session.identities.filter((i) => i.kind === 'personal')
  const shared = session.identities.filter((i) => i.kind !== 'personal')
  const splitByKind =
    session.team && personal.length > 0 && shared.length > 0
  const attention = domains.some(({ domain }) => needsSetup(domain))
  const label = scopeLabel(scope)
  const show = (next?: string) => {
    void navigate({
      to: '/mail/$folder',
      params: { folder },
      search: (s: { q?: string }) => ({ q: s.q, in: next }),
      replace: changed.current,
    } as never)
    changed.current = true
  }
  const item = (
    value: string,
    name: string,
    sub = false,
    setup = false,
    readOnly = false,
  ) => {
    const unread = unreadIn(counts, value)
    return (
      <MenuCheckboxItem
        key={value}
        value={value}
        label={name}
        className={sub ? 'menuSub' : undefined}
        checked={
          !!scope &&
          (value.startsWith('@')
            ? scopeParts(scope).includes(value)
            : inScope(scope, value))
        }
        onCheckedChange={() => show(toggleScope(scope, value, groups))}
      >
        <Tick />
        <span className="menuText">
          {sub ? name : <b>{name}</b>}
          {readOnly && <small>read-only</small>}
        </span>
        {setup && <i className="attention" aria-label="Setup needed" />}
        {unread > 0 && <em className="menuCount">{unread}</em>}
      </MenuCheckboxItem>
    )
  }
  return (
    <Menu
      presentation="auto"
      open={open}
      onOpenChange={(next) => {
        if (next) changed.current = false
        setOpen(next)
      }}
    >
      <MenuTrigger
        className={icon ? 'button inboxPicker' : 'scopeTrigger'}
        data-filtered={!!scope || undefined}
        aria-label={
          'Inboxes: ' +
          label +
          (icon && attention ? '. A domain needs setup' : '')
        }
        title={
          'Inboxes: ' +
          (scopeParts(scope).map(scopeLabel).join(', ') || 'All inboxes')
        }
      >
        {icon ? <AtSign size={18} /> : <span>{label}</span>}
        <ChevronDown size={15} />
        {icon && attention && <i className="attention" />}
      </MenuTrigger>
      <MenuContent
        className="menu"
        finalFocus={icon || scope ? 'trigger' : visiblePicker}
      >
        <MenuCheckboxItem
          value="all"
          label="All inboxes"
          checked={!scope}
          closeOnSelect
          onCheckedChange={() => scope && show()}
        >
          <Tick />
          <span className="menuText">All inboxes</span>
          {counts.inbox > 0 && <em className="menuCount">{counts.inbox}</em>}
        </MenuCheckboxItem>
        {splitByKind ? (
          <>
            <MenuSeparator />
            <MenuGroup>
              <MenuGroupLabel className="menuLabel">
                My mailboxes
              </MenuGroupLabel>
              {personal.map((i) =>
                item(i.address, i.address, true, false, i.canSend === false),
              )}
            </MenuGroup>
            <MenuSeparator />
            <MenuGroup>
              <MenuGroupLabel className="menuLabel">
                Shared inboxes
              </MenuGroupLabel>
              {shared.map((i) =>
                item(i.address, i.address, true, false, i.canSend === false),
              )}
            </MenuGroup>
          </>
        ) : (
          domains.map(({ domain, identities }) => (
            <div key={domain.name} className="menuSection">
              <MenuSeparator />
              {item('@' + domain.name, domain.name, false, needsSetup(domain))}
              {identities.length > 1 &&
                identities.map((i) =>
                  item(
                    i.address,
                    i.address,
                    true,
                    false,
                    i.canSend === false,
                  ),
                )}
            </div>
          ))
        )}
        {session.admin && (
          <>
            <MenuSeparator />
            <MenuItem render={<Link to="/settings/domains/new" />}>
              <Plus size={18} />
              <span className="menuText">Connect domain</span>
            </MenuItem>
          </>
        )}
      </MenuContent>
    </Menu>
  )
}

// Beside a sidebar, the list's button goes away once all inboxes show.
const visiblePicker = () =>
  [
    ...document.querySelectorAll<HTMLElement>('.inboxPicker, .scopeTrigger'),
  ].find((el) => el.checkVisibility()) ?? null

const needsSetup = (domain: Session['domains'][number]) =>
  domain.receiving === 'action' || domain.sending === 'action'

const Tick = () => (
  <MenuItemIndicator keepMounted className="menuTick">
    <Check size={13} strokeWidth={3} />
  </MenuItemIndicator>
)
