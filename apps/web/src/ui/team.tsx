import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuGroupLabel,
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
import { Check, Eye, PenLine, UserCheck, UserMinus, UserPlus } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api } from '../mail-api'
import type { PresenceActor } from './presence'

export type Teammate = {
  email: string
  name?: string
  role?: 'admin' | 'member'
}

let cachedTeam: Promise<Teammate[]> | null = null

export function loadTeammates(fallbackEmail: string, force = false): Promise<Teammate[]> {
  if (force || !cachedTeam) {
    cachedTeam = api<{ members?: Teammate[] }>('edition/team')
      .then((r) => (r.members?.length ? r.members : [{ email: fallbackEmail }]))
      .catch(() => [{ email: fallbackEmail }])
  }
  return cachedTeam
}

export function resetTeammatesCache() {
  cachedTeam = null
}

export function shortPerson(email: string, name?: string) {
  const cleanName = name?.trim()
  if (cleanName) return cleanName.split(/\s+/)[0] ?? cleanName
  const local = email.split('@')[0] ?? email
  return local || email
}

export function AssigneeMenu({
  assignee,
  myEmail,
  address,
  teammates: provided,
  disabled,
  onAssign,
  onUnassign,
}: {
  assignee: string | null | undefined
  myEmail: string
  address?: string
  teammates?: readonly Teammate[]
  disabled?: boolean
  onAssign: (email: string) => void | Promise<void>
  onUnassign: () => void | Promise<void>
}) {
  const [loaded, setLoaded] = useState<readonly Teammate[]>(
    () => provided ?? [{ email: myEmail }],
  )
  useEffect(() => {
    if (provided) {
      setLoaded(provided)
      return
    }
    let live = true
    void Promise.all([
      loadTeammates(myEmail),
      address
        ? api<{ members?: { userEmail: string }[] }>(
            'address/members?address=' + encodeURIComponent(address),
          )
            .then((r) => r.members ?? null)
            .catch(() => null)
        : Promise.resolve(null),
    ]).then(([list, addrMembers]) => {
      if (!live) return
      if (addrMembers && addrMembers.length > 0) {
        const allowed = new Set(
          addrMembers.map((m) => m.userEmail.toLowerCase()),
        )
        const filtered = list.filter(
          (m) => m.role === 'admin' || allowed.has(m.email.toLowerCase()),
        )
        setLoaded(filtered.length ? filtered : list)
      } else {
        setLoaded(list)
      }
    })
    return () => {
      live = false
    }
  }, [myEmail, address, provided])

  const roster = provided ?? loaded
  const normalizedAssignee = assignee?.trim().toLowerCase() || null
  const normalizedSelf = myEmail.trim().toLowerCase()
  const assignedMember = normalizedAssignee
    ? roster.find((m) => m.email.toLowerCase() === normalizedAssignee)
    : undefined
  const assignedLabel = normalizedAssignee
    ? normalizedAssignee === normalizedSelf
      ? 'Me'
      : shortPerson(normalizedAssignee, assignedMember?.name)
    : null

  const sorted = [...roster].sort((a, b) => {
    const aSelf = a.email.toLowerCase() === normalizedSelf ? 0 : 1
    const bSelf = b.email.toLowerCase() === normalizedSelf ? 0 : 1
    return aSelf - bSelf || a.email.localeCompare(b.email)
  })

  return (
    <Menu
      onAction={(value) => {
        const key = String(value)
        if (key === 'unassign') return onUnassign()
        if (key.startsWith('assign:')) return onAssign(key.slice(7))
      }}
    >
      <MenuTrigger
        className={assignedLabel ? 'button ghost small assignTrigger' : 'button ghost icon assignTrigger'}
        aria-label={assignedLabel ? `Assigned to ${assignedLabel}` : 'Assign conversation'}
        title={assignedLabel ? `Assigned to ${assignee}` : 'Assign conversation'}
        disabled={disabled}
      >
        {assignedLabel ? <UserCheck size={17} /> : <UserPlus size={19} />}
        {assignedLabel && <span>{assignedLabel}</span>}
      </MenuTrigger>
      <MenuContent className="menu" align="end">
        <MenuGroup>
          <MenuGroupLabel className="menuLabel">Assign to</MenuGroupLabel>
          {sorted.map((member) => {
            const email = member.email.toLowerCase()
            const isSelf = email === normalizedSelf
            const isCurrent = email === normalizedAssignee
            const label = isSelf
              ? 'Me'
              : member.name?.trim()
                ? member.name.trim()
                : email
            return (
              <MenuItem key={email} value={'assign:' + email} aria-label={label}>
                <MenuItemIcon>
                  {isCurrent ? <Check size={15} /> : <span />}
                </MenuItemIcon>
                <span className="menuText">{label}</span>
                {label !== email && (
                  <>
                    {' '}
                    <small className="menuHint">{email}</small>
                  </>
                )}
              </MenuItem>
            )
          })}
        </MenuGroup>
        {normalizedAssignee && (
          <>
            <MenuSeparator />
            <MenuItem value="unassign">
              <MenuItemIcon>
                <UserMinus size={15} />
              </MenuItemIcon>
              <span className="menuText">Unassign</span>
            </MenuItem>
          </>
        )}
      </MenuContent>
    </Menu>
  )
}

export function PresencePill({ actors }: { actors: readonly PresenceActor[] }) {
  if (!actors.length) return null
  const replying = actors.filter((a) => a.state === 'replying')
  const active = replying.length ? replying : actors
  const first = shortPerson(active[0]!.email, active[0]!.name)
  const extra = active.length > 1 ? ` +${active.length - 1}` : ''
  const verb = replying.length
    ? active.length > 1
      ? 'are replying…'
      : 'is replying…'
    : active.length > 1
      ? 'are viewing'
      : 'is viewing'

  return (
    <span
      className="pill presencePill"
      data-tone={replying.length ? 'warn' : 'info'}
      role="status"
      aria-live="polite"
    >
      {replying.length ? (
        <PenLine size={12} aria-hidden="true" />
      ) : (
        <Eye size={12} aria-hidden="true" />
      )}
      <span>
        {first}
        {extra} {verb}
      </span>
    </span>
  )
}

const ASSIGN_TOKEN_RE = /(?:^|\s)assigned:(me|unassigned)(?=\s|$)/i

export function assignFilterOf(query: string): 'all' | 'me' | 'unassigned' {
  const match = query.match(ASSIGN_TOKEN_RE)
  if (!match) return 'all'
  return match[1]!.toLowerCase() === 'me' ? 'me' : 'unassigned'
}

export function applyAssignFilter(query: string, filter: 'all' | 'me' | 'unassigned') {
  const stripped = query
    .replace(/(?:^|\s)assigned:\S+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (filter === 'all') return stripped
  return stripped ? `${stripped} assigned:${filter}` : `assigned:${filter}`
}

export function AssignFilterBar({
  query,
  onQueryChange,
}: {
  query: string
  onQueryChange: (nextQuery: string) => void
}) {
  const value = assignFilterOf(query)
  return (
    <SegmentedControl
      className="assignFilter"
      aria-label="Assignment filter"
      value={value}
      onValueChange={(next) => {
        if (next === 'all' || next === 'me' || next === 'unassigned') {
          onQueryChange(applyAssignFilter(query, next))
        }
      }}
    >
      <SegmentedControlIndicator />
      <SegmentedControlItem value="all">All</SegmentedControlItem>
      <SegmentedControlItem value="me">Assigned to me</SegmentedControlItem>
      <SegmentedControlItem value="unassigned">Unassigned</SegmentedControlItem>
    </SegmentedControl>
  )
}
