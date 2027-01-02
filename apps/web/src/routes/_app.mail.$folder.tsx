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
import { useAppHotkeys, useHotkey } from '@tanstack/react-hotkeys'
import { Button } from '@ui-sdk/react/button'
import { Checkbox, CheckboxIndicator } from '@ui-sdk/react/checkbox'
import { Input } from '@ui-sdk/react/input'
import {
  createMenuController,
  Menu,
  MenuContent,
  MenuContextTrigger,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from '@ui-sdk/react/menu'
import {
  Archive,
  BellOff,
  CalendarClock,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Ellipsis,
  FilePenLine,
  Inbox,
  Mail as MailIcon,
  MailOpen,
  Minus,
  Paperclip,
  Search,
  ShieldCheck,
  Star,
  Trash2,
  Undo2,
  UserCheck,
  X,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type {
  Conversation,
  DraftSummary,
  Folder,
  ScheduledSummary,
} from '../model'
import { oneAddress } from '../inbox-scope'
import { api } from '../mail-api'
import { openDraft } from '../ui/compose-store'
import { LogoMark } from '../ui/brand'
import { AppChips, RowLabels } from '../ui/app-cards'
import { DomainIcon } from '../ui/domain-icon'
import { ScopeMenu } from '../ui/scope'
import {
  counterpart,
  domainOf,
  folders,
  HELD_NAME,
  isFolder,
  isHeld,
  loadDrafts,
  loadMessages,
  loadScheduled,
  longDate,
  scopeLabel,
  shortDate,
} from '../ui/data'
import { HeldSwitch } from '../ui/held-switch'
import { SenderAvatar } from '../ui/sender-avatar'
import {
  askDelete,
  askSnooze,
  leavesFolder,
  MailMenuItems,
  refreshCounts,
  rowsSubject,
  snoozeChoices,
  useMailActions,
  whenLabel,
  type MailSubject,
} from '../ui/mail-actions'
import { searchField, useShortcutOn } from '../ui/shortcuts'
import { AssignFilterBar, shortPerson } from '../ui/team'
import { toast } from '../ui/toast'

type ListSearch = { q?: string; page?: number; in?: string }

export const Route = createFileRoute('/_app/mail/$folder')({
  validateSearch: (search: Record<string, unknown>): ListSearch => ({
    q: typeof search.q === 'string' && search.q ? search.q : undefined,
    page: Number(search.page) > 0 ? Math.floor(Number(search.page)) : undefined,
    in:
      typeof search.in === 'string' && search.in
        ? search.in.toLowerCase()
        : undefined,
  }),
  beforeLoad: ({ params }) => {
    if (!isFolder(params.folder))
      throw redirect({ to: '/mail/$folder', params: { folder: 'inbox' } })
  },
  loaderDeps: ({ search }) => ({
    q: search.q ?? '',
    page: search.page ?? 0,
    scope: search.in ?? '',
  }),
  loader: ({ params, deps, abortController }) =>
    params.folder === 'drafts'
      ? loadDrafts().then((d) => ({
          items: [] as Conversation[],
          more: false,
          folder: 'drafts',
          drafts: d.items as (DraftSummary | ScheduledSummary)[],
        }))
      : params.folder === 'scheduled'
        ? loadScheduled().then((drafts) => ({
            items: [] as Conversation[],
            more: false,
            folder: 'scheduled',
            drafts: drafts as (DraftSummary | ScheduledSummary)[],
          }))
        : loadMessages(
            params.folder as Folder,
            deps.q,
            deps.page,
            deps.scope,
            abortController.signal,
          ).then((m) => ({
            ...m,
            drafts: [] as (DraftSummary | ScheduledSummary)[],
          })),
  // While searching, keep showing the previous results instead of a skeleton.
  pendingMs: 700,
  pendingComponent: ListSkeleton,
  component: MailList,
})

/** Folders whose rows are messages you're writing, which open in the composer. */
const holdsDrafts = (folder: string) =>
  folder === 'drafts' || folder === 'scheduled'

/** When a scheduled message goes out, or that it didn't. */
function ScheduleTime({ item }: { item: ScheduledSummary }) {
  if (item.state === 'failed')
    return <span className="scheduleTag failed">Not sent</span>
  return (
    <time
      className="scheduleTag"
      dateTime={new Date(item.sendAt).toISOString()}
    >
      {item.state === 'sending'
        ? 'Sending…'
        : item.retryAt
          ? 'Trying again ' + whenLabel(item.retryAt)
          : whenLabel(item.sendAt)}
    </time>
  )
}

const TIPS: [string, string][] = [
  ['from:', 'Sender name or address'],
  ['to:', 'Recipient'],
  ['subject:', 'Words in the subject'],
  ['"…"', 'Exact phrase'],
  ['-word', 'Leave out'],
  ['has:attachment', 'With files'],
  ['is:unread', 'Also read, starred, muted'],
  ['label:', 'A label you or an app added'],
  ['assigned:', 'me, unassigned, or email'],
  ['after:2026-01-31', 'Also before:'],
  ['newer_than:7d', 'd, w, m, y'],
  ['in:all', 'Every folder'],
]

/** Text with search matches (between \u0002 and \u0003) marked. */
function Marked({ text }: { text: string }) {
  const out: ReactNode[] = []
  let last = 0
  for (const m of text.matchAll(/\u0002([^\u0003]*)\u0003/g)) {
    out.push(text.slice(last, m.index), <mark key={m.index}>{m[1]}</mark>)
    last = m.index + m[0].length
  }
  out.push(text.slice(last))
  return <>{out}</>
}

function SearchBox({
  q,
  onSearch,
  onLeave,
}: {
  q: string
  onSearch: (q: string) => void
  onLeave: () => void
}) {
  const [value, setValue] = useState(q)
  const [focused, setFocused] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const committed = useRef(q)
  const loading = useRouterState({ select: (s) => s.isLoading })
  const { team } = Route.useRouteContext().session
  const commit = (next: string) => {
    const query = next.trim()
    if (query === committed.current) return
    committed.current = query
    onSearch(query)
  }
  // Results follow typing after a short pause; the server cancels nothing,
  // but the router aborts the request a newer query replaces.
  useEffect(() => {
    const timer = setTimeout(() => commit(value), 140)
    return () => clearTimeout(timer)
  }, [value])
  // Back/forward, or a link, changed the query: show it.
  useEffect(() => {
    if (q !== committed.current) {
      committed.current = q
      setValue(q)
    }
  }, [q])
  useEffect(() => {
    searchField.current = input.current
    return () => {
      if (searchField.current === input.current) searchField.current = null
    }
  }, [])
  useHotkey('Enter', () => commit(value), { target: input })
  useHotkey(
    'Escape',
    () => {
      if (value) {
        setValue('')
        commit('')
      } else input.current?.blur()
    },
    { target: input },
  )
  useHotkey('ArrowDown', onLeave, { target: input })
  const insert = (tip: string) => {
    const token = tip.startsWith('"') ? '""' : tip.replace(/\d.*$/, '')
    const next = (value ? value.trimEnd() + ' ' : '') + token
    setValue(next)
    requestAnimationFrame(() => {
      const el = input.current
      if (!el) return
      el.focus()
      const at = token === '""' ? next.length - 1 : next.length
      el.setSelectionRange(at, at)
    })
  }
  return (
    <div className="searchWrap">
      <label
        className="search"
        data-loading={(loading && !!value) || undefined}
      >
        <Search size={17} />
        <Input
          ref={input}
          type="search"
          aria-label="Search messages"
          placeholder="Search mail"
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="search"
          value={value}
          onValueChange={setValue}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
        />
        {value ? (
          <button
            type="button"
            className="clear"
            aria-label="Clear search"
            onClick={() => {
              setValue('')
              commit('')
              input.current?.focus()
            }}
          >
            <X size={15} />
          </button>
        ) : (
          <kbd className="searchKey" aria-hidden="true">
            /
          </kbd>
        )}
      </label>
      {focused && !value && (
        <div className="searchTips" role="note" aria-label="Search tips">
          {TIPS.filter(([tip]) => team || tip !== 'assigned:').map(
            ([tip, label]) => (
              <button
                key={tip}
                type="button"
                tabIndex={-1}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => insert(tip)}
              >
                <code>{tip}</code>
                <span>{label}</span>
              </button>
            ),
          )}
        </div>
      )}
    </div>
  )
}

/** "Ana, me" for a conversation; "To: …" for mail you sent. */
function peopleText(m: Conversation, folder: string) {
  if (
    folder === 'sent' ||
    folder === 'outbox' ||
    m.people.every((p) => p === '')
  )
    return 'To: ' + m.recipient
  const short = (p: string) =>
    p === '' ? 'me' : p.includes('@') ? p.split('@')[0] : p.split(/\s+/)[0]
  if (m.people.length === 1) return m.people[0] || 'me'
  const names = m.people.map(short)
  return (names.length > 3 ? [names[0], '…', ...names.slice(-2)] : names).join(
    ', ',
  )
}

/** The main move for a folder: E, and the first button on a row. */
function primaryAction(folder: string) {
  return folder === 'inbox' || folder === 'snoozed'
    ? ({ value: 'archive', label: 'Archive', Icon: Archive } as const)
    : folder === 'archive'
      ? ({ value: 'inbox', label: 'Move to Inbox', Icon: Inbox } as const)
      : folder === 'trash'
        ? ({ value: 'restore', label: 'Restore', Icon: Undo2 } as const)
        : folder === 'quarantine'
          ? ({
              value: 'notspam',
              label: 'Not spam',
              Icon: ShieldCheck,
            } as const)
          : null
}

/**
 * Keyboard control of the list: J/K move (opening the next conversation when
 * one is already open), O opens, U goes back, N/P page, X selects. With no
 * conversation open, E, #, S, Shift+I/U, !, B, M and R/A/F act on the
 * selection, or on the row under the cursor.
 */
function useListShortcuts({
  folder,
  items,
  drafts,
  thread,
  page,
  more,
  list,
  chosen,
  setChosen,
  perform,
}: {
  folder: string
  items: Conversation[]
  drafts: DraftSummary[]
  thread?: string
  page: number
  more: boolean
  list: React.RefObject<HTMLUListElement | null>
  chosen: Set<string>
  setChosen: (next: Set<string>) => void
  perform: (value: string, subject: MailSubject) => Promise<void>
}) {
  const keys = useAppHotkeys()
  const navigate = useNavigate({ from: Route.fullPath })
  const [cursor, setCursor] = useState(-1)
  const count = holdsDrafts(folder) ? drafts.length : items.length
  const current = thread
    ? items.findIndex((m) => m.thread_id === thread)
    : Math.min(cursor, count - 1)
  const rowAt = (i: number) =>
    list.current?.querySelectorAll<HTMLElement>('[data-row]')[i]
  const focusRow = (i: number) => {
    const row = rowAt(i)
    row?.focus({ preventScroll: true })
    // The sticky header covers the top of the list, so a row there isn't in
    // view until it's below the header, however tall that is just now.
    const pane = row?.closest<HTMLElement>('.listPane')
    const header = pane?.querySelector<HTMLElement>('.paneHeader')
    if (pane && header) pane.style.scrollPaddingTop = header.offsetHeight + 'px'
    row?.scrollIntoView({ block: 'nearest' })
    setCursor(i)
  }
  const openAt = (i: number) => {
    if (holdsDrafts(folder)) return drafts[i] && openDraft(drafts[i].id)
    const m = items[i]
    if (m)
      void navigate({
        to: '/mail/$folder/$thread',
        params: { folder, thread: m.thread_id },
        search: (s) => s,
      })
  }
  const move = (step: 1 | -1) => {
    if (!count) return
    const i = current < 0 ? (step > 0 ? 0 : count - 1) : current + step
    if (i < 0 || i >= count) return
    if (thread) openAt(i)
    focusRow(i)
  }
  const on = {
    next: useShortcutOn('list.next'),
    prev: useShortcutOn('list.prev'),
    open: useShortcutOn('list.open'),
    back: useShortcutOn('list.back'),
    older: useShortcutOn('list.olderPage'),
    newer: useShortcutOn('list.newerPage'),
    select: useShortcutOn('list.select'),
    selectAll: useShortcutOn('list.selectAll'),
    selectNone: useShortcutOn('list.selectNone'),
    archive: useShortcutOn('mail.archive'),
    trash: useShortcutOn('mail.trash'),
    star: useShortcutOn('mail.star'),
    read: useShortcutOn('mail.read'),
    unread: useShortcutOn('mail.unread'),
    spam: useShortcutOn('mail.spam'),
    snooze: useShortcutOn('mail.snooze'),
    mute: useShortcutOn('mail.mute'),
    reply: useShortcutOn('mail.reply'),
    replyAll: useShortcutOn('mail.replyAll'),
    forward: useShortcutOn('mail.forward'),
  }
  useHotkey(keys['list.next'], () => move(1), { enabled: on.next })
  useHotkey(keys['list.prev'], () => move(-1), { enabled: on.prev })
  useHotkey(keys['list.open'], () => openAt(current), {
    enabled: on.open && current >= 0,
  })
  useHotkey(
    keys['list.back'],
    () => {
      const at = current
      void navigate({
        to: '/mail/$folder',
        params: { folder },
        search: (s) => s,
      }).then(() => requestAnimationFrame(() => focusRow(Math.max(at, 0))))
    },
    { enabled: on.back && !!thread },
  )
  useHotkey(
    keys['list.olderPage'],
    () => void navigate({ search: (s) => ({ ...s, page: page + 1 }) }),
    { enabled: on.older && more },
  )
  useHotkey(
    keys['list.newerPage'],
    () =>
      void navigate({ search: (s) => ({ ...s, page: page - 1 || undefined }) }),
    { enabled: on.newer && page > 0 },
  )
  const mail = !holdsDrafts(folder)
  const row = current >= 0 ? items[current] : undefined
  useHotkey(
    keys['list.select'],
    () => {
      if (!row) return
      const next = new Set(chosen)
      if (next.has(row.thread_id)) next.delete(row.thread_id)
      else next.add(row.thread_id)
      setChosen(next)
    },
    { enabled: on.select && mail && !!row },
  )
  useHotkey(
    keys['list.selectAll'],
    () => setChosen(new Set(items.map((m) => m.thread_id))),
    { enabled: on.selectAll && mail && items.length > 0 },
  )
  useHotkey(keys['list.selectNone'], () => setChosen(new Set()), {
    enabled: on.selectNone && chosen.size > 0,
  })
  useHotkey('Escape', () => setChosen(new Set()), {
    enabled: chosen.size > 0,
  })
  // On the list itself (no conversation open), act on the selection or the row.
  const targets = chosen.size
    ? items.filter((m) => chosen.has(m.thread_id))
    : !thread && row
      ? [row]
      : []
  const subject = rowsSubject(targets, folder)
  const ready = mail && !thread && targets.length > 0
  const go = (value: string) => () => {
    const at = current
    void perform(value, subject).then(() =>
      requestAnimationFrame(() => at >= 0 && focusRow(Math.min(at, count - 2))),
    )
  }
  const primary = primaryAction(subject.folder)
  useHotkey(keys['mail.archive'], go(primary?.value ?? 'archive'), {
    enabled: on.archive && ready && !!primary,
  })
  useHotkey(
    keys['mail.trash'],
    go(subject.folder === 'trash' ? 'delete' : 'trash'),
    {
      enabled: on.trash && ready && subject.folder !== 'outbox',
    },
  )
  useHotkey(keys['mail.star'], go(subject.starred ? 'unstar' : 'star'), {
    enabled: on.star && ready,
  })
  useHotkey(keys['mail.read'], go('read'), { enabled: on.read && ready })
  useHotkey(keys['mail.unread'], go('unread'), { enabled: on.unread && ready })
  useHotkey(
    keys['mail.spam'],
    go(subject.folder === 'quarantine' ? 'notspam' : 'spam'),
    {
      enabled: on.spam && ready && !subject.outgoing,
    },
  )
  useHotkey(keys['mail.snooze'], go('snooze:pick'), {
    enabled:
      on.snooze &&
      ready &&
      ['inbox', 'archive', 'snoozed'].includes(subject.folder),
  })
  useHotkey(keys['mail.mute'], go(subject.muted ? 'unmute' : 'mute'), {
    enabled: on.mute && ready,
  })
  const single = ready && targets.length === 1 && !!subject.message
  useHotkey(keys['mail.reply'], go('reply'), { enabled: on.reply && single })
  useHotkey(keys['mail.replyAll'], go('replyAll'), {
    enabled: on.replyAll && single,
  })
  useHotkey(keys['mail.forward'], go('forward'), {
    enabled: on.forward && single,
  })
  /** Arrow keys, Home and End move between rows while focus is in the list. */
  const onKeyDown = (e: React.KeyboardEvent<HTMLUListElement>) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey)
      return
    if (!count) return
    const focused = [
      ...(list.current?.querySelectorAll('[data-row]') ?? []),
    ].findIndex((r) => r.closest('li')?.contains(e.target as Node))
    const at = focused >= 0 ? focused : current
    const to =
      e.key === 'ArrowDown'
        ? Math.min(at + 1, count - 1)
        : e.key === 'ArrowUp'
          ? Math.max(at - 1, 0)
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? count - 1
              : null
    if (to === null) return
    e.preventDefault()
    if (to === at) return
    if (thread) openAt(to)
    focusRow(to)
  }
  return {
    cursor: current,
    setCursor,
    onKeyDown,
    enter: () => focusRow(current >= 0 ? current : 0),
  }
}

