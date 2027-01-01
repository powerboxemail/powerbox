import { getRouteApi, useRouter } from '@tanstack/react-router'
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '@ui-sdk/react/alert-dialog'
import { Button } from '@ui-sdk/react/button'
import { Checkbox, CheckboxIndicator } from '@ui-sdk/react/checkbox'
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@ui-sdk/react/dialog'
import { Field, FieldLabel } from '@ui-sdk/react/field'
import { Input } from '@ui-sdk/react/input'
import {
  MenuGroup,
  MenuItem,
  MenuItemIcon,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
} from '@ui-sdk/react/menu'
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from '@ui-sdk/react/segmented-control'
import {
  Archive,
  Ban,
  Bell,
  BellOff,
  CalendarClock,
  Check,
  ChevronRight,
  Clock,
  Code,
  Download,
  Forward,
  Inbox,
  MailOpen,
  Mail as MailIcon,
  Plus,
  Printer,
  Reply,
  ReplyAll,
  ShieldAlert,
  ShieldCheck,
  Star,
  StarOff,
  Tag,
  Trash2,
  Undo2,
} from 'lucide-react'
import {
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import type { Conversation, Mail } from '../model'
import { api } from '../mail-api'
import { compose, type ComposeMode } from './compose-store'
import { setCounts, type Counts } from './counts'
import { toast } from './toast'

/**
 * Everything you can do to mail, shared by the list (rows, the selection,
 * right-click) and the reader (the conversation, each message). Actions go
 * to /api/act, which answers with the requests that undo them; the toast's
 * Undo sends those back.
 */

export type Action =
  | 'read'
  | 'unread'
  | 'star'
  | 'unstar'
  | 'archive'
  | 'inbox'
  | 'trash'
  | 'restore'
  | 'delete'
  | 'spam'
  | 'notspam'
  | 'snooze'
  | 'unsnooze'
  | 'mute'
  | 'unmute'
  | 'label'
  | 'unlabel'
  | 'block'
  | 'unblock'
  | 'assign'
  | 'unassign'
  | 'remind'
  | 'unremind'
  | 'set'
export type ActInput = {
  action: Action
  threads?: string[]
  ids?: string[]
  until?: number
  label?: string
  pattern?: string
  existing?: boolean
  assignee?: string
  states?: unknown[]
}
type ActResult = { changed: number; undo: ActInput[] }

export const act = (input: ActInput) => api<ActResult>('act', input)
export const refreshCounts = () =>
  api<Counts>('counts').then(setCounts, () => {})

/** What a menu or shortcut acts on, and what it needs to know to offer the right items. */
export type MailSubject = {
  target: { threads: string[] } | { ids: string[] }
  /** Conversations (or messages) covered. */
  count: number
  /** 'conversation': archive, snooze, mute and labels apply. 'message': one message in a conversation. */
  scope: 'conversation' | 'message'
  /** The folder the items are in (or the list's folder, for a mix). */
  folder: string
  unread: boolean
  starred: boolean
  muted: boolean
  /** Labels every item has. */
  labels: string[]
  /** One sender you could block. */
  sender?: { email: string; name: string; blocked: boolean }
  /** The message to reply to or forward. */
  message?: string
  /** That message, so the reply can open before the server answers. */
  original?: Mail
  /** Received message whose source you can view. */
  source?: string
  /** The conversation, for Print. */
  thread?: string
  /** Replies open inline in this conversation. */
  inline?: string
  /** Only mail you sent. */
  outgoing: boolean
}

const appRoute = getRouteApi('/_app')

const OUTGOING = ['sent', 'outbox']

/** The subject for some rows of the list. */
export function rowsSubject(
  rows: Conversation[],
  listFolder: string,
): MailSubject {
  const one = rows.length === 1 ? rows[0] : null
  const same = rows.every((r) => r.folder === rows[0]?.folder)
  const outgoing = rows.every((r) => OUTGOING.includes(r.folder))
  return {
    target: { threads: rows.map((r) => r.thread_id) },
    count: rows.length,
    scope: 'conversation',
    folder: same && rows[0] ? rows[0].folder : listFolder,
    unread: rows.some((r) => r.unread),
    starred: rows.length > 0 && rows.every((r) => r.starred),
    muted: rows.length > 0 && rows.every((r) => r.muted),
    labels: rows.length
      ? rows[0].labels.filter((l) => rows.every((r) => r.labels.includes(l)))
      : [],
    sender:
      one && !OUTGOING.includes(one.folder)
        ? {
            email: one.sender,
            name: one.sender_name || one.sender,
            blocked: false,
          }
        : undefined,
    message: one?.folder === 'outbox' ? undefined : one?.id,
    original: one ?? undefined,
    thread: one?.thread_id,
    outgoing,
  }
}

/** The subject for one message in an open conversation. */
export function messageSubject(
  m: Mail,
  thread: string,
  muted: boolean,
): MailSubject {
  return {
    target: { ids: [m.id] },
    count: 1,
    scope: 'message',
    folder: m.folder,
    unread: !!m.unread,
    starred: !!m.starred,
    muted,
    labels: m.labels ?? [],
    sender: m.outgoing
      ? undefined
      : {
          email: m.sender,
          name: m.sender_name || m.sender,
          blocked: !!m.blocked,
        },
    message: m.folder === 'outbox' ? undefined : m.id,
    original: m,
    source: m.outgoing ? undefined : m.id,
    thread,
    inline: thread,
    outgoing: !!m.outgoing,
  }
}

/* Snooze times --------------------------------------------------------- */

const at = (base: Date, days: number, hour: number) => {
  const d = new Date(base)
  d.setDate(d.getDate() + days)
  d.setHours(hour, 0, 0, 0)
  return d.getTime()
}
/** Gmail-style choices: later today, tomorrow, this weekend, next week. */
export function snoozeChoices(now = new Date()) {
  const out: { label: string; until: number }[] = []
  if (now.getHours() < 17)
    out.push({ label: 'Later today', until: at(now, 0, 18) })
  out.push({ label: 'Tomorrow', until: at(now, 1, 8) })
  const day = now.getDay()
  if (day >= 1 && day <= 4)
    out.push({ label: 'This weekend', until: at(now, 6 - day, 8) })
  out.push({ label: 'Next week', until: at(now, (8 - day) % 7 || 7, 8) })
  return out
}
export function followUpChoices(now = new Date()) {
  const day = now.getDay()
  return [
    { label: 'Tomorrow', until: at(now, 1, 8) },
    { label: 'In 2 days', until: at(now, 2, 8) },
    { label: 'In 3 days', until: at(now, 3, 8) },
    { label: 'Next week', until: at(now, (8 - day) % 7 || 7, 8) },
  ]
}
const soon = new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  hour: 'numeric',
  minute: '2-digit',
})
const later = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})
export const whenLabel = (ms: number) =>
  ms - Date.now() < 6 * 86_400_000 ? soon.format(ms) : later.format(ms)

