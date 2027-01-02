import { createFileRoute, getRouteApi, useRouter } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogTitle,
} from '@ui-sdk/react/dialog'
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
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from '@ui-sdk/react/popover'
import {
  Archive,
  ArrowDown,
  ArrowLeft,
  Bell,
  BellOff,
  Blocks,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Clock,
  Ellipsis,
  File as FileIcon,
  FileArchive,
  FileImage,
  FileSpreadsheet,
  FileText,
  Forward,
  Inbox,
  Mail as MailIcon,
  Moon,
  Paperclip,
  Reply,
  ReplyAll,
  ShieldCheck,
  Star,
  Sun,
  Trash2,
  Undo2,
} from 'lucide-react'
import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import clientEdition from '#edition/client'
import { LIST_PAGE_SIZE, type Mail } from '../model'
import type { AppCommand, Card, Outcome } from '../apps-model'
import { CardView, LabelChips, NoteBanner, OutcomeList } from '../ui/app-cards'
import { usePlaces } from '../ui/app-places'
import { AppSide, useIsPhone, useWidth } from '../ui/app-side'
import { inScope, MessageApps, MessageCommands } from '../ui/message-apps'
import {
  attachmentsOf,
  fileSize,
  hue,
  initials,
  listedMessage,
  loadThread,
  longDate,
  relativeTime,
  shortDate,
  threadSubject,
} from '../ui/data'
import { openAtFirst, useArrivals } from '../ui/arrivals'
import { FileChip, type PreviewFile } from '../ui/file-preview'
import { OwnPicture, SenderAvatar } from '../ui/sender-avatar'
import { toast } from '../ui/toast'
import { api } from '../mail-api'
import { openDraft, useInlineDraft } from '../ui/compose-store'
import { InlineCompose } from '../Compose'
import { MessageFrame } from '../ui/message-frame'
import { prefetchMail } from '../ui/rendered-mail'
import { AddressWithIcon, addressesIn } from '../ui/domain-icon'
import {
  askSnooze,
  leavesFolder,
  MailMenuItems,
  messageSubject,
  snoozeChoices,
  useMailActions,
  whenLabel,
  type MailSubject,
} from '../ui/mail-actions'
import { useAppHotkeys, useHotkey } from '@tanstack/react-hotkeys'
import { useShortcutOn } from '../ui/shortcuts'
import { setOpenConversation } from '../ui/open-conversation'
import { announcePresence, useThreadPresence } from '../ui/presence'
import { AssigneeMenu, PresencePill, shortPerson } from '../ui/team'

const listRoute = getRouteApi('/_app/mail/$folder')

/**
 * Loads a conversation along with the messages it opens with, so their frames
 * don't start loading only once it's here. The one the list showed doesn't
 * even wait for the conversation.
 */
async function openThread(thread: string, folder: string) {
  const row = listedMessage(thread)
  if (row) prefetchMail(row)
  const page = await loadThread(thread, 0, folder)
  const open = openAtFirst(page.items)
  for (const m of page.items) if (open.has(m.id)) prefetchMail(m)
  return page
}

export const Route = createFileRoute('/_app/mail/$folder/$thread')({
  loader: ({ params }) => openThread(params.thread, params.folder),
  // The placeholder goes as soon as there's something to read.
  pendingMinMs: 0,
  // Reopening a conversation shows what it had and refreshes behind it, for
  // an hour rather than the router's default five minutes.
  gcTime: 60 * 60_000,
  pendingComponent: () => (
    <article className="reader" aria-busy="true">
      <div className="readerBody">
        <span className="skeleton title" />
        <span className="skeleton line" />
        <span className="skeleton line long" />
      </div>
    </article>
  ),
  component: ReaderRoute,
})

/** A fresh reader per conversation, so what's expanded starts over. */
function ReaderRoute() {
  const { thread } = Route.useParams()
  return <Reader key={thread} />
}

/** Delivery states worth a label; accepted and received mail needs none. */
const DELIVERY: Record<string, [string, 'warn' | 'info']> = {
  submitting: ['Sending…', 'info'],
  unconfirmed: ['Not confirmed', 'warn'],
}

const OUTGOING = ['sent', 'outbox']