type SwipeChoice = { value: string; label: string }
/** Right: the folder's main move, or read/unread where there is none. */
function swipeRight(m: Conversation): SwipeChoice {
  const primary = primaryAction(m.folder)
  if (primary) return { value: primary.value, label: primary.label }
  return m.unread
    ? { value: 'read', label: 'Mark as read' }
    : { value: 'unread', label: 'Mark as unread' }
}
/** Left: Trash, or Delete forever in Trash. Mail being sent can't go. */
function swipeLeft(m: Conversation): SwipeChoice | null {
  if (m.folder === 'outbox') return null
  return m.folder === 'trash'
    ? { value: 'delete', label: 'Delete forever' }
    : { value: 'trash', label: 'Trash' }
}

/**
 * Swiping a row on a touch screen: right for the folder's main move, left
 * for Trash, past a third of the row. One listener serves the whole list
 * and moves the row itself, so it follows the finger without re-rendering.
 * Mouse and pen are left alone; they have the row's buttons.
 */
function useRowSwipe(
  list: React.RefObject<HTMLUListElement | null>,
  items: Conversation[],
  run: (choice: SwipeChoice, m: Conversation) => Promise<void>,
) {
  const latest = useRef({ items, run })
  latest.current = { items, run }
  useEffect(() => {
    const ul = list.current
    if (!ul) return
    type Swipe = {
      li: HTMLElement
      row: HTMLElement
      m: Conversation
      pointer: number
      x: number
      y: number
      dx: number
      width: number
      active: boolean
    }
    let swipe: Swipe | null = null
    const clear = (s: Swipe) => {
      s.row.style.transform = ''
      s.row.style.transition = ''
      delete s.li.dataset.swipe
      delete s.li.dataset.swipeLabel
      s.li.removeAttribute('data-swipe-armed')
    }
    const down = (e: PointerEvent) => {
      if (e.pointerType !== 'touch' || !e.isPrimary) return
      const target = e.target as Element
      if (target.closest('.rowCheck, .rowActions')) return
      const row = target.closest<HTMLElement>('[data-row]')
      const li = row?.closest<HTMLElement>('.rowItem')
      if (!row || !li) return
      const index = [...ul.querySelectorAll('[data-row]')].indexOf(row)
      const m = latest.current.items[index]
      if (!m) return
      swipe = {
        li,
        row,
        m,
        pointer: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        dx: 0,
        width: row.offsetWidth,
        active: false,
      }
    }
    const move = (e: PointerEvent) => {
      const s = swipe
      if (!s || e.pointerId !== s.pointer) return
      const dx = e.clientX - s.x
      const dy = e.clientY - s.y
      if (!s.active) {
        // Scrolling the list wins; only a clearly sideways drag swipes.
        if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) {
          swipe = null
          return
        }
        if (Math.abs(dx) < 12 || Math.abs(dx) < Math.abs(dy) * 1.5) return
        s.active = true
        s.row.style.transition = 'none'
        try {
          s.row.setPointerCapture(e.pointerId)
        } catch {
          // Capture is a nicety; the swipe works without it.
        }
      }
      const choice = dx > 0 ? swipeRight(s.m) : swipeLeft(s.m)
      // Nothing that way: the row only gives a little.
      s.dx = choice ? dx : dx / 6
      s.row.style.transform = `translateX(${s.dx}px)`
      s.li.dataset.swipe = dx > 0 ? 'right' : 'left'
      s.li.dataset.swipeLabel = choice?.label ?? ''
      s.li.toggleAttribute(
        'data-swipe-armed',
        !!choice && Math.abs(s.dx) > s.width / 3,
      )
    }
    const up = async (e: PointerEvent) => {
      const s = swipe
      if (!s || e.pointerId !== s.pointer) return
      swipe = null
      if (!s.active) return
      // The lifted finger mustn't also open the conversation.
      const swallow = (c: Event) => {
        c.preventDefault()
        c.stopPropagation()
      }
      ul.addEventListener('click', swallow, { capture: true, once: true })
      setTimeout(() => ul.removeEventListener('click', swallow, true), 400)
      const choice = s.dx > 0 ? swipeRight(s.m) : swipeLeft(s.m)
      s.row.style.transition = 'transform 0.2s ease'
      if (e.type === 'pointerup' && choice && Math.abs(s.dx) > s.width / 3) {
        s.row.style.transform = `translateX(${Math.sign(s.dx) * s.width}px)`
        await latest.current.run(choice, s.m)
      }
      // Still here (it stayed in this folder, or a dialog was cancelled).
      s.row.style.transform = ''
      setTimeout(() => clear(s), 200)
    }
    ul.addEventListener('pointerdown', down)
    ul.addEventListener('pointermove', move)
    ul.addEventListener('pointerup', up)
    ul.addEventListener('pointercancel', up)
    return () => {
      ul.removeEventListener('pointerdown', down)
      ul.removeEventListener('pointermove', move)
      ul.removeEventListener('pointerup', up)
      ul.removeEventListener('pointercancel', up)
    }
  }, [list, items.length > 0])
}

