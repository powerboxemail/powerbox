import type {
  Conversation,
  DraftSummary,
  Folder,
  Mail,
  ScheduledSummary,
  Session,
} from '../model'
import { scopeParts } from '../inbox-scope'
import { api, ApiError } from '../mail-api'
import { showPictures } from './pictures'
import {
  Archive,
  CalendarClock,
  Clock,
  FilePenLine,
  Inbox,
  Send,
  ShieldAlert,
  Star,
  Trash2,
  Upload,
} from 'lucide-react'

export const folders = [
  { key: 'inbox', name: 'Inbox', Icon: Inbox },
  { key: 'starred', name: 'Starred', Icon: Star },
  { key: 'snoozed', name: 'Snoozed', Icon: Clock },
  { key: 'sent', name: 'Sent', Icon: Send },
  { key: 'drafts', name: 'Drafts', Icon: FilePenLine },
  { key: 'scheduled', name: 'Scheduled', Icon: CalendarClock },
  { key: 'outbox', name: 'Outbox', Icon: Upload },
  { key: 'archive', name: 'Archive', Icon: Archive },
  { key: 'quarantine', name: 'Quarantine', Icon: ShieldAlert },
  { key: 'trash', name: 'Trash', Icon: Trash2 },
] as const satisfies readonly { key: Folder; name: string; Icon: unknown }[]

/** Quarantine and Trash share one page, which switches between them. */
export const HELD_NAME = 'Quarantine & Trash'
export const isHeld = (folder: string) =>
  folder === 'quarantine' || folder === 'trash'

/** The sidebar's entries: one for each folder, but one for the shared page. */
export const sidebarFolders = folders
  .filter((f) => f.key !== 'trash')
  .map((f) =>
    f.key === 'quarantine' ? { ...f, name: HELD_NAME, Icon: Trash2 } : f,
  )

export const isFolder = (value: string): value is Folder =>
  folders.some((f) => f.key === value)

let session: Promise<Session | null> | null = null
export function loadSession(force = false) {
  if (force || !session)
    session = api<Session>('session').then(
      (s) => {
        showPictures(s.pictures)
        return s
      },
      (e) => {
        if (e instanceof ApiError && e.status === 401) return null
        session = null
        throw e
      },
    )
  return session
}

export type Page<T> = { items: T[]; more: boolean }

export type MessagePage = Page<Conversation> & { folder: string }
export const loadMessages = (
  folder: Folder,
  q: string,
  page: number,
  scope = '',
  signal?: AbortSignal,
) =>
  api<MessagePage>(
    'messages?' +
      new URLSearchParams({
        folder,
        q,
        page: String(page),
        scope,
        tz: String(new Date().getTimezoneOffset()),
      }),
    undefined,
    {},
    signal,
  ).then((page) => {
    // A search shows the message it found, which may not be the newest.
    if (!q) for (const row of page.items) listed.set(row.thread_id, row)
    return page
  })

/** The message each listed conversation showed: what opening it shows first. */
const listed = new Map<string, Conversation>()
export const listedMessage = (thread: string) => listed.get(thread)

export const domainOf = (address: string) => address.split('@')[1] ?? ''
export function scopeLabel(scope?: string) {
  const parts = scopeParts(scope)
  if (!parts.length) return 'All inboxes'
  if (parts.length > 1) return parts.length + ' inboxes'
  return parts[0].replace(/^@/, '')
}
export function groupByDomain(session: Session) {
  return session.domains.map((d) => ({
    domain: d,
    identities: session.identities.filter(
      (i) => domainOf(i.address) === d.name,
    ),
  }))
}
export const loadDrafts = () =>
  api<{ items: DraftSummary[] }>('drafts').then((r) => ({
    items: r.items,
    more: false,
  }))
export const loadScheduled = () =>
  api<{ items: ScheduledSummary[] }>('scheduled').then((r) => r.items)
export type ThreadPage = Page<Mail> & {
  /** How many messages the conversation has. */
  total: number
  /** The first message, when it isn't among the newest page's own. */
  start?: Mail
  muted: boolean
  assignee?: string | null
  followUpAt?: number | null
}
export const loadThread = (id: string, page: number, folder = '') =>
  api<ThreadPage>(
    'thread?' + new URLSearchParams({ id, page: String(page), folder }),
  )

export const counterpart = (m: Mail) =>
  m.folder === 'sent' || m.folder === 'outbox'
    ? { name: m.recipient, email: m.recipient }
    : { name: m.sender_name || m.sender, email: m.sender }

export function initials(name: string) {
  const words = name
    .replace(/@.*/, '')
    .split(/[\s._-]+/)
    .filter(Boolean)
  return ((words[0]?.[0] ?? '') + (words[1]?.[0] ?? '')).toUpperCase() || '?'
}

export function hue(text: string) {
  let h = 0
  for (const c of text) h = (h * 31 + c.charCodeAt(0)) % 360
  return h
}

const time = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' })
const day = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
})
const full = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const stamp = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
})

export function shortDate(ms: number) {
  const date = new Date(ms),
    now = new Date()
  if (date.toDateString() === now.toDateString()) return time.format(date)
  if (date.getFullYear() === now.getFullYear()) return day.format(date)
  return full.format(date)
}
export const longDate = (ms: number) => stamp.format(new Date(ms))

export const attachmentsOf = (m: Mail): string[] => {
  try {
    return JSON.parse(m.attachments)
  } catch {
    return []
  }
}

const relativeFormat = new Intl.RelativeTimeFormat(undefined, {
  numeric: 'auto',
})
/** "5 minutes ago", "yesterday": for mail from the past week, else ''. */
export function relativeTime(ms: number, now = Date.now()) {
  const s = Math.round((ms - now) / 1000)
  const abs = Math.abs(s)
  if (abs < 45) return 'just now'
  if (abs < 3600) return relativeFormat.format(Math.round(s / 60), 'minute')
  if (abs < 86400) return relativeFormat.format(Math.round(s / 3600), 'hour')
  if (abs < 7 * 86400)
    return relativeFormat.format(Math.round(s / 86400), 'day')
  return ''
}

/** "2.4 MB" */
export function fileSize(bytes: number) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + ' KB'
  return (bytes / 1024 / 1024).toFixed(1) + ' MB'
}

/** The subject a conversation is about, without "Re:" and "Fwd:" prefixes. */
export const threadSubject = (subject: string) =>
  subject
    .replace(/^(?:\s*(?:re|fwd?|aw|wg|sv|vs|tr|antw)(?:\[\d+\])?\s*:\s*)+/i, '')
    .trim()

export function ago(ms: number | null) {
  if (!ms) return 'never'
  const s = Math.round((Date.now() - ms) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return Math.round(s / 60) + ' min ago'
  if (s < 86400) return Math.round(s / 3600) + ' h ago'
  return new Date(ms).toLocaleDateString()
}