function Reader() {
  const { folder, thread } = Route.useParams()
  const first = Route.useLoaderData()
  const { session } = Route.useRouteContext()
  const router = useRouter()
  const navigate = Route.useNavigate()
  const actions = useMailActions()
  // Where this conversation sits in the list it was opened from.
  const list = listRoute.useLoaderData()
  const listSearch = listRoute.useSearch()
  const position = list.items.findIndex((c) => c.thread_id === thread)
  const newer = position > 0 ? list.items[position - 1] : undefined
  const olderRow = position >= 0 ? list.items[position + 1] : undefined
  const openRow = (row: { thread_id: string } | undefined) =>
    row &&
    navigate({
      to: '/mail/$folder/$thread',
      params: { folder, thread: row.thread_id },
      search: listSearch,
    })
  const [older, setOlder] = useState<Mail[]>([])
  const [more, setMore] = useState(first.more)
  const [page, setPage] = useState(0)
  const [busy, setBusy] = useState(false)
  const [darkAdaptable, setDarkAdaptable] = useState<Set<string>>(
    () => new Set(),
  )
  const [lightMail, setLightMail] = useState<Set<string>>(() => new Set())
  const setAdaptable = useCallback((id: string, can: boolean) => {
    setDarkAdaptable((prev) => {
      if (prev.has(id) === can) return prev
      const next = new Set(prev)
      if (can) next.add(id)
      else next.delete(id)
      return next
    })
  }, [])
  const toggleLightMail = (id: string) =>
    setLightMail((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const [menu] = useState(() => createMenuController<MailSubject>())
  // A reload (after an action) refreshes the newest page; keep older ones.
  useEffect(() => {
    if (page === 0) setMore(first.more)
  }, [first])
  // New mail shifts the pages, so an older one can repeat what's shown.
  const recent = [
    ...new Map([...first.items, ...older].map((m) => [m.id, m])).values(),
  ]
  // How it started stays in view above the messages that aren't loaded yet.
  const start =
    first.start && !recent.some((m) => m.id === first.start!.id)
      ? first.start
      : null
  const messages = [...recent, ...(start ? [start] : [])].reverse()
  const hidden = more ? Math.max(0, first.total - messages.length) : 0
  const latest = first.items[0]
  const muted = first.muted
  const assignee = first.assignee ?? null
  const presence = useThreadPresence(thread, session.email)
  const loaded = Route.useMatch({ select: (m) => m.updatedAt })
  const arrivals = useArrivals(first.items, messages, session.email, loaded)
  const { expanded, setExpanded, toggle } = arrivals
  const inline = useInlineDraft(thread)
  const isReplying = !!inline
  useEffect(() => {
    const state = isReplying ? 'replying' : 'viewing'
    announcePresence(thread, state)
    const keepalive = setInterval(() => announcePresence(thread, state), 40_000)
    return () => {
      clearInterval(keepalive)
      announcePresence(thread, 'idle')
    }
  }, [thread, isReplying])
  // The message apps speak about: the one you last opened or clicked, or
  // else the newest one that's open.
  const [picked, setPicked] = useState<string | null>(null)
  const split = useRef<HTMLDivElement>(null)
  const width = useWidth(split)
  const phone = useIsPhone()
  const places = usePlaces()
  const [commands, setCommands] = useState<AppCommand[]>([])
  const [teachable, setTeachable] = useState<{ id: string; name: string }[]>([])
  const [result, setResult] = useState<{
    title: string
    cards: Card[]
    outcomes: Outcome[]
    error: string | null
  } | null>(null)
  const latestId = latest?.id
  const latestAddress = latest?.address
  const latestSubject = latest?.subject ?? ''
  const isStarred = messages.some((m) => m.starred)
  const followUpAt = first.followUpAt ?? null
  useEffect(() => {
    setOpenConversation(
      latestId
        ? {
            thread,
            folder,
            message: latestId,
            address: latestAddress ?? null,
            subject: latestSubject,
            starred: isStarred,
            muted,
            followUpAt,
          }
        : null,
    )
  }, [
    thread,
    folder,
    latestId,
    latestAddress,
    latestSubject,
    isStarred,
    muted,
    followUpAt,
  ])
  useEffect(() => () => setOpenConversation(null), [])
  // Message commands, offered on each open message whose address the app sees.
  useEffect(() => {
    if (!session.apps) return
    let live = true
    api<{ items: AppCommand[]; knowledge: { id: string; name: string }[] }>(
      'app/commands',
    ).then(
      (r) => {
        if (!live) return
        setCommands(r.items.filter((c) => c.context === 'message'))
        setTeachable(r.knowledge)
      },
      () => {},
    )
    return () => {
      live = false
    }
  }, [thread, session.apps])
  const runCommand = async (c: AppCommand, messageId: string) => {
    const out = await api<{
      cards: Card[]
      outcomes: Outcome[]
      error: string | null
    }>('app/command', { id: c.app, command: c.id, messageId }).catch(
      (e: Error) => ({ cards: [], outcomes: [], error: e.message }),
    )
    setResult({ title: c.label, ...out })
    await router.invalidate()
  }
  const labels = [...new Set(messages.flatMap((m) => m.labels ?? []))]
  // Names for addresses, from who wrote in this conversation.
  const mine = new Set(session.addresses.map((a) => a.toLowerCase()))
  const names = new Map<string, string>()
  for (const m of messages)
    if (m.sender_name) names.set(m.sender.toLowerCase(), m.sender_name)

  // Opening a conversation reads it, and so does new mail arriving while it's
  // open. A message already shown stays as you left it: marked unread, from
  // here or from its row in the list, it isn't read again behind your back.
  const shown = useRef({ thread, ids: new Set<string>() })
  useEffect(() => {
    if (shown.current.thread !== thread)
      shown.current = { thread, ids: new Set() }
    const seen = shown.current.ids
    const unread = first.items
      .filter((m) => m.unread && !seen.has(m.id))
      .map((m) => m.id)
    for (const m of first.items) seen.add(m.id)
    if (!unread.length) return
    void actions.perform(
      { action: 'read', ids: unread },
      messageSubject(first.items[0], thread, muted),
      { quiet: true },
    )
  }, [first])

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await action()
    } catch (e) {
      toast((e as Error).message, { type: 'error' })
    } finally {
      setBusy(false)
    }
  }
  const back = () =>
    navigate({ to: '/mail/$folder', params: { folder }, search: (s) => s })

  // Where the conversation is: the folder you opened it from, or (from
  // Starred or a search) where its newest message you received lives.
  const received = messages.filter((m) => !m.outgoing)
  const newestReceived = received[received.length - 1]
  const where = messages.some((m) => m.folder === folder)
    ? folder
    : ((newestReceived ?? latest)?.folder ?? folder)
  const replyTo =
    [...messages].reverse().find((m) => m.folder !== 'outbox') ?? latest
  const senders = new Set(received.map((m) => m.sender.toLowerCase()))
  const conversation: MailSubject = {
    target: { threads: [thread] },
    count: 1,
    scope: 'conversation',
    folder: where,
    unread: messages.some((m) => m.unread),
    starred: messages.some((m) => m.starred),
    muted,
    labels,
    sender:
      newestReceived && senders.size === 1
        ? {
            email: newestReceived.sender,
            name: newestReceived.sender_name || newestReceived.sender,
            blocked: !!newestReceived.blocked,
          }
        : undefined,
    message: replyTo?.id,
    original: replyTo,
    thread,
    inline: thread,
    outgoing: messages.every((m) => m.outgoing),
  }

  /** Runs a menu value; returns to the list when the conversation moved away. */
  const perform = (value: string, subject: MailSubject) =>
    run(async () => {
      const done = await actions.run(value, subject)
      if (
        done &&
        (done.action === 'unread' ||
          // A message leaving takes the conversation along when it was the only one.
          ((subject.scope === 'conversation' ||
            done.action === 'block' ||
            messages.length === 1) &&
            leavesFolder(done.action, subject.folder, done.input)))
      )
        await back()
    })

  const keys = useAppHotkeys()
  const reply = (mode: 'reply' | 'replyAll' | 'forward', m = replyTo) =>
    m && perform(mode, messageSubject(m, thread, muted))
  const on = (id: Parameters<typeof useShortcutOn>[0]) => useShortcutOn(id)
  const can = !busy && !!latest
  const replyable = !!replyTo && replyTo.folder !== 'outbox'
  const primaryValue =
    where === 'inbox' || where === 'snoozed'
      ? 'archive'
      : where === 'archive'
        ? 'inbox'
        : where === 'trash'
          ? 'restore'
          : where === 'quarantine'
            ? 'notspam'
            : null
  useHotkey(keys['mail.reply'], () => void reply('reply'), {
    enabled: on('mail.reply') && can && replyable,
  })
  useHotkey(keys['mail.replyAll'], () => void reply('replyAll'), {
    enabled: on('mail.replyAll') && can && replyable,
  })
  useHotkey(keys['mail.forward'], () => void reply('forward'), {
    enabled: on('mail.forward') && can && replyable,
  })
  useHotkey(
    keys['mail.archive'],
    () => void perform(primaryValue!, conversation),
    {
      enabled: on('mail.archive') && can && !!primaryValue,
    },
  )
  useHotkey(
    keys['mail.trash'],
    () => void perform(where === 'trash' ? 'delete' : 'trash', conversation),
    { enabled: on('mail.trash') && can && where !== 'outbox' },
  )
  useHotkey(
    keys['mail.star'],
    () => void perform(conversation.starred ? 'unstar' : 'star', conversation),
    { enabled: on('mail.star') && can },
  )
  useHotkey(keys['mail.unread'], () => void perform('unread', conversation), {
    enabled: on('mail.unread') && can,
  })
  useHotkey(
    keys['mail.spam'],
    () =>
      void perform(where === 'quarantine' ? 'notspam' : 'spam', conversation),
    { enabled: on('mail.spam') && can && !conversation.outgoing },
  )
  useHotkey(
    keys['mail.snooze'],
    () => void perform('snooze:pick', conversation),
    {
      enabled:
        on('mail.snooze') &&
        can &&
        ['inbox', 'archive', 'snoozed'].includes(where),
    },
  )
  useHotkey(
    keys['mail.mute'],
    () => void perform(muted ? 'unmute' : 'mute', conversation),
    { enabled: on('mail.mute') && can && where !== 'trash' },
  )
  if (!latest)
    return (
      <article className="reader">
        <div className="readerEmpty">
          <p>This conversation is no longer available.</p>
          <Button onClick={back}>Back to list</Button>
        </div>
      </article>
    )
  const snoozedUntil = messages.find(
    (m) => m.folder === 'snoozed',
  )?.snoozed_until
  const newestInbox = [...messages]
    .reverse()
    .find((m) => m.folder === 'inbox')
  const wokeAt =
    !snoozedUntil && where === 'inbox' ? (newestInbox?.woke_at ?? null) : null
  const wokeAgo = wokeAt ? relativeTime(wokeAt) : ''
  const allOpen = messages.every((m) => expanded.has(m.id))
  const inlineAfter =
    inline && messages.some((m) => m.id === inline.after) ? inline.after : null
  const focus =
    messages.find((m) => m.id === picked && expanded.has(m.id)) ??
    messages.findLast((m) => expanded.has(m.id)) ??
    latest
  // The first message that arrived out of sight, to jump to.
  const waiting = messages.filter((m) => arrivals.unmet.has(m.id))
  return (
    <div className="readerSplit" ref={split}>
    <article className="reader" ref={arrivals.reader}>
      <header className="readerBar">
        <Button
          aria-label="Back"
          className="ghost icon backButton"
          onClick={back}
        >
          <ArrowLeft size={20} />
        </Button>
        <div className="readerTools" role="toolbar" aria-label="Conversation">
          {primaryValue && (
            <Button
              className="ghost icon"
              aria-label={PRIMARY[primaryValue].label}
              title={PRIMARY[primaryValue].label}
              disabled={busy}
              onClick={() => void perform(primaryValue, conversation)}
            >
              {PRIMARY[primaryValue].icon}
            </Button>
          )}
          {where !== 'outbox' && (
            <Button
              className="ghost icon"
              aria-label={
                where === 'trash' ? 'Delete forever' : 'Move to Trash'
              }
              title={where === 'trash' ? 'Delete forever' : 'Move to Trash'}
              disabled={busy}
              onClick={() =>
                void perform(
                  where === 'trash' ? 'delete' : 'trash',
                  conversation,
                )
              }
            >
              <Trash2 size={19} />
            </Button>
          )}
          <Button
            className="ghost icon"
            aria-label="Mark as unread"
            title="Mark as unread"
            disabled={busy}
            onClick={() => void perform('unread', conversation)}
          >
            <MailIcon size={19} />
          </Button>
          {['inbox', 'archive', 'snoozed'].includes(where) && (
            <Menu
              onAction={(value) => void perform(String(value), conversation)}
            >
              <MenuTrigger
                className="button ghost icon"
                aria-label="Snooze"
                title="Snooze"
                disabled={busy}
              >
                <Clock size={19} />
              </MenuTrigger>
              <MenuContent className="menu" align="end">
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
          )}
          <Button
            className="ghost icon"
            aria-label={conversation.starred ? 'Remove star' : 'Star'}
            aria-pressed={conversation.starred}
            title={conversation.starred ? 'Remove star' : 'Star'}
            disabled={busy}
            onClick={() =>
              void perform(
                conversation.starred ? 'unstar' : 'star',
                conversation,
              )
            }
          >
            <Star
              size={19}
              fill={conversation.starred ? 'currentColor' : 'none'}
            />
          </Button>
          {teachable.length > 0 && (
            <Menu
              onAction={async (value) => {
                const app = String(value)
                await api('app/source', {
                  id: app,
                  kind: 'thread',
                  url: thread,
                })
                toast(
                  'Added to ' +
                    (teachable.find((t) => t.id === app)?.name ?? 'the app') +
                    '’s knowledge',
                  { type: 'success' },
                )
              }}
            >
              <MenuTrigger
                className="button ghost icon"
                aria-label="Teach an app"
                title="Teach an app"
              >
                <Blocks size={19} />
              </MenuTrigger>
              <MenuContent className="menu">
                <MenuGroup>
                  <MenuGroupLabel className="menuLabel">
                    Teach an app this conversation
                  </MenuGroupLabel>
                  {teachable.map((t) => (
                    <MenuItem key={t.id} value={t.id}>
                      <span className="menuText">{t.name}</span>
                    </MenuItem>
                  ))}
                </MenuGroup>
              </MenuContent>
            </Menu>
          )}
          {session.team &&
            (() => {
              const id = session.identities.find(
                (i) => i.address.toLowerCase() === latestAddress?.toLowerCase(),
              )
              return !(id?.kind === 'personal' && (id.memberCount ?? 0) <= 1)
            })() && (
            <AssigneeMenu
              assignee={assignee}
              myEmail={session.email}
              address={latestAddress}
              disabled={busy}
              onAssign={(email) =>
                void perform('assign:' + email, conversation)
              }
              onUnassign={() => void perform('unassign', conversation)}
            />
          )}
          <MenuTrigger
            controller={menu}
            payload={conversation}
            className="button ghost icon"
            aria-label="More actions"
            title="More actions"
            disabled={busy}
          >
            <Ellipsis size={19} />
          </MenuTrigger>
          {position >= 0 && (
            <span className="threadNav wideOnly">
              <span className="threadPosition">
                {(listSearch.page ?? 0) * LIST_PAGE_SIZE + position + 1} of{' '}
                {(listSearch.page ?? 0) * LIST_PAGE_SIZE + list.items.length}
                {list.more ? '+' : ''}
              </span>
              <Button
                className="ghost icon"
                aria-label="Newer conversation"
                title="Newer conversation (K)"
                disabled={!newer}
                onClick={() => void openRow(newer)}
              >
                <ChevronLeft size={19} />
              </Button>
              <Button
                className="ghost icon"
                aria-label="Older conversation"
                title="Older conversation (J)"
                disabled={!olderRow}
                onClick={() => void openRow(olderRow)}
              >
                <ChevronRight size={19} />
              </Button>
            </span>
          )}
        </div>
      </header>
      <div className="readerBody">
        <div className="readerHeading">
          <h1 className="readerSubject">
            {threadSubject(messages[0]?.subject || latest.subject) ||
              '(No subject)'}
          </h1>
          {muted && (
            <button
              type="button"
              className="chip mutedChip"
              title="New replies skip your inbox. Select to unmute."
              onClick={() => void perform('unmute', conversation)}
            >
              <BellOff size={13} /> Muted
            </button>
          )}
          {wokeAt && (
            <span
              className="pill snoozedPill"
              data-tone="warn"
              title={'Returned to inbox ' + longDate(wokeAt)}
            >
              <Clock size={12} aria-hidden="true" />
              Snoozed{wokeAgo ? ' · ' + wokeAgo : ''}
            </span>
          )}
          <PresencePill actors={presence.others} />
          {messages.length > 1 && (
            <Button
              className="ghost small expandAll"
              onClick={() =>
                setExpanded(
                  allOpen ? new Set() : new Set(messages.map((m) => m.id)),
                )
              }
            >
              {allOpen ? (
                <ChevronsDownUp size={15} />
              ) : (
                <ChevronsUpDown size={15} />
              )}
              {allOpen ? 'Collapse all' : 'Expand all'}
            </Button>
          )}
        </div>
        {labels.length > 0 && (
          <LabelChips
            labels={labels}
            onRemove={(label) =>
              void actions.perform(
                { action: 'unlabel', threads: [thread], label },
                conversation,
              )
            }
          />
        )}
        {where === 'quarantine' && (
          <div className="notice warn quarantineBar">
            <p>
              This conversation is in Quarantine. Don’t open links or
              attachments unless you trust the sender.
            </p>
            <Button
              className="small"
              disabled={busy}
              onClick={() => void perform('notspam', conversation)}
            >
              <ShieldCheck size={16} /> Release to Inbox
            </Button>
          </div>
        )}
        {where === 'trash' && (
          <div className="notice quarantineBar">
            <p>
              This conversation is in Trash. It’s deleted forever 30 days after
              it was moved there.
            </p>
            <Button
              className="small"
              disabled={busy}
              onClick={() => void perform('restore', conversation)}
            >
              <Undo2 size={16} /> Restore
            </Button>
          </div>
        )}
        {snoozedUntil && (
          <div className="notice quarantineBar">
            <p>
              <Clock size={15} aria-hidden="true" /> Snoozed until{' '}
              {whenLabel(snoozedUntil)}. It comes back to your inbox then, or
              when someone replies.
            </p>
            <Button
              className="small"
              disabled={busy}
              onClick={() => void perform('unsnooze', conversation)}
            >
              <Bell size={16} /> Unsnooze
            </Button>
          </div>
        )}
        {!snoozedUntil && followUpAt && (
          <div className="notice quarantineBar">
            <p>
              <Bell size={15} aria-hidden="true" /> Reminder set for{' '}
              {whenLabel(followUpAt)} if nobody replies.
            </p>
            <Button
              className="small"
              disabled={busy}
              onClick={() => void perform('unremind', conversation)}
            >
              <BellOff size={16} /> Cancel reminder
            </Button>
          </div>
        )}
        <div className="conversation">
          {messages.map((m) => {
            const files = attachmentsOf(m)
            const shown: PreviewFile[] = files.map((name, i) => {
              const href =
                '/api/attachment?' +
                new URLSearchParams({ id: m.id, index: String(i) })
              return {
                name,
                type:
                  m.files?.[i]?.name === name ? m.files[i]!.type : undefined,
                download: href,
                view: href + '&preview=1',
              }
            })
            const outgoing = !!m.outgoing || OUTGOING.includes(m.folder)
            const name = outgoing ? 'You' : m.sender_name || m.sender
            const subject = messageSubject(m, thread, muted)
            const open = expanded.has(m.id)
            const head = (
              <>
                {outgoing ? (
                  <span
                    className="avatar"
                    style={{ '--h': hue(m.sender) } as React.CSSProperties}
                  >
                    {initials(m.address)}
                    {/* The address's picture, or else its writer's. */}
                    <OwnPicture emails={[m.address, m.sent_by]} />
                  </span>
                ) : (
                  <SenderAvatar name={name} email={m.sender} />
                )}
                <div className="messageWho">
                  <b>
                    <span className="messageName">{name}</span>
                    {open && (
                      <span className="messageEmail">
                        {outgoing ? m.address : m.sender}
                      </span>
                    )}
                    {outgoing &&
                      m.sent_by &&
                      (open ||
                        m.sent_by.toLowerCase() !==
                          session.email.toLowerCase()) &&
                      m.sent_by.toLowerCase() !== m.address.toLowerCase() && (
                        <span className="sentBy" title={'Sent by ' + m.sent_by}>
                          Sent by{' '}
                          {m.sent_by.toLowerCase() ===
                          session.email.toLowerCase()
                            ? 'you'
                            : shortPerson(m.sent_by)}
                        </span>
                      )}
                    {arrivals.fresh.has(m.id) && (
                      <em className="pill newPill">New</em>
                    )}
                    {m.blocked && (
                      <em className="pill" data-tone="warn">
                        Blocked
                      </em>
                    )}
                  </b>
                  {open ? null : (
                    <span>
                      {m.body.replace(/\s+/g, ' ').trim().slice(0, 160)}
                    </span>
                  )}
                </div>
              </>
            )
            const more = (
              <MenuTrigger
                controller={menu}
                payload={subject}
                className="button ghost icon small"
                aria-label={'More actions for the message from ' + name}
                title="More"
              >
                <Ellipsis size={16} />
              </MenuTrigger>
            )
            return (
              <Fragment key={m.id}>
                {hidden > 0 && m.id === recent[recent.length - 1]?.id && (
                  <div className="olderMessages">
                    <Button
                      className="ghost small"
                      disabled={busy}
                      onClick={() =>
                        run(async () => {
                          const next = await loadThread(
                            thread,
                            page + 1,
                            folder,
                          )
                          arrivals.know(next.items)
                          setOlder((o) => [...o, ...next.items])
                          setMore(next.more)
                          setPage(page + 1)
                        })
                      }
                    >
                      {hidden === 1
                        ? '1 older message'
                        : hidden + ' older messages'}
                    </Button>
                  </div>
                )}
                <div
                  className="messageSlot"
                  data-message={m.id}
                  data-open={open || undefined}
                  data-new={arrivals.fresh.has(m.id) || undefined}
                  // Clicking into a new message, or a button on it, is seeing it.
                  onPointerDown={() => {
                    arrivals.settle(m.id)
                    setPicked(m.id)
                  }}
                >
                  {open ? (
                    <section className="message">
                      <MenuContextTrigger
                        controller={menu}
                        payload={subject}
                        render={<header className="messageHead" />}
                      >
                        <button
                          type="button"
                          className="messageToggle"
                          aria-expanded="true"
                          aria-label={'Collapse message from ' + name}
                          onClick={() => toggle(m.id)}
                        >
                          {head}
                        </button>
                        <time
                          dateTime={new Date(m.created_at).toISOString()}
                          title={longDate(m.created_at)}
                        >
                          {longDate(m.created_at)}
                          {relativeTime(m.created_at) && (
                            <span className="relativeTime">
                              ({relativeTime(m.created_at)})
                            </span>
                          )}
                          {DELIVERY[m.delivery] && (
                            <em
                              className="pill"
                              data-tone={DELIVERY[m.delivery]![1]}
                            >
                              {DELIVERY[m.delivery]![0]}
                            </em>
                          )}
                        </time>
                        <span className="messageTools">
                          {darkAdaptable.has(m.id) && (
                            <Button
                              className="ghost icon small"
                              aria-label={
                                lightMail.has(m.id)
                                  ? 'View in dark mode'
                                  : 'View in light mode'
                              }
                              title={
                                lightMail.has(m.id)
                                  ? 'View in dark mode'
                                  : 'View in light mode'
                              }
                              onClick={() => toggleLightMail(m.id)}
                            >
                              {lightMail.has(m.id) ? (
                                <Moon size={16} />
                              ) : (
                                <Sun size={16} />
                              )}
                            </Button>
                          )}
                          {m.folder !== 'outbox' && (
                            <Button
                              className="ghost icon small"
                              aria-label={'Reply to ' + name}
                              title="Reply"
                              disabled={busy}
                              onClick={() => void reply('reply', m)}
                            >
                              <Reply size={16} />
                            </Button>
                          )}
                          <MessageCommands
                            commands={commands.filter((c) =>
                              inScope(c.addresses, m.address),
                            )}
                            name={name}
                            disabled={busy}
                            onRun={(c) => void run(() => runCommand(c, m.id))}
                          />
                          {more}
                        </span>
                        <span className="headBreak" aria-hidden="true" />
                        <Recipients
                          message={m}
                          outgoing={outgoing}
                          name={name}
                          mine={mine}
                          names={names}
                        />
                      </MenuContextTrigger>
                      {m.notes?.map((n) => (
                        <NoteBanner
                          key={n.id}
                          note={n}
                          onDismiss={() =>
                            void run(async () => {
                              await api('note/dismiss', { id: n.id })
                              await router.invalidate()
                            })
                          }
                        />
                      ))}
                      <MessageFrame
                        message={m}
                        find={listSearch.q}
                        originalLight={lightMail.has(m.id)}
                        onDarkAdaptable={(can) => setAdaptable(m.id, can)}
                      />
                      {m.folder === 'outbox' &&
                        m.delivery === 'unconfirmed' && (
                          <div className="notice warn outboxActions">
                            <p>
                              Cloudflare didn’t confirm this send. Check Email
                              Sending → Activity in the Cloudflare dashboard to
                              see whether it went out.
                            </p>
                            <div>
                              <Button
                                className="small"
                                disabled={busy}
                                onClick={() =>
                                  run(async () => {
                                    await api('outbox', {
                                      id: m.id,
                                      action: 'sent',
                                    })
                                    toast('Marked as sent')
                                    await back()
                                    await router.invalidate()
                                  })
                                }
                              >
                                It was sent
                              </Button>
                              <Button
                                className="ghost small"
                                disabled={busy}
                                onClick={() =>
                                  run(async () => {
                                    const { draft } = await api<{
                                      draft: string
                                    }>('outbox', {
                                      id: m.id,
                                      action: 'draft',
                                    })
                                    openDraft(draft)
                                    toast(
                                      'Moved to Drafts. Sending it again may deliver it twice.',
                                    )
                                    await back()
                                    await router.invalidate()
                                  })
                                }
                              >
                                Move to Drafts
                              </Button>
                            </div>
                          </div>
                        )}
                      {files.length > 0 && (
                        <div
                          className="files"
                          role="list"
                          aria-label={
                            files.length === 1
                              ? '1 attachment'
                              : files.length + ' attachments'
                          }
                        >
                          {files.map((file, i) => {
                            // Details line up by position when the names agree.
                            const info =
                              m.files?.[i]?.name === file
                                ? m.files[i]
                                : undefined
                            const Icon = fileIcon(file, info?.type)
                            return (
                              <FileChip
                                key={file + i}
                                file={shown[i]!}
                                all={shown}
                              >
                                <Icon size={16} aria-hidden="true" />
                                <span className="fileName">{file}</span>
                                {!!info?.size && (
                                  <small className="fileSize">
                                    {fileSize(info.size)}
                                  </small>
                                )}
                              </FileChip>
                            )
                          })}
                        </div>
                      )}
                      {session.apps && <MessageApps message={m.id} cards={phone} version={loaded} />}
                    </section>
                  ) : (
                    <MenuContextTrigger
                      controller={menu}
                      payload={subject}
                      render={<section className="message folded" />}
                    >
                      <button
                        type="button"
                        className="messageToggle"
                        aria-expanded="false"
                        aria-label={'Expand message from ' + name}
                        onClick={() => {
                          setPicked(m.id)
                          toggle(m.id)
                        }}
                      >
                        {head}
                        {files.length > 0 && (
                          <Paperclip size={14} aria-label="Has attachments" />
                        )}
                        <time dateTime={new Date(m.created_at).toISOString()}>
                          {shortDate(m.created_at)}
                        </time>
                      </button>
                      {more}
                    </MenuContextTrigger>
                  )}
                  {inline && inlineAfter === m.id && (
                    <InlineCompose
                      key={inline.id}
                      id={inline.id}
                      session={session}
                    />
                  )}
                </div>
              </Fragment>
            )
          })}
        </div>
        {inline && !inlineAfter && (
          <InlineCompose key={inline.id} id={inline.id} session={session} />
        )}
      </div>
      <div
        className="arrived"
        role="status"
        data-raised={(replyable && !inline) || undefined}
      >
        {waiting[0] && (
          <Button
            className="primary small"
            onClick={() => arrivals.show(waiting[0]!.id)}
          >
            <ArrowDown size={15} />
            {waiting.length > 1
              ? waiting.length + ' new messages'
              : 'New message from ' +
                (waiting[0].outgoing
                  ? shortPerson(waiting[0].sent_by ?? waiting[0].address)
                  : waiting[0].sender_name || waiting[0].sender)}
          </Button>
        )}
      </div>
      <Menu
        controller={menu}
        onAction={(value) => {
          const subject = menu.getPayload()
          if (subject) void perform(String(value), subject)
        }}
      >
        <MenuContent<MailSubject> className="menu mailMenu" align="end">
          {(state) =>
            state.payload ? <MailMenuItems subject={state.payload} /> : null
          }
        </MenuContent>
      </Menu>
      <Dialog open={!!result} onOpenChange={(open) => !open && setResult(null)}>
        <DialogBackdrop className="backdrop" />
        <DialogContent className="dialog">
          <DialogTitle>{result?.title}</DialogTitle>
          {result?.error && <p className="error">{result.error}</p>}
          {result?.cards.map((c, i) => (
            <CardView key={i} card={c} />
          ))}
          {!!result?.outcomes.length && (
            <OutcomeList outcomes={result.outcomes} />
          )}
          <div className="dialogActions">
            <DialogClose className="primary">Done</DialogClose>
          </div>
        </DialogContent>
      </Dialog>
      {replyable && !inline && (
        <footer className="replyBar">
          <Button
            className="primary"
            disabled={busy}
            onClick={() => void reply('reply')}
          >
            <Reply size={17} />
            Reply
          </Button>
          <Button
            disabled={busy}
            aria-label="Reply all"
            onClick={() => void reply('replyAll')}
          >
            <ReplyAll size={17} />
            <span className="wideOnly">Reply all</span>
          </Button>
          <Button
            disabled={busy}
            aria-label="Forward"
            onClick={() => void reply('forward')}
          >
            <Forward size={17} />
            <span className="wideOnly">Forward</span>
          </Button>
        </footer>
      )}
    </article>
      {session.apps && !phone && places.side.length > 0 && (
        <AppSide
          message={focus.id}
          about={
            messages.length > 1
              ? (focus.outgoing || OUTGOING.includes(focus.folder)
                  ? 'Your message'
                  : 'From ' + (focus.sender_name || focus.sender)) +
                ', ' +
                shortDate(focus.created_at)
              : null
          }
          notes={focus.notes}
          version={loaded}
          within={split}
          width={width}
        />
      )}
    </div>
  )
}