/* Dialogs ---------------------------------------------------------------- */

type Ask =
  | { kind: 'snooze'; done: (until: number | null) => void }
  | { kind: 'followUp'; at?: number; done: (until: number | null) => void }
  | { kind: 'label'; done: (label: string | null) => void }
  | {
      kind: 'block'
      sender: { email: string; name: string }
      done: (choice: { pattern: string; existing: boolean } | null) => void
    }
  | { kind: 'schedule'; at?: number; done: (at: number | null) => void }
  | { kind: 'delete'; noun: string; done: (sure: boolean) => void }

let asking: Ask | null = null
const askListeners = new Set<() => void>()
function setAsking(next: Ask | null) {
  asking = next
  for (const l of askListeners) l()
}
const cancel = (a: Ask) => (a.kind === 'delete' ? a.done(false) : a.done(null))
function ask<T>(make: (done: (value: T) => void) => Ask) {
  return new Promise<T>((resolve) => {
    if (asking) cancel(asking)
    const next = make((value) => {
      if (asking === next) setAsking(null)
      resolve(value)
    })
    setAsking(next)
  })
}
export const askSnooze = () =>
  ask<number | null>((done) => ({ kind: 'snooze', done }))
export const askFollowUp = (at?: number) =>
  ask<number | null>((done) => ({ kind: 'followUp', at, done }))