function MailList() {
  const { folder } = Route.useParams()
  const search = Route.useSearch()
  const { items, more, drafts, folder: searched } = Route.useLoaderData()
  const { session } = Route.useRouteContext()
  const { thread } = useParams({ strict: false })
  const page = search.page ?? 0
  const name = folders.find((f) => f.key === folder)?.name ?? 'Mail'
  const unread = items.filter((m) => m.unread).length
  const manyAddresses = session.addresses.length > 1
  const list = useRef<HTMLUListElement>(null)
  const navigate = useNavigate({ from: Route.fullPath })
  const router = useRouter()
  const actions = useMailActions()
  const [menu] = useState(() => createMenuController<MailSubject>())
  const [snoozeMenu] = useState(() => createMenuController<MailSubject>())
  // Searching changes the list, not what's open beside it. Read when it runs:
  // the search box waits for a pause in typing, and you may have opened
  // another conversation since.
  const open = useRef(thread)
  open.current = thread
  const setQuery = (q: string, replace = true) => {
    const query = (prev: ListSearch) => ({
      ...prev,
      q: q || undefined,
      page: undefined,
    })
    void (open.current
      ? navigate({
          to: '/mail/$folder/$thread',
          params: { folder, thread: open.current },
          search: query,
          replace,
        })
      : navigate({ params: { folder }, search: query, replace }))
  }

  // Selection: conversations on this page, cleared when the page changes.
  const [chosen, setChosen] = useState<Set<string>>(() => new Set())
  const anchor = useRef<number | null>(null)
  const view =
    folder + '|' + (search.q ?? '') + '|' + (search.in ?? '') + '|' + page
  useEffect(() => {
    setChosen(new Set())
    anchor.current = null
  }, [view])
  useEffect(() => {
    // Rows that left the page (archived, moved) leave the selection.
    const here = new Set(items.map((m) => m.thread_id))
    setChosen((c) => {
      const next = new Set([...c].filter((t) => here.has(t)))
      return next.size === c.size ? c : next
    })
  }, [items])
  const selected = useMemo(
    () => items.filter((m) => chosen.has(m.thread_id)),
    [items, chosen],
  )
  const selection = rowsSubject(selected, folder)
  const toggle = (i: number, range: boolean) => {
    const m = items[i]
    if (!m) return
    const next = new Set(chosen)
    const on = !next.has(m.thread_id)
    if (range && anchor.current !== null) {
      const [a, b] = [anchor.current, i].sort((x, y) => x - y)
      for (const r of items.slice(a, b + 1))
        if (on) next.add(r.thread_id)
        else next.delete(r.thread_id)
    } else if (on) next.add(m.thread_id)
    else next.delete(m.thread_id)
    anchor.current = i
    setChosen(next)
  }

  /** Runs a menu value or shortcut; leaves an open conversation that moved away. */
  const perform = async (value: string, subject: MailSubject) => {
    const done = await actions.run(value, subject)
    if (!done) return
    const threads = 'threads' in subject.target ? subject.target.threads : []
    if (leavesFolder(done.action, subject.folder, done.input)) {
      setChosen((c) => new Set([...c].filter((t) => !threads.includes(t))))
      if (thread && threads.includes(thread))
        await navigate({
          to: '/mail/$folder',
          params: { folder },
          search: (s) => s,
        })
    }
  }
  const nav = useListShortcuts({
    folder,
    items,
    drafts,
    thread,
    page,
    more,
    list,
    chosen,
    setChosen,
    perform,
  })
  useRowSwipe(list, items, (choice, m) =>
    perform(choice.value, rowsSubject([m], folder)),
  )
  const everywhere = searched === 'all'
  const primary = primaryAction(selection.folder)
  const emptyTrash = async () => {
    // Only the inboxes on screen: the rest isn't in view to check.
    const scope = search.in
    const what =
      'everything in Trash' + (scope ? ' for ' + scopeLabel(scope) : '')
    if (!(await askDelete(what))) return
    try {
      const { changed } = await api<{ changed: number }>('trash/empty', {
        scope,
      })
      toast(
        changed === 1
          ? '1 message deleted forever'
          : `${changed} messages deleted forever`,
      )
      await router.invalidate()
      void refreshCounts()
    } catch (e) {
      toast((e as Error).message, { type: 'error' })
    }
  }
  const allChecked =
    chosen.size === 0
      ? false
      : chosen.size === items.length
        ? true
        : 'indeterminate'
  return (
    <div className="mailView">
      <section className="listPane" aria-label={name}>
        <header className="paneHeader">
          {chosen.size > 0 ? (
            <div
              className="bulkBar"
              role="toolbar"
              aria-label="Selected conversations"
            >
              <Checkbox
                checked={allChecked}
                aria-label={
                  allChecked === true
                    ? 'Clear selection'
                    : 'Select all on this page'
                }
                onCheckedChange={() =>
                  setChosen(
                    allChecked === true
                      ? new Set()
                      : new Set(items.map((m) => m.thread_id)),
                  )
                }
              >
                <CheckboxIndicator aria-hidden="true">
                  {(state) =>
                    state.indeterminate ? (
                      <Minus size={13} strokeWidth={3} />
                    ) : (
                      <Check size={13} strokeWidth={3} />
                    )
                  }
                </CheckboxIndicator>
              </Checkbox>
              <b className="bulkCount" aria-live="polite">
                {chosen.size} selected
              </b>
              <span className="grow" />
              {primary && (
                <Button
                  className="ghost icon"
                  aria-label={primary.label}
                  title={primary.label}
                  onClick={() => void perform(primary.value, selection)}
                >
                  <primary.Icon size={18} />
                </Button>
              )}
              {selection.folder !== 'outbox' && (
                <Button
                  className="ghost icon"
                  aria-label={
                    selection.folder === 'trash'
                      ? 'Delete forever'
                      : 'Move to Trash'
                  }
                  title={
                    selection.folder === 'trash'
                      ? 'Delete forever'
                      : 'Move to Trash'
                  }
                  onClick={() =>
                    void perform(
                      selection.folder === 'trash' ? 'delete' : 'trash',
                      selection,
                    )
                  }
                >
                  <Trash2 size={18} />
                </Button>
              )}
              <Button
                className="ghost icon"
                aria-label={
                  selection.unread ? 'Mark as read' : 'Mark as unread'
                }
                title={selection.unread ? 'Mark as read' : 'Mark as unread'}
                onClick={() =>
                  void perform(selection.unread ? 'read' : 'unread', selection)
                }
              >
                {selection.unread ? (
                  <MailOpen size={18} />
                ) : (
                  <MailIcon size={18} />
                )}
              </Button>
              {['inbox', 'archive', 'snoozed'].includes(selection.folder) && (
                <Button
                  className="ghost icon"
                  aria-label="Snooze"
                  title="Snooze"
                  onClick={async () => {
                    const until = await askSnooze()
                    if (until) void perform('snooze:' + until, selection)
                  }}
                >
                  <Clock size={18} />
                </Button>
              )}
              <MenuTrigger
                controller={menu}
                payload={selection}
                className="button ghost icon"
                aria-label="More actions"
                title="More actions"
              >
                <Ellipsis size={18} />
              </MenuTrigger>
              <Button
                className="ghost icon"
                aria-label="Clear selection"
                title="Clear selection"
                onClick={() => setChosen(new Set())}
              >
                <X size={18} />
              </Button>
            </div>
          ) : (
            <div className="paneTitle">
              <h1>{isHeld(folder) ? HELD_NAME : name}</h1>
              {folder === 'inbox' && unread > 0 && (
                <span className="pill">{unread} new</span>
              )}
              <ScopeMenu session={session} folder={folder} />
            </div>
          )}
          {isHeld(folder) && (
            <HeldSwitch folder={folder} scope={search.in} query={search.q} />
          )}
          {!holdsDrafts(folder) && (
            <SearchBox
              key={folder + (search.in ?? '')}
              q={search.q ?? ''}
              onSearch={setQuery}
              onLeave={nav.enter}
            />
          )}
          {!holdsDrafts(folder) &&
            session.team &&
            (folder === 'inbox' ||
              (search.q ?? '').toLowerCase().includes('assigned:')) && (
              <AssignFilterBar
                query={search.q ?? ''}
                onQueryChange={setQuery}
              />
            )}
          {search.q && !holdsDrafts(folder) && (
            <p className="searchSummary" aria-live="polite">
              {items.length
                ? `${more ? `${items.length}+` : items.length} ${items.length === 1 ? 'conversation' : 'conversations'}`
                : 'No results'}
              {everywhere ? ' in all folders' : ` in ${name}`}
              {!everywhere && (
                <button
                  type="button"
                  onClick={() => setQuery(search.q + ' in:all', false)}
                >
                  Search all folders
                </button>
              )}
            </p>
          )}
        </header>
        {folder === 'quarantine' && (
          <p className="notice quarantineNotice">
            Apps like Scam Shield put risky mail here instead of your inbox, and
            so does Report spam. Open a message to release it. Quarantined mail
            is deleted after the number of days set on the Apps page.
          </p>
        )}
        {folder === 'trash' && items.length > 0 && (
          <div className="notice quarantineNotice trashNotice">
            <p>
              Conversations in Trash are deleted forever after 30 days, and so
              is mail from senders you blocked.
            </p>
            <Button
              className="ghost small danger"
              onClick={() => void emptyTrash()}
            >
              Empty Trash now
            </Button>
          </div>
        )}
        {holdsDrafts(folder) ? (
          drafts.length ? (
            <ul className="messageList" ref={list} onKeyDown={nav.onKeyDown}>
              {drafts.map((d, i) => (
                <li key={d.id}>
                  <button
                    type="button"
                    className="row draftRow"
                    data-row=""
                    data-cursor={nav.cursor === i || undefined}
                    onFocus={() => nav.setCursor(i)}
                    onClick={() => openDraft(d.id)}
                  >
                    <span className="avatar draftAvatar">
                      {'sendAt' in d ? (
                        <CalendarClock size={17} />
                      ) : (
                        <FilePenLine size={17} />
                      )}
                    </span>
                    <span className="rowMain">
                      <span className="rowTop">
                        <b className="who">
                          <span className="whoNames">
                            {d.to ? 'To: ' + d.to : 'No recipients'}
                          </span>
                        </b>
                        {'sendAt' in d ? (
                          <ScheduleTime item={d} />
                        ) : (
                          <time dateTime={new Date(d.updatedAt).toISOString()}>
                            {shortDate(d.updatedAt)}
                          </time>
                        )}
                      </span>
                      <span className="subject">
                        {d.subject || '(No subject)'}
                      </span>
                      <span className="snippetLine">
                        {'error' in d && d.error ? (
                          <span className="snippet scheduleError">
                            {d.error}
                          </span>
                        ) : (
                          <span className="snippet">{d.snippet}</span>
                        )}
                        {manyAddresses && (
                          <span className="rowTags">
                            <Via address={d.from} />
                          </span>
                        )}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <div className="empty">
              <span className="emptyIcon">
                {folder === 'scheduled' ? (
                  <CalendarClock size={28} />
                ) : (
                  <FilePenLine size={28} />
                )}
              </span>
              <h2>
                {folder === 'scheduled' ? 'Nothing scheduled' : 'No drafts'}
              </h2>
              <p>
                {folder === 'scheduled'
                  ? 'Choose Send later, next to Send, and the message waits here until then.'
                  : 'Messages you start but don’t send are saved here.'}
              </p>
            </div>
          )
        ) : items.length ? (
          <ul
            className="messageList"
            ref={list}
            onKeyDown={nav.onKeyDown}
            data-selecting={chosen.size > 0 || undefined}
          >
            {items.map((m, i) => {
              const who = counterpart(m)
              const showVia = manyAddresses && !oneAddress(search.in)
              const checked = chosen.has(m.thread_id)
              const subject =
                checked && chosen.size > 1
                  ? selection
                  : rowsSubject([m], folder)
              const rowPrimary = primaryAction(m.folder)
              const people = peopleText(m, folder)
              return (
                <MenuContextTrigger
                  key={m.thread_id}
                  controller={menu}
                  payload={subject}
                  render={
                    <li
                      className="rowItem"
                      data-checked={checked || undefined}
                    />
                  }
                >
                  <Link
                    to="/mail/$folder/$thread"
                    params={{ folder, thread: m.thread_id }}
                    search={search}
                    className="row"
                    data-row=""
                    data-cursor={(!thread && nav.cursor === i) || undefined}
                    onFocus={() => nav.setCursor(i)}
                    data-unread={m.unread ? '' : undefined}
                    data-selected={thread === m.thread_id ? '' : undefined}
                  >
                    {!!m.unread && (
                      <span
                        className="unreadDot"
                        role="img"
                        aria-label="Unread"
                      />
                    )}
                    <SenderAvatar name={who.name} email={who.email} />
                    <span className="rowMain">
                      <span className="rowTop">
                        <b className="who">
                          <span className="whoNames">{people}</span>
                          {m.count > 1 && (
                            <span
                              className="threadCount"
                              aria-label={m.count + ' messages'}
                            >
                              {m.count}
                            </span>
                          )}
                        </b>
                        <span className="rowMarks">
                          {m.muted && <BellOff size={14} aria-label="Muted" />}
                          {m.files > 0 && (
                            <Paperclip
                              size={14}
                              aria-label={m.files + ' attachments'}
                            />
                          )}
                          {!!m.starred && (
                            <Star
                              size={14}
                              className="starred"
                              aria-label="Starred"
                            />
                          )}
                        </span>
                        <time
                          dateTime={new Date(m.created_at).toISOString()}
                          title={
                            folder === 'snoozed' ? 'Comes back' : undefined
                          }
                        >
                          {folder === 'snoozed' && m.snoozed_until ? (
                            <>
                              <Clock size={12} aria-hidden="true" />{' '}
                              {whenLabel(m.snoozed_until)}
                            </>
                          ) : (
                            shortDate(m.created_at)
                          )}
                        </time>
                      </span>
                      <span className="subject">
                        {m.hit_subject?.includes('\u0002') ? (
                          <Marked text={m.hit_subject} />
                        ) : (
                          m.subject || '(No subject)'
                        )}
                      </span>
                      <span className="snippetLine">
                        <span className="snippet">
                          {m.hit_body?.includes('\u0002') ? (
                            <Marked text={m.hit_body.replace(/\s+/g, ' ')} />
                          ) : (
                            m.body.replace(/\s+/g, ' ').trim()
                          )}
                        </span>
                        <span className="rowTags">
                          {everywhere ? (
                            <span className="via folderTag">{m.folder}</span>
                          ) : (
                            m.folder === 'archive' &&
                            folder !== 'archive' && (
                              <span className="via folderTag">Archived</span>
                            )
                          )}
                          {m.folder === 'inbox' && !!m.woke_at && (
                            <span
                              className="via snoozedTag"
                              title={'Snoozed · returned ' + longDate(m.woke_at)}
                            >
                              <Clock size={12} aria-hidden="true" />
                              <span>Snoozed</span>
                            </span>
                          )}
                          <RowLabels labels={m.labels ?? []} />
                          {session.team && m.assignee && (
                            <span
                              className="via assigneeTag"
                              title={'Assigned to ' + m.assignee}
                            >
                              <UserCheck size={12} aria-hidden="true" />
                              <span>
                                {m.assignee.toLowerCase() ===
                                session.email.toLowerCase()
                                  ? 'Me'
                                  : shortPerson(m.assignee)}
                              </span>
                            </span>
                          )}
                          {showVia && <Via address={m.address} />}
                        </span>
                      </span>
                      {/* On their own line, so the preview keeps its room. */}
                      {session.apps && !!m.chips?.length && (
                        <span className="rowChips">
                          <AppChips chips={m.chips} />
                        </span>
                      )}
                    </span>
                  </Link>
                  <span className="rowCheck">
                    <Checkbox
                      checked={checked}
                      aria-label={
                        'Select conversation: ' + (m.subject || people)
                      }
                      onCheckedChange={(_c, details) =>
                        toggle(
                          i,
                          !!(details.event as MouseEvent | undefined)?.shiftKey,
                        )
                      }
                    >
                      <CheckboxIndicator aria-hidden="true">
                        <Check size={13} strokeWidth={3} />
                      </CheckboxIndicator>
                    </Checkbox>
                  </span>
                  <span className="rowActions">
                    {rowPrimary && (
                      <Button
                        className="ghost icon small"
                        aria-label={rowPrimary.label}
                        title={rowPrimary.label}
                        onClick={() =>
                          void perform(
                            rowPrimary.value,
                            rowsSubject([m], folder),
                          )
                        }
                      >
                        <rowPrimary.Icon size={16} />
                      </Button>
                    )}
                    {m.folder !== 'outbox' && (
                      <Button
                        className="ghost icon small"
                        aria-label={
                          m.folder === 'trash'
                            ? 'Delete forever'
                            : 'Move to Trash'
                        }
                        title={
                          m.folder === 'trash'
                            ? 'Delete forever'
                            : 'Move to Trash'
                        }
                        onClick={() =>
                          void perform(
                            m.folder === 'trash' ? 'delete' : 'trash',
                            rowsSubject([m], folder),
                          )
                        }
                      >
                        <Trash2 size={16} />
                      </Button>
                    )}
                    <Button
                      className="ghost icon small"
                      aria-label={m.unread ? 'Mark as read' : 'Mark as unread'}
                      title={m.unread ? 'Mark as read' : 'Mark as unread'}
                      onClick={() =>
                        void perform(
                          m.unread ? 'read' : 'unread',
                          rowsSubject([m], folder),
                        )
                      }
                    >
                      {m.unread ? (
                        <MailOpen size={16} />
                      ) : (
                        <MailIcon size={16} />
                      )}
                    </Button>
                    {['inbox', 'archive', 'snoozed'].includes(m.folder) && (
                      <MenuTrigger
                        controller={snoozeMenu}
                        payload={subject}
                        className="button ghost icon small"
                        aria-label="Snooze"
                        title="Snooze"
                      >
                        <Clock size={16} />
                      </MenuTrigger>
                    )}
                    <MenuTrigger
                      controller={menu}
                      payload={subject}
                      className="button ghost icon small"
                      aria-label="More actions"
                      title="More actions"
                    >
                      <Ellipsis size={16} />
                    </MenuTrigger>
                  </span>
                </MenuContextTrigger>
              )
            })}
          </ul>
        ) : (
          <div className="empty">
            <span className="emptyIcon">
              <MailOpen size={28} />
            </span>
            <h2>
              {search.q
                ? 'No matching messages'
                : folder === 'inbox'
                  ? 'You’re all caught up'
                  : folder === 'trash'
                    ? 'Trash is empty'
                    : folder === 'snoozed'
                      ? 'Nothing snoozed'
                      : 'Nothing here yet'}
            </h2>
            <p>
              {search.q
                ? everywhere
                  ? 'Try fewer words, or check the spelling.'
                  : 'Try fewer words, or search all folders.'
                : folder === 'inbox' && !session.domains.length
                  ? session.admin
                    ? 'Connect a domain to start receiving mail.'
                    : 'Mail shows up here once an admin connects a domain.'
                  : folder === 'inbox' && !session.addresses.length
                    ? session.admin
                      ? 'Create your first address to start receiving mail.'
                      : 'Mail shows up here once an admin creates an address.'
                    : folder === 'snoozed'
                      ? 'Snooze a conversation to have it come back when you need it.'
                      : folder === 'trash'
                        ? 'Deleted conversations stay here for 30 days.'
                        : 'New messages will show up here.'}
            </p>
            {!session.admin ? null : folder === 'inbox' &&
              !session.domains.length ? (
              <Link to="/settings/domains/new" className="button primary">
                Connect a domain <ChevronRight size={16} />
              </Link>
            ) : (
              folder === 'inbox' &&
              !session.addresses.length && (
                <Link
                  to="/settings/domains/$domain"
                  params={{ domain: session.domains[0].name }}
                  className="button"
                >
                  Create an address <ChevronRight size={16} />
                </Link>
              )
            )}
          </div>
        )}
        {(page > 0 || more) && (
          <footer className="pager">
            <Link
              className="button ghost"
              disabled={page === 0}
              to="."
              search={{ ...search, page: page - 1 || undefined }}
            >
              <ChevronLeft size={16} /> Newer
            </Link>
            <span>Page {page + 1}</span>
            <Link
              className="button ghost"
              disabled={!more}
              to="."
              search={{ ...search, page: page + 1 }}
            >
              Older <ChevronRight size={16} />
            </Link>
          </footer>
        )}
        <Menu
          controller={menu}
          onAction={(value) => {
            const subject = menu.getPayload()
            if (subject) void perform(String(value), subject)
          }}
        >
          <MenuContent<MailSubject> className="menu mailMenu" align="start">
            {(state) =>
              state.payload ? <MailMenuItems subject={state.payload} /> : null
            }
          </MenuContent>
        </Menu>
        <Menu
          controller={snoozeMenu}
          onAction={(value) => {
            const subject = snoozeMenu.getPayload()
            if (subject) void perform(String(value), subject)
          }}
        >
          <MenuContent<MailSubject> className="menu" align="end">
            <MenuGroup>
              <MenuGroupLabel className="menuLabel">
                Snooze until
              </MenuGroupLabel>
              {snoozeChoices().map((c) => (
                <MenuItem key={c.label} value={'snooze:' + c.until}>
                  <span className="menuText">{c.label}</span>
                  <small className="menuHint">{whenLabel(c.until)}</small>
                </MenuItem>
              ))}
            </MenuGroup>
            <MenuSeparator />
            <MenuItem value="snooze:pick">
              <span className="menuText">Pick date & time…</span>
            </MenuItem>
          </MenuContent>
        </Menu>
      </section>
      <section className="readerPane">
        {thread ? (
          <Outlet />
        ) : (
          <div className="readerEmpty">
            <LogoMark size={56} />
            <p>Select a conversation to read</p>
          </div>
        )}
      </section>
    </div>
  )
}

function ListSkeleton() {
  return (
    <div className="mailView">
      <section className="listPane" aria-busy="true">
        <header className="paneHeader">
          <div className="paneTitle">
            <span className="skeleton title" />
          </div>
        </header>
        <ul className="messageList">
          {['a', 'b', 'c', 'd', 'e', 'f'].map((k) => (
            <li key={k} className="row skeletonRow">
              <span className="avatar skeleton" />
              <span className="rowMain">
                <span className="skeleton line short" />
                <span className="skeleton line" />
                <span className="skeleton line long" />
              </span>
            </li>
          ))}
        </ul>
      </section>
      <section className="readerPane" />
    </div>
  )
}

/** The address a conversation came in on, with its domain's favicon. */
function Via({ address }: { address: string }) {
  return (
    <span className="via viaAddress" title={address}>
      <DomainIcon domain={domainOf(address)} size={12} />
      <span>{address}</span>
    </span>
  )
}