const PRIMARY: Record<string, { label: string; icon: React.ReactNode }> = {
  archive: { label: 'Archive', icon: <Archive size={19} /> },
  inbox: { label: 'Move to Inbox', icon: <Inbox size={19} /> },
  restore: { label: 'Restore', icon: <Undo2 size={19} /> },
  notspam: { label: 'Not spam', icon: <ShieldCheck size={19} /> },
}

/** An icon for an attachment, by type or extension. */
function fileIcon(name: string, type = '') {
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  if (
    type.startsWith('image/') ||
    /^(?:png|jpe?g|gif|webp|heic|svg)$/.test(ext)
  )
    return FileImage
  if (
    /zip|compressed|tar|gzip/.test(type) ||
    /^(?:zip|rar|7z|gz|tgz)$/.test(ext)
  )
    return FileArchive
  if (/sheet|excel|csv/.test(type) || /^(?:xlsx?|csv|numbers|ods)$/.test(ext))
    return FileSpreadsheet
  if (
    /pdf|word|text|document/.test(type) ||
    /^(?:pdf|docx?|txt|rtf|pages|odt|md)$/.test(ext)
  )
    return FileText
  return FileIcon
}

/**
 * "to me, Priya +1" under a message's sender, opening the full From, To, Cc
 * and date. Uses the addresses the message was sent to when powerbox kept
 * them, else the recipient column.
 */
