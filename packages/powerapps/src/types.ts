/**
 * The Powerapps contract, shared by powerbox (the host) and the apps it runs.
 *
 * An app is an ES module that powerbox loads into its own Dynamic Worker. It
 * exports handlers; powerbox calls one per event and the handler returns
 * effects. powerbox checks every effect against the permissions the owner
 * granted, applies it, logs it, and keeps what it needs to undo it.
 */

export const PERMISSIONS = [
  'mail.read',
  'mail.organize',
  'mail.annotate',
  'mail.search',
  'mail.post',
  'drafts.create',
  'mail.send',
  'mail.forward',
  'ai',
  'knowledge',
  'storage',
  'notify',
] as const
export type Permission = (typeof PERMISSIONS)[number]

export const EVENTS = [
  'mail.received',
  'mail.beforeSend',
  'mail.sent',
  'schedule',
  'command',
  'panel',
] as const
export type EventName = (typeof EVENTS)[number]

/** The handler each event calls. */
export const HANDLERS: Record<EventName, string> = {
  'mail.received': 'onMail',
  'mail.beforeSend': 'onBeforeSend',
  'mail.sent': 'onSent',
  schedule: 'onSchedule',
  command: 'onCommand',
  panel: 'onPanel',
}

export const MODES = ['off', 'dry-run', 'draft', 'autopilot'] as const
export type Mode = (typeof MODES)[number]

/** Icons an app can show beside its name in powerbox. */
export const ICONS = [
  'archive',
  'at-sign',
  'bell',
  'bot',
  'briefcase',
  'calendar',
  'chart',
  'clock',
  'code',
  'eye',
  'file',
  'filter',
  'flag',
  'globe',
  'heart',
  'inbox',
  'key',
  'link',
  'lock',
  'message',
  'newspaper',
  'receipt',
  'reply',
  'search',
  'send',
  'shield',
  'sparkles',
  'star',
  'tag',
  'users',
  'wallet',
  'zap',
] as const
export type Icon = (typeof ICONS)[number]

export type SettingField = {
  key: string
  label: string
  type:
    | 'text'
    | 'textarea'
    | 'number'
    | 'boolean'
    | 'select'
    | 'list'
    | 'secret'
    | 'address'
    | 'hour'
  description?: string
  default?: string | number | boolean | string[]
  options?: { value: string; label: string }[]
  required?: boolean
}

export type Command = {
  id: string
  label: string
  /** `message` commands run on an open conversation; `global` ones anywhere. */
  context: 'message' | 'global'
}

export type Manifest = {
  /** Lowercase slug, unique per powerbox. */
  id: string
  name: string
  description: string
  /** Shown beside the name; one of `ICONS`. */
  icon?: Icon
  version: string
  events: EventName[]
  /**
   * Run `onMail` before a message reaches the inbox. Gate apps must be quick:
   * powerbox gives each a few seconds, then delivers the message anyway.
   */
  gate?: boolean
  permissions: Permission[]
  /** Hostnames the app may fetch, like `api.telegram.org` or `*.slack.com`. */
  network?: string[]
  /** How often `onSchedule` runs, in minutes (at least 5). */
  schedule?: { every: number }
  commands?: Command[]
  settings?: SettingField[]
  /**
   * What the app adds to powerbox's own screens, in editions that support
   * it. The edition checks and reads it; core keeps it as it is.
   */
  contributes?: unknown
}

export type AuthResult = 'pass' | 'fail' | 'none'

/** What powerbox noticed about a message before any app saw it. */
export type Signals = {
  spf: AuthResult
  dkim: AuthResult
  dmarc: AuthResult
  /** Precedence: bulk or list, or a List-Unsubscribe header. */
  bulk: boolean
  /** Auto-Submitted other than "no", or a known auto-responder header. */
  autoSubmitted: boolean
  mailingList: boolean
  /** The sender is a noreply-style address. */
  noReply: boolean
  /** Reply-To points at a different domain than From. */
  replyToMismatch: boolean
  /** The sender is one of this powerbox's own addresses. */
  ownAddress: boolean
  /** A powerbox app sent this message. */
  fromApp: boolean
}

export type MailEvent = {
  id: string
  threadId: string
  /** The powerbox address that received (or sent) it. */
  address: string
  /** `manual` or `catch-all`. */
  addressSource: string
  folder: string
  from: { address: string; name: string | null }
  replyTo: string | null
  to: string[]
  cc: string[]
  subject: string
  /** Plain text, up to 20,000 characters. Empty without `mail.read`. */
  text: string
  /** Links in the HTML body. Empty without `mail.read`. */
  links: { text: string; href: string }[]
  attachments: { name: string; type: string; size: number }[]
  headers: Record<string, string>
  signals: Signals
  labels: string[]
  receivedAt: number
  outgoing: boolean
}

