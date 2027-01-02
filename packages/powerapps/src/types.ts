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
  'mail.review',
  'mail.beforeSend',
  'mail.sent',
  'schedule',
  'command',
  'panel',
  'home',
  'widget',
  'compose',
] as const
export type EventName = (typeof EVENTS)[number]

/** The handler each event calls. */
export const HANDLERS: Record<EventName, string> = {
  'mail.received': 'onMail',
  'mail.review': 'onReview',
  'mail.beforeSend': 'onBeforeSend',
  'mail.sent': 'onSent',
  schedule: 'onSchedule',
  command: 'onCommand',
  panel: 'onPanel',
  home: 'onHome',
  widget: 'onWidget',
  compose: 'onCompose',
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
  'check',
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
  /**
   * `message` commands run on an open conversation; `global` ones anywhere;
   * `compose` ones on a message being written. `card` ones aren't in any
   * menu: only buttons on the app's cards run them.
   */
  context: 'message' | 'global' | 'compose' | 'card'
  /**
   * For `compose` commands: what there must be to work with. `text`: the
   * owner wrote something. `new`: they did, in a message that isn't a reply.
   * `reply`: it answers a message. The command isn't offered otherwise.
   */
  needs?: 'text' | 'new' | 'reply'
}

/** Something small an app can show on Home or floating over the mail. */
export type Widget = {
  id: string
  /** Shown above it, like “Money due”. The app's name isn't needed. */
  title: string
  /** `wide` ones start across two columns. People can change it. */
  size?: 'small' | 'wide'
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
  /**
   * The app can also run on mail that arrived before it was installed. It
   * then only organizes, annotates and remembers: it never sends, drafts,
   * notifies or contacts a website about old mail.
   */
  past?: boolean
  commands?: Command[]
  /** What the owner can put on Home, or keep floating on screen. */
  widgets?: Widget[]
  /** The app puts short labels on messages in the message list (`pb.chip`). */
  chips?: boolean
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
  /** You've never had mail from this address or written to it. */
  firstContact?: boolean
  /** Someone you know uses the same name with this other address. */
  impersonates?: string | null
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
  /** In `onSent`: the draft it was, as `onCompose` and commands saw it. */
  draftId?: string
  /** Set while the app runs on mail from before it was installed. */
  past?: boolean
}

export type OutgoingDraft = {
  draftId: string
  from: string
  to: string[]
  cc: string[]
  bcc: string[]
  subject: string
  /** The whole message, with its signature and what it quotes. */
  text: string
  /** Only the owner's own words: no signature, nothing quoted. */
  written: string
  attachments: string[]
  /** The message being replied to, if any. */
  parent: MailEvent | null
}

/** A message being written, as it is on screen. */
export type WritingDraft = Omit<OutgoingDraft, 'text'> & {
  /** What the owner selected in it, or ''. */
  selection: string
}

export type AppContext = {
  id: string
  name: string
  mode: Mode
  settings: Record<string, unknown>
  /** Addresses this app may act on: `*`, `@domain` or full addresses. */
  addresses: string[]
  /** What the owner allows, of the permissions the manifest asks for. */
  granted: Permission[]
}

/** What a card's button passes to its command. */
export type CommandArgs = Record<string, string | number | boolean | null>

type EventBase = {
  app: AppContext
  now: number
  /** The owner's IANA time zone, like Europe/Berlin. */
  timezone: string
}

