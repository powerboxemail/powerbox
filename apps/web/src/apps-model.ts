import clientEdition from '#edition/client'
import type {
  Card,
  Command,
  EventName,
  Icon,
  Manifest,
  Mode,
  Permission,
  SettingField,
  Tone,
} from '@powerbox/powerapps'

export type { Card, Command, EventName, Icon, Manifest, Mode, Permission, SettingField, Tone }

export type AppSummary = {
  id: string
  name: string
  description: string
  icon: Icon | null
  template: string | null
  version: number
  appVersion: string
  mode: Mode
  gate: boolean
  events: EventName[]
  requested: Permission[]
  granted: Permission[]
  addresses: string[]
  commands: Command[]
  lastRunAt: number | null
  lastError: string | null
  lastErrorAt: number | null
  failures: number
  stats: { events: number; ai_calls: number; applied: number }
}

export type TemplateSummary = {
  id: string
  name: string
  description: string
  icon: Icon | null
  events: EventName[]
  gate: boolean
  permissions: Permission[]
  network: string[]
  settings: SettingField[]
}

export type AppsOverview = {
  apps: AppSummary[]
  templates: TemplateSummary[]
  config: {
    paused: boolean
    timezone: string
    quarantineDays: number
    models: { text: string; code: string; embedding: string }
    defaults: { text: string; code: string; embedding: string }
  }
  bindings: { loader: boolean; ai: boolean; vectorize: boolean; queue: boolean }
  builds: { id: string; appId: string | null; title: string; updatedAt: number }[]
}

export type Source = {
  id: string
  kind: 'page' | 'site' | 'text' | 'file' | 'thread'
  title: string
  url: string | null
  status: 'pending' | 'indexing' | 'ready' | 'failed'
  error: string | null
  chunks: number
  refreshHours: number | null
  refreshedAt: number | null
}

export type Lesson = { id: string; fact: string; origin: 'owner' | 'learned' | 'app'; created_at: number }

export type AppDetail = AppSummary & {
  manifest: Manifest
  code: string
  settings: Record<string, unknown>
  network: string[]
  forwardTo: string[]
  autopilot: { minConfidence: number; intents: string[] }
  aiDailyLimit: number
  usage: { day: string; events: number; ai_calls: number; tokens: number }[]
  versions: { version: number; note: string | null; created_at: number }[]
  sources: Source[]
  memory: Lesson[]
  storedKeys: number
  openDrafts: number
}

export type OutcomeStatus = 'applied' | 'dry-run' | 'downgraded' | 'blocked' | 'failed' | 'undone'

export type Activity = {
  id: number
  at: number
  event: EventName
  messageId: string | null
  threadId: string | null
  folder: string | null
  subject: string | null
  effect: { type: string; [key: string]: unknown }
  status: OutcomeStatus
  detail: string | null
  undoable: boolean
}

export type Run = {
  id: number
  at: number
  event: string
  duration_ms: number
  effects: number
  error: string | null
  logs: string[]
}

export type Outcome = { type: string; status: OutcomeStatus; detail: string }

export type ReplayItem = {
  messageId: string
  threadId: string
  folder: string
  subject: string
  from: string
  at: number
  outcomes: Outcome[]
  logs: string[]
  error: string | null
  durationMs: number
}

export type Notification = {
  id: number
  app: string
  appName: string
  at: number
  title: string
  body: string | null
  threadId: string | null
  folder: string | null
  read: boolean
}

export type BuildSession = {
  id: string
  appId: string | null
  messages: BuildMessage[]
  code: string | null
  manifest: Manifest | null
  problem: string | null
  changed?: boolean
}

export type BuildMessage = {
  role: 'user' | 'assistant'
  content: string
  /** The turn changed the code. */
  changed?: boolean
  /** It fixed code that didn't load, for this reason. */
  fix?: string
  /** What the owner might ask for next. */
  next?: string[]
}

export type PanelGroup = { app: string; name: string; icon: Icon | null; gate: boolean; cards: Card[]; error: string | null }

export type AppCommand = Command & { app: string; appName: string; addresses: string[] }

export type Note = {
  id: number
  app: string
  appName: string
  tone: Tone
  title: string
  body: string | null
  at: number
}

export const PERMISSION_TEXT: Record<Permission, { label: string; detail: string; risky?: boolean }> = {
  'mail.read': { label: 'Read message text', detail: 'The body and links of messages it handles.' },
  'mail.search': { label: 'Search your mail', detail: 'Look up other messages to the same addresses.' },
  'mail.organize': { label: 'Organize mail', detail: 'Label, archive, quarantine, star and mark read.' },
  'mail.annotate': { label: 'Add notes to messages', detail: 'Banners at the top of a message.' },
  'mail.post': { label: 'Post to your inbox', detail: 'Deliver its own messages, like digests.' },
  'drafts.create': { label: 'Write drafts', detail: 'Reply drafts you review and send.' },
  'mail.send': { label: 'Send replies', detail: 'In Autopilot, reply to senders on its own.', risky: true },
  'mail.forward': { label: 'Forward mail', detail: 'To addresses you approve.', risky: true },
  ai: { label: 'Use Workers AI', detail: 'Run models on your Cloudflare account.' },
  knowledge: { label: 'Use its knowledge', detail: 'Search the websites and documents you add.' },
  storage: { label: 'Keep data', detail: 'Its own private storage.' },
  notify: { label: 'Notify you', detail: 'powerbox notifications.' },
}

/** How a permission reads, including ones an edition adds. */
export const permissionText = (p: string) =>
  PERMISSION_TEXT[p as Permission] ?? clientEdition.permissions?.[p] ?? { label: p, detail: '' }

export const MODE_TEXT: Record<Mode, { label: string; detail: string }> = {
  off: { label: 'Off', detail: 'Doesn’t run.' },
  'dry-run': { label: 'Dry run', detail: 'Runs and logs what it would do, without changing anything.' },
  draft: { label: 'Draft', detail: 'Acts, but replies become drafts for you to send.' },
  autopilot: { label: 'Autopilot', detail: 'Acts and replies on its own, within the safety rules.' },
}

export const EVENT_TEXT: Record<EventName, string> = {
  'mail.received': 'New mail',
  'mail.beforeSend': 'Before you send',
  'mail.sent': 'After you send',
  schedule: 'On a schedule',
  command: 'Commands',
  panel: 'Message panel',
}

/** How an event reads, including ones an edition adds. */
export const eventText = (e: string) => EVENT_TEXT[e as EventName] ?? clientEdition.events?.[e] ?? e