function Recipients({
  message: m,
  outgoing,
  name,
  mine,
  names,
}: {
  message: Mail
  outgoing: boolean
  name: string
  mine: Set<string>
  names: Map<string, string>
}) {
  const to = m.to?.length ? m.to : addressesIn(m.recipient)
  const cc = m.cc ?? []
  const label = (a: string) => {
    const lower = a.toLowerCase()
    if (mine.has(lower)) return 'me'
    const known = names.get(lower)
    return known ? known.split(/\s+/)[0] : lower.split('@')[0]
  }
  const everyone = [...new Set([...to, ...cc].map((a) => a.toLowerCase()))]
  // You first, then the rest in order.
  everyone.sort((a, b) => Number(mine.has(b)) - Number(mine.has(a)))
  const shown = everyone.slice(0, 2).map(label)
  const extra = everyone.length - shown.length
  const summary = everyone.length
    ? 'to ' + shown.join(', ') + (extra > 0 ? ' +' + extra : '')
    : 'to ' + (m.recipient || 'undisclosed recipients')
  const from = outgoing ? m.address : m.sender
  // Mail that reached you as Bcc, or through an alias, names where it landed.
  const delivered =
    !outgoing && !everyone.includes(m.address.toLowerCase()) ? m.address : null
  const person = (a: string) => (
    <span key={a} className="detailPerson">
      <AddressWithIcon address={a} />
      {mine.has(a.toLowerCase()) && <em>(you)</em>}
    </span>
  )
  return (
    <Popover>
      <PopoverTrigger className="recipients" aria-label={'Details: ' + summary}>
        <span>{summary}</span>
        <ChevronDown size={14} aria-hidden="true" />
      </PopoverTrigger>
      <PopoverContent
        className="menu messageDetails"
        align="start"
        sideOffset={6}
      >
        <PopoverTitle className="visuallyHidden">Message details</PopoverTitle>
        <dl>
          <dt>From</dt>
          <dd>
            {name !== from && name !== 'You' && <b>{name}</b>}
            {person(from)}
          </dd>
          {m.sent_by && (
            <>
              <dt>Sent by</dt>
              <dd>{m.sent_by}</dd>
            </>
          )}
          <dt>To</dt>
          <dd>{to.length ? to.map(person) : m.recipient || '—'}</dd>
          {cc.length > 0 && (
            <>
              <dt>Cc</dt>
              <dd>{cc.map(person)}</dd>
            </>
          )}
          {delivered && (
            <>
              <dt>Delivered to</dt>
              <dd>{person(delivered)}</dd>
            </>
          )}
          <dt>Date</dt>
          <dd>{longDate(m.created_at)}</dd>
          <dt>Subject</dt>
          <dd>{m.subject || '(No subject)'}</dd>
        </dl>
      </PopoverContent>
    </Popover>
  )
}