export type AppEvent = EventBase &
  (
    | { type: 'mail.received'; mail: MailEvent }
    | { type: 'mail.review'; mail: MailEvent }
    | { type: 'mail.sent'; mail: MailEvent }
    | { type: 'mail.beforeSend'; draft: OutgoingDraft }
    | { type: 'schedule' }
    | { type: 'command'; command: { id: string; mail: MailEvent | null; args: CommandArgs; draft?: WritingDraft | null } }
    | { type: 'panel'; mail: MailEvent }
    | { type: 'home' }
    | { type: 'widget'; widget: { id: string } }
    | { type: 'compose'; draft: WritingDraft }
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
  /** Removes the notes this app put on a message. */
  | { type: 'unannotate'; messageId?: string }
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
  /**
   * The number beside the app's name in the sidebar, like how many invoices
   * are still to pay. 0 takes it away.
   */
  | { type: 'badge'; count: number; tone?: Tone }
  /**
   * The app's label on a message in the message list, a few words like
   * “5,125 DKK · due 2026-01-08”. One per app and message: a new one takes its
   * place, and an empty one takes it away. `ttl` is in seconds.
   */
  | { type: 'chip'; text: string; tone?: Tone; ttl?: number; messageId?: string }
  /**
   * Text for the message being written, from a command that ran on it. It
   * goes in where the cursor is. With `replace`, it takes the place of what's
   * selected or of the owner's own words, once they've seen it.
   */
  | { type: 'write'; text: string; replace?: 'selection' | 'message' }
  /** A subject for the message being written. */
  | { type: 'subject'; text: string }
  | { type: 'card'; card: Card }
  /** Runs `onReview` on this message once it's delivered, without the gate's time limit. */
  | { type: 'review' }
  /**
   * A change to the app's own storage, made only if the effects just before
   * it didn't fail. Skipped in Test only.
   */
  | { type: 'store'; key: string; value: unknown; ttl?: number }
  | { type: 'forget'; key: string }

/** A button on a card. It runs one of the app's commands. */
export type CardAction = {
  label: string
  /** The id of a command in the manifest. */
  command: string
  args?: CommandArgs
  /** Asks the owner this before it runs. */
  confirm?: string
  tone?: 'default' | 'danger'
}

export type CardTable = {
  columns: { key: string; label: string; align?: 'start' | 'end' }[]
  rows: {
    cells: Record<string, string>
    /** Opens this message when the row is chosen. */
    messageId?: string
    actions?: CardAction[]
  }[]
  /** Shown instead of an empty table. */
  empty?: string
}

/** One line of a card's list: who or what, a detail, and what to do about it. */
export type CardItem = {
  title: string
  detail?: string
  /** A short status at the end of the line, like “Overdue”. */
  tag?: { label: string; tone?: Tone }
  /** Opens this message when the line is chosen. */
  messageId?: string
  /** A checkbox before the line. Ticking or unticking it runs the command. */
  check?: { done: boolean; command: string; args?: CommandArgs }
  actions?: CardAction[]
}

export type Card = {
  title: string
  body?: string
  tone?: Tone
  /**
   * Nothing here needs attention. Beside a message, powerbox folds the card
   * to one line below the others.
   */
  quiet?: boolean
  fields?: { label: string; value: string }[]
  /** Text worth copying, like a code: the card gets a Copy button. */
  copy?: string
  /** Big numbers, side by side. */
  stats?: { label: string; value: string; hint?: string }[]
  /** Lines to act on. Reads better than a table where there's little room. */
  list?: { items: CardItem[]; empty?: string }
  /** A small bar chart of one measure, oldest first. `text` is how a value reads. */
  bars?: { label: string; value: number; text?: string }[]
  table?: CardTable
  /** One line to type in. Its command gets what was typed as `args.text`. */
  ask?: { label: string; command: string; button?: string; placeholder?: string; args?: CommandArgs }
  /**
   * Something the app draws itself, as HTML with CSS and SVG, usually made
   * with `pb.html`. powerbox cleans it and shows it in a locked frame: no
   * scripts, nothing loaded from elsewhere. `data-command`, `data-args`,
   * `data-confirm` and `data-message` make parts of it work.
   */
  view?: { html: string }
  actions?: CardAction[]
  /** A file the owner can save, such as a CSV export. */
  download?: { name: string; type: string; content: string }
}

export type AppResult = {
  effects: Effect[]
  logs: string[]
  error?: string
  /**
   * Set when the run failed for a reason that isn't the app's: `busy` (the
   * model didn't answer, so it's worth trying again) or `limit` (the app or
   * workspace is out of AI calls for today).
   */
  cause?: 'busy' | 'limit'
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
  /**
   * JSON Schema the answer must match (with `pb.ai.json`). An answer that
   * doesn't match is sent back to the model once.
   */
  schema?: Record<string, unknown>
  /** Give up after this long, up to 60,000 ms. */
  timeoutMs?: number
}

/** One attachment, as text the app can read. */
export type AttachmentText = { name: string; type: string; text: string }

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
  mailAttachment(id: string, index: number): Promise<AttachmentText | null>
}