export type OutgoingDraft = {
  draftId: string
  from: string
  to: string[]
  cc: string[]
  bcc: string[]
  subject: string
  text: string
  attachments: string[]
  /** The message being replied to, if any. */
  parent: MailEvent | null
}

export type AppContext = {
  id: string
  name: string
  mode: Mode
  settings: Record<string, unknown>
  /** Addresses this app may act on: `*`, `@domain` or full addresses. */
  addresses: string[]
}

type EventBase = {
  app: AppContext
  now: number
  /** The owner's IANA time zone, like Europe/Berlin. */
  timezone: string
}

export type AppEvent = EventBase &
  (
    | { type: 'mail.received'; mail: MailEvent }
    | { type: 'mail.sent'; mail: MailEvent }
    | { type: 'mail.beforeSend'; draft: OutgoingDraft }
    | { type: 'schedule' }
    | { type: 'command'; command: { id: string; mail: MailEvent | null } }
    | { type: 'panel'; mail: MailEvent }
    | { type: 'inspect' }
    /** An event the edition's runtime extension handles (see RuntimeExtension). */
    | { type: 'edition'; name: string; input: unknown }
  )

export type Tone = 'info' | 'success' | 'warning' | 'danger'

/** Effects act on the event's message unless they name `messageId`. */
export type Effect =
  | { type: 'label'; label: string; messageId?: string }
  | { type: 'unlabel'; label: string; messageId?: string }
  | {
      type: 'move'
      folder: 'inbox' | 'archive' | 'quarantine'
      reason?: string
      messageId?: string
    }
  | { type: 'star'; value: boolean; messageId?: string }
  | { type: 'read'; value: boolean; messageId?: string }
  | {
      type: 'annotate'
      tone: Tone
      title: string
      body?: string
      messageId?: string
    }
  | {
      type: 'draft'
      text: string
      html?: string
      messageId?: string
      intent?: string
      confidence?: number
    }
  | {
      type: 'reply'
      text: string
      html?: string
      messageId?: string
      intent?: string
      confidence?: number
    }
  | { type: 'forward'; to: string; note?: string; messageId?: string }
  | { type: 'notify'; title: string; body?: string; messageId?: string }
  | {
      type: 'post'
      subject: string
      text: string
      html?: string
      address?: string
    }
  | { type: 'warn'; message: string }
  | { type: 'card'; card: Card }

export type Card = {
  title: string
  body?: string
  tone?: Tone
  fields?: { label: string; value: string }[]
  /** A file the owner can save, such as a CSV export. */
  download?: { name: string; type: string; content: string }
}

export type AppResult = {
  effects: Effect[]
  logs: string[]
  error?: string
  /** What an edition handler returned besides effects, as its extension read it. */
  output?: unknown
  /** For `inspect`: the handlers the module exports, and its manifest. */
  handlers?: string[]
  manifest?: unknown
}

/**
 * What an edition adds to the app runtime. powerbox loads it into every app
 * Worker as edition.js, next to core.js. The default adds nothing.
 */
export type RuntimeExtension = {
  /** Handlers for `edition` events, by event name: `{ view: 'onView' }`. */
  handlers?: Record<string, string>
  /** Adds to `pb` before any handler runs. */
  extend?(pb: Record<string, unknown>, event: AppEvent): void
  /** Splits what an edition handler returned into effects and output. */
  result?(value: unknown, event: Extract<AppEvent, { type: 'edition' }>): { effects: unknown[]; output?: unknown }
}

export type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string }

export type AiRequest = {
  system?: string
  prompt?: string
  messages?: ChatMessage[]
  json?: boolean
  maxTokens?: number
  temperature?: number
}

export type KnowledgeHit = { text: string; source: string; score: number }

/** The capability object powerbox binds into every app as `env.POWERBOX`. */
export interface Host {
  ai(request: AiRequest): Promise<{ text: string }>
  knowledge(query: string, limit: number): Promise<KnowledgeHit[]>
  memoryList(): Promise<{ id: string; fact: string }[]>
  memoryAdd(fact: string): Promise<void>
  storageGet(key: string): Promise<unknown>
  storagePut(key: string, value: unknown, ttlSeconds?: number): Promise<void>
  storageDelete(key: string): Promise<void>
  storageList(prefix: string, limit?: number): Promise<{ key: string; value: unknown }[]>
  mailGet(id: string): Promise<MailEvent | null>
  mailThread(threadId: string): Promise<MailEvent[]>
  mailSearch(query: string, limit?: number): Promise<MailEvent[]>
}