/** Asks when to send a message. `at` is the time it's set to now. */
export const askSchedule = (at?: number) =>
  ask<number | null>((done) => ({ kind: 'schedule', at, done }))
export const askLabel = () =>
  ask<string | null>((done) => ({ kind: 'label', done }))
export const askBlock = (sender: { email: string; name: string }) =>
  ask<{ pattern: string; existing: boolean } | null>((done) => ({
    kind: 'block',
    sender,
    done,
  }))
export const askDelete = (noun: string) =>
  ask<boolean>((done) => ({ kind: 'delete', noun, done }))

const localInput = (ms: number) => {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** The dialogs actions ask through. Mounted once in the app shell. */
export function MailDialogs() {
  const current = useSyncExternalStore(
    (l) => {
      askListeners.add(l)
      return () => askListeners.delete(l)
    },
    () => asking,
    () => null,
  )
  if (!current) return null
  const close = (open: boolean) => {
    if (!open) cancel(current)
  }
  if (current.kind === 'delete')
    return (
      <AlertDialog
        open
        onOpenChange={(open, details) => {
          if (!open) current.done(details.returnValue === 'confirm')
        }}
      >
        <AlertDialogBackdrop className="backdrop" />
        <AlertDialogContent className="dialog">
          <AlertDialogTitle>Delete {current.noun} forever?</AlertDialogTitle>
          <AlertDialogDescription>
            It’s removed from powerbox with its attachments. This can’t be
            undone.
          </AlertDialogDescription>
          <div className="dialogActions">
            <AlertDialogClose className="ghost">Cancel</AlertDialogClose>
            <AlertDialogClose
              value="confirm"
              className="primary dangerFill"
              data-agent-confirm="Deletes these messages permanently"
            >
              Delete forever
            </AlertDialogClose>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    )
  return (
    <Dialog open onOpenChange={close}>
      <DialogBackdrop className="backdrop" />
      <DialogContent className="dialog">
        {current.kind === 'snooze' ? (
          <SnoozeForm done={current.done} />
        ) : current.kind === 'followUp' ? (
          <FollowUpForm at={current.at} done={current.done} />
        ) : current.kind === 'schedule' ? (
          <ScheduleForm at={current.at} done={current.done} />
        ) : current.kind === 'label' ? (
          <LabelForm done={current.done} />
        ) : (
          <BlockForm sender={current.sender} done={current.done} />
        )}
      </DialogContent>
    </Dialog>
  )
}

function SnoozeForm({ done }: { done: (until: number | null) => void }) {
  const [value, setValue] = useState(() => localInput(at(new Date(), 1, 8)))
  const until = new Date(value).getTime()
  const valid = Number.isFinite(until) && until > Date.now() + 60_000
  return (
    <form
      className="dialogForm"
      onSubmit={(e) => {
        e.preventDefault()
        if (valid) done(until)
      }}
    >
      <DialogTitle>Snooze until…</DialogTitle>
      <DialogDescription>
        The conversation leaves your inbox and comes back, unread, at this time.
        A new reply brings it back sooner.
      </DialogDescription>
      <Field>
        <FieldLabel>Date and time</FieldLabel>
        <Input
          type="datetime-local"
          value={value}
          min={localInput(Date.now())}
          onValueChange={setValue}
          required
        />
      </Field>
      {!valid && <p className="hint">Choose a time in the future.</p>}
      <div className="dialogActions">
        <DialogClose className="ghost">Cancel</DialogClose>
        <Button type="submit" className="primary" disabled={!valid}>
          <Clock size={16} /> Snooze
        </Button>
      </div>
    </form>
  )
}

function FollowUpForm({
  at: initial,
  done,
}: {
  at?: number
  done: (until: number | null) => void
}) {
  const [value, setValue] = useState(() =>
    localInput(initial ?? at(new Date(), 2, 8)),
  )
  const until = new Date(value).getTime()
  const valid = Number.isFinite(until) && until > Date.now() + 60_000
  return (
    <form
      className="dialogForm"
      onSubmit={(e) => {
        e.preventDefault()
        if (valid) done(until)
      }}
    >
      <DialogTitle>Remind me if no reply…</DialogTitle>
      <DialogDescription>
        If nobody replies by this time, the conversation comes back to your
        inbox unread. A reply cancels the reminder automatically.
      </DialogDescription>
      <Field>
        <FieldLabel>Date and time</FieldLabel>
        <Input
          type="datetime-local"
          value={value}
          min={localInput(Date.now())}
          onValueChange={setValue}
          required
        />
      </Field>
      {!valid && <p className="hint">Choose a time in the future.</p>}
      <div className="dialogActions">
        <DialogClose className="ghost">Cancel</DialogClose>
        <Button type="submit" className="primary" disabled={!valid}>
          <Bell size={16} /> Set reminder
        </Button>
      </div>
    </form>
  )
}

/** Times to send a message, by the person's own clock. */
export function sendLaterChoices(now = new Date()) {
  const out: { label: string; at: number }[] = []
  if (now.getHours() < 16)
    out.push({ label: 'Later today', at: at(now, 0, 17) })
  out.push(
    { label: 'Tomorrow morning', at: at(now, 1, 8) },
    { label: 'Tomorrow afternoon', at: at(now, 1, 13) },
  )
  const day = now.getDay()
  // On a Sunday, tomorrow is Monday already.
  if (day !== 0)
    out.push({ label: 'Monday morning', at: at(now, (8 - day) % 7 || 7, 8) })
  return out
}

const exact = new Intl.DateTimeFormat(undefined, {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
})
export const exactTime = (ms: number) => exact.format(ms)

const YEAR = 365 * 86_400_000

function ScheduleForm({
  at: current,
  done,
}: {
  at?: number
  done: (at: number | null) => void
}) {
  const [value, setValue] = useState(() =>
    localInput(
      current && current > Date.now() ? current : at(new Date(), 1, 8),
    ),
  )
  const when = new Date(value).getTime()
  const problem = !Number.isFinite(when)
    ? 'Choose a date and a time.'
    : when < Date.now()
      ? 'Choose a time in the future.'
      : when > Date.now() + YEAR
        ? 'Choose a time within a year.'
        : ''
  return (
    <form
      className="dialogForm"
      onSubmit={(e) => {
        e.preventDefault()
        if (!problem) done(when)
      }}
    >
      <DialogTitle>Send later</DialogTitle>
      <DialogDescription>
        powerbox sends it for you, even with this page closed.
      </DialogDescription>
      <Field>
        <FieldLabel>Date and time</FieldLabel>
        <Input
          type="datetime-local"
          value={value}
          min={localInput(Date.now())}
          max={localInput(Date.now() + YEAR)}
          onValueChange={setValue}
          required
        />
      </Field>
      {/* Spelled out with its time zone. When clocks change, some times don't
          exist; this is the one it really goes out at. */}
      <p className="hint" aria-live="polite">
        {problem || `Goes out ${exactTime(when)}.`}
      </p>
      <div className="dialogActions">
        <DialogClose className="ghost">Cancel</DialogClose>
        <Button type="submit" className="primary" disabled={!!problem}>
          <CalendarClock size={16} /> Schedule
        </Button>
      </div>
    </form>
  )
}

function LabelForm({ done }: { done: (label: string | null) => void }) {
  const [value, setValue] = useState('')
  const label = value.trim()
  return (
    <form
      className="dialogForm"
      onSubmit={(e) => {
        e.preventDefault()
        if (label) done(label)
      }}
    >
      <DialogTitle>New label</DialogTitle>
      <Field>
        <FieldLabel>Name</FieldLabel>
        <Input
          value={value}
          maxLength={40}
          autoFocus
          placeholder="Receipts"
          onValueChange={setValue}
        />
      </Field>
      <div className="dialogActions">
        <DialogClose className="ghost">Cancel</DialogClose>
        <Button type="submit" className="primary" disabled={!label}>
          <Tag size={16} /> Add label
        </Button>
      </div>
    </form>
  )
}

function BlockForm({
  sender,
  done,
}: {
  sender: { email: string; name: string }
  done: (choice: { pattern: string; existing: boolean } | null) => void
}) {
  const email = sender.email.toLowerCase()
  const domain = email.split('@')[1] ?? ''
  const [scope, setScope] = useState<'address' | 'domain'>('address')
  const [existing, setExisting] = useState(true)
  const who = scope === 'domain' ? 'everyone at ' + domain : email
  return (
    <form
      className="dialogForm"
      onSubmit={(e) => {
        e.preventDefault()
        done({ pattern: scope === 'domain' ? '@' + domain : email, existing })
      }}
    >
      <DialogTitle>Block {sender.name}?</DialogTitle>
      <DialogDescription>
        New mail from {who} goes straight to Trash, without notifying them. You
        can unblock them in Settings.
      </DialogDescription>
      {domain && (
        <SegmentedControl
          value={scope}
          aria-label="What to block"
          onValueChange={(v) => v && setScope(v as 'address' | 'domain')}
        >
          <SegmentedControlIndicator />
          <SegmentedControlItem value="address">
            This address
          </SegmentedControlItem>
          <SegmentedControlItem value="domain">
            All of {domain}
          </SegmentedControlItem>
        </SegmentedControl>
      )}
      <label className="checkLine">
        <Checkbox
          checked={existing}
          onCheckedChange={(c) => setExisting(c === true)}
        >
          <CheckboxIndicator aria-hidden="true">
            <Check size={13} strokeWidth={3} />
          </CheckboxIndicator>
        </Checkbox>
        Also move their mail already here to Trash
      </label>
      <div className="dialogActions">
        <DialogClose className="ghost">Cancel</DialogClose>
        <Button
          type="submit"
          className="primary dangerFill"
          data-agent-confirm="Blocks this sender"
        >
          <Ban size={16} /> Block
        </Button>
      </div>
    </form>
  )
}

/* Labels ----------------------------------------------------------------- */

let knownLabels: string[] | null = null
/** Labels in use, loaded when a menu opens. */
export function useLabels() {
  const [labels, setLabels] = useState(knownLabels ?? [])
  useEffect(() => {
    let live = true
    api<{ items: string[] }>('labels').then(
      (r) => {
        knownLabels = r.items
        if (live) setLabels(r.items)
      },
      () => {},
    )
    return () => {
      live = false
    }
  }, [])
  return labels
}

/* Running actions -------------------------------------------------------- */

const plural = (n: number, scope: MailSubject['scope']) =>
  scope === 'message'
    ? 'Message'
    : n === 1
      ? 'Conversation'
      : `${n} conversations`

function describe(input: ActInput, subject: MailSubject) {
  const what = plural(subject.count, subject.scope)
  switch (input.action) {
    case 'read':
      return subject.count > 1 ? `${what} marked as read` : 'Marked as read'
    case 'unread':
      return subject.count > 1 ? `${what} marked as unread` : 'Marked as unread'
    case 'star':
      return 'Starred'
    case 'unstar':
      return 'Star removed'
    case 'archive':
      return `${what} archived`
    case 'inbox':
      return `${what} moved to Inbox`
    case 'trash':
      return `${what} moved to Trash`
    case 'restore':
      return `${what} restored`
    case 'delete':
      return `${what} deleted forever`
    case 'spam':
      return `${what} reported as spam`
    case 'notspam':
      return `${what} moved to Inbox`
    case 'snooze':
      return `Snoozed until ${whenLabel(input.until ?? 0)}`
    case 'unsnooze':
      return `${what} moved to Inbox`
    case 'mute':
      return `${what} muted`
    case 'unmute':
      return `${what} unmuted`
    case 'label':
      return `Labelled “${input.label}”`
    case 'unlabel':
      return `Removed “${input.label}”`
    case 'block':
      return `Blocked ${input.pattern}`
    case 'unblock':
      return `Unblocked ${input.pattern}`
    case 'assign':
      return `Assigned to ${input.assignee}`
    case 'unassign':
      return 'Unassigned'
    case 'remind':
      return `Reminder set for ${whenLabel(input.until ?? 0)}`
    case 'unremind':
      return 'Follow-up reminder cancelled'
    default:
      return 'Done'
  }
}

/** Whether the action takes the items out of the folder you're looking at. */
export function leavesFolder(action: Action, folder: string, input?: ActInput) {
  switch (action) {
    case 'archive':
      return folder === 'inbox' || folder === 'snoozed'
    case 'inbox':
    case 'unsnooze':
      return folder === 'archive' || folder === 'snoozed'
    case 'trash':
      return folder !== 'trash'
    case 'restore':
      return folder === 'trash'
    case 'delete':
      return true
    case 'spam':
      return folder !== 'quarantine'
    case 'notspam':
      return folder === 'quarantine'
    case 'snooze':
      return folder !== 'snoozed'
    case 'mute':
      return folder === 'inbox'
    case 'block':
      return !!input?.existing && folder !== 'trash'
    default:
      return false
  }
}

/**
 * Runs actions with feedback: a toast that names what happened, Undo when
 * it can be undone, fresh counts, and the list reloaded.
 */
export function useMailActions() {
  const router = useRouter()
  const session = appRoute.useRouteContext({ select: (c) => c.session })
  const perform = async (
    input: ActInput,
    subject: MailSubject,
    options: { quiet?: boolean } = {},
  ) => {
    try {
      const result = await act(input)
      await router.invalidate()
      void refreshCounts()
      if (!options.quiet) {
        if (!result.changed && input.action !== 'delete') {
          toast(nothing(input.action))
          return result
        }
        toast(
          describe(input, subject),
          result.undo.length
            ? {
                action: {
                  label: 'Undo',
                  onAction: async () => {
                    try {
                      for (const step of result.undo) await act(step)
                    } catch (e) {
                      toast((e as Error).message, { type: 'error' })
                    }
                    await router.invalidate()
                    void refreshCounts()
                  },
                },
              }
            : undefined,
        )
      }
      return result
    } catch (e) {
      toast((e as Error).message, { type: 'error' })
      return null
    }
  }

  /**
   * Runs a menu item's value against a subject. Returns the action that ran
   * (and its input), or null when nothing did (a dialog was cancelled).
   */
  const run = async (
    value: string,
    subject: MailSubject,
  ): Promise<{ action: Action; input: ActInput } | null> => {
    const target = subject.target
    if (value === 'reply' || value === 'replyAll' || value === 'forward') {
      if (!subject.message) return null
      // Not waited for: the window is open, and the quote follows.
      compose(
        { parent: subject.message, mode: value as ComposeMode },
        subject.inline ? { inline: subject.inline } : undefined,
        subject.original && { original: subject.original, session },
      ).then(
        (draft) => draft.notice && toast(draft.notice),
        (e) => toast((e as Error).message, { type: 'error' }),
      )
      return null
    }
    if (value === 'print') {
      if (subject.thread)
        window.open(
          '/print/' +
            encodeURIComponent(subject.thread) +
            (subject.folder === 'trash' ? '?folder=trash' : ''),
          '_blank',
          'noopener',
        )
      return null
    }
    if (value === 'download') {
      if (subject.source) {
        const a = document.createElement('a')
        a.href = '/api/original?' + new URLSearchParams({ id: subject.source })
        a.download = ''
        a.click()
      }
      return null
    }
    if (value === 'source') {
      if (subject.source)
        window.open(
          '/api/original?' +
            new URLSearchParams({ id: subject.source, view: '1' }),
          '_blank',
          'noopener,noreferrer',
        )
      return null
    }
    let input: ActInput
    if (value === 'delete') {
      const noun =
        subject.scope === 'message'
          ? 'this message'
          : subject.count === 1
            ? 'this conversation'
            : `${subject.count} conversations`
      if (!(await askDelete(noun))) return null
      input = { action: 'delete', ...target }
    } else if (value.startsWith('snooze:')) {
      const until =
        value === 'snooze:pick' ? await askSnooze() : Number(value.slice(7))
      if (!until) return null
      input = { action: 'snooze', ...target, until }
    } else if (value.startsWith('remind:')) {
      const until =
        value === 'remind:pick' ? await askFollowUp() : Number(value.slice(7))
      if (!until) return null
      input = { action: 'remind', ...target, until }
    } else if (value === 'label:+') {
      const label = await askLabel()
      if (!label) return null
      input = { action: 'label', ...target, label }
    } else if (value.startsWith('label:')) {
      const label = value.slice(6)
      input = {
        action: subject.labels.includes(label) ? 'unlabel' : 'label',
        ...target,
        label,
      }
    } else if (value === 'block') {
      if (!subject.sender) return null
      const choice = await askBlock(subject.sender)
      if (!choice) return null
      input = {
        action: 'block',
        pattern: choice.pattern,
        existing: choice.existing,
      }
    } else if (value === 'unblock') {
      if (!subject.sender) return null
      // It may be blocked by address or by domain: lift both, undo both.
      const email = subject.sender.email.toLowerCase()
      const patterns = [email, '@' + (email.split('@')[1] ?? '')]
      try {
        const undo: ActInput[] = []
        for (const pattern of patterns)
          undo.push(...(await act({ action: 'unblock', pattern })).undo)
        await router.invalidate()
        toast(`Unblocked ${subject.sender.name}`, {
          action: {
            label: 'Undo',
            onAction: async () => {
              for (const step of undo) await act(step).catch(() => {})
              await router.invalidate()
            },
          },
        })
      } catch (e) {
        toast((e as Error).message, { type: 'error' })
      }
      return { action: 'unblock', input: { action: 'unblock', pattern: email } }
    } else if (value.startsWith('assign:')) {
      input = { action: 'assign', ...target, assignee: value.slice(7) }
    } else if (value === 'unassign') {
      input = { action: 'unassign', ...target }
    } else input = { action: value as Action, ...target }
    const done = await perform(input, subject)
    return done ? { action: input.action, input } : null
  }
  return { perform, run }
}

const nothing = (action: Action) =>
  action === 'snooze'
    ? 'Nothing to snooze here'
    : action === 'spam'
      ? 'Only mail you received can be reported'
      : 'Nothing changed'

/* Menu items ------------------------------------------------------------- */

function Item({
  value,
  icon,
  children,
  destructive,
}: {
  value: string
  icon: ReactNode
  children: ReactNode
  destructive?: boolean
}) {
  return (
    <MenuItem value={value} destructive={destructive}>
      <MenuItemIcon>{icon}</MenuItemIcon>
      <span className="menuText">{children}</span>
    </MenuItem>
  )
}

const ICON = 16

/**
 * The items for a subject, used by right-click, the ⋯ buttons and the
 * selection toolbar. The surrounding Menu's onAction passes values to
 * useMailActions().run.
 */
export function MailMenuItems({ subject }: { subject: MailSubject }) {
  const known = useLabels()
  const labels = [...new Set([...subject.labels, ...known])]
  const f = subject.folder
  const conversation = subject.scope === 'conversation'
  const reply = !!subject.message && subject.count === 1
  return (
    <>
      {reply && (
        <MenuGroup>
          <Item value="reply" icon={<Reply size={ICON} />}>
            Reply
          </Item>
          <Item value="replyAll" icon={<ReplyAll size={ICON} />}>
            Reply all
          </Item>
          <Item value="forward" icon={<Forward size={ICON} />}>
            Forward
          </Item>
        </MenuGroup>
      )}
      {reply && <MenuSeparator />}
      <MenuGroup>
        {subject.unread ? (
          <Item value="read" icon={<MailOpen size={ICON} />}>
            Mark as read
          </Item>
        ) : (
          <Item value="unread" icon={<MailIcon size={ICON} />}>
            Mark as unread
          </Item>
        )}
        {subject.starred ? (
          <Item value="unstar" icon={<StarOff size={ICON} />}>
            Remove star
          </Item>
        ) : (
          <Item value="star" icon={<Star size={ICON} />}>
            Star
          </Item>
        )}
        {conversation && (f === 'inbox' || f === 'snoozed') && (
          <Item value="archive" icon={<Archive size={ICON} />}>
            Archive
          </Item>
        )}
        {conversation && f === 'archive' && (
          <Item value="inbox" icon={<Inbox size={ICON} />}>
            Move to Inbox
          </Item>
        )}
        {conversation && f === 'snoozed' && (
          <Item value="unsnooze" icon={<Inbox size={ICON} />}>
            Unsnooze
          </Item>
        )}
        {conversation &&
          ['inbox', 'archive', 'snoozed', 'starred'].includes(f) && (
            <MenuSub>
              <MenuSubTrigger>
                <MenuItemIcon>
                  <Clock size={ICON} />
                </MenuItemIcon>
                <span className="menuText">
                  {f === 'snoozed' ? 'Change snooze' : 'Snooze'}
                </span>
                <ChevronRight size={15} aria-hidden="true" />
              </MenuSubTrigger>
              <MenuSubContent className="menu">
                {snoozeChoices().map((c) => (
                  <MenuItem key={c.label} value={'snooze:' + c.until}>
                    <span className="menuText">{c.label}</span>
                    <small className="menuHint">{whenLabel(c.until)}</small>
                  </MenuItem>
                ))}
                <MenuSeparator />
                <MenuItem value="snooze:pick">
                  <span className="menuText">Pick date & time…</span>
                </MenuItem>
              </MenuSubContent>
            </MenuSub>
          )}
        {conversation &&
          f !== 'trash' &&
          (subject.muted ? (
            <Item value="unmute" icon={<Bell size={ICON} />}>
              Unmute
            </Item>
          ) : (
            <Item value="mute" icon={<BellOff size={ICON} />}>
              Mute
            </Item>
          ))}
        {conversation && f !== 'outbox' && (
          <MenuSub>
            <MenuSubTrigger>
              <MenuItemIcon>
                <Tag size={ICON} />
              </MenuItemIcon>
              <span className="menuText">Label as</span>
              <ChevronRight size={15} aria-hidden="true" />
            </MenuSubTrigger>
            <MenuSubContent className="menu">
              {labels.map((l) => (
                <MenuItem key={l} value={'label:' + l}>
                  <MenuItemIcon>
                    {subject.labels.includes(l) ? (
                      <Check size={ICON} />
                    ) : (
                      <span />
                    )}
                  </MenuItemIcon>
                  <span className="menuText">{l}</span>
                </MenuItem>
              ))}
              {labels.length > 0 && <MenuSeparator />}
              <Item value="label:+" icon={<Plus size={ICON} />}>
                New label…
              </Item>
            </MenuSubContent>
          </MenuSub>
        )}
      </MenuGroup>
      <MenuSeparator />
      <MenuGroup>
        {f === 'quarantine' ? (
          <Item value="notspam" icon={<ShieldCheck size={ICON} />}>
            Not spam
          </Item>
        ) : (
          !subject.outgoing &&
          f !== 'trash' && (
            <Item value="spam" icon={<ShieldAlert size={ICON} />}>
              Report spam
            </Item>
          )
        )}
        {subject.sender &&
          (subject.sender.blocked ? (
            <Item value="unblock" icon={<Ban size={ICON} />}>
              Unblock {subject.sender.name}
            </Item>
          ) : (
            <Item value="block" icon={<Ban size={ICON} />}>
              Block {subject.sender.name}…
            </Item>
          ))}
        {subject.thread && subject.count === 1 && (
          <Item value="print" icon={<Printer size={ICON} />}>
            Print
          </Item>
        )}
        {subject.source && (
          <Item value="source" icon={<Code size={ICON} />}>
            View source
          </Item>
        )}
        {subject.source && (
          <Item value="download" icon={<Download size={ICON} />}>
            Download original (.eml)
          </Item>
        )}
      </MenuGroup>
      {f !== 'outbox' && <MenuSeparator />}
      {f === 'trash' ? (
        <MenuGroup>
          <Item value="restore" icon={<Undo2 size={ICON} />}>
            Restore
          </Item>
          <Item value="delete" icon={<Trash2 size={ICON} />} destructive>
            Delete forever
          </Item>
        </MenuGroup>
      ) : (
        f !== 'outbox' && (
          <MenuGroup>
            <Item value="trash" icon={<Trash2 size={ICON} />} destructive>
              {conversation ? 'Move to Trash' : 'Delete this message'}
            </Item>
            {f === 'quarantine' && (
              <Item value="delete" icon={<Trash2 size={ICON} />} destructive>
                Delete forever
              </Item>
            )}
          </MenuGroup>
        )
      )}
    </>
  )
}
