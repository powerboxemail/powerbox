import clientEdition from '#edition/client'
import type {
  Card,
  CardAction,
  CardItem,
  CardTable,
  Command,
  EventName,
  Icon,
  Manifest,
  Mode,
  Permission,
  SettingField,
  Tone,
  Widget,
} from '@powerbox/powerapps'

export type {
  Card,
  CardAction,
  CardItem,
  CardTable,
  Command,
  EventName,
  Icon,
  Manifest,
  Mode,
  Permission,
  SettingField,
  Tone,
  Widget,
}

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
  /** It can run on mail you already have. */
  past: boolean
  events: EventName[]
  widgets: Widget[]
  /** It puts short labels on messages in the message list. */
  chips: boolean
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

/** An app going through mail from before it was installed. */
export type PastRun = {
  id: string
  state: 'running' | 'done' | 'stopped'
  total: number
  seen: number
  acted: number
  failed: number
  note: string | null
  createdAt: number
  updatedAt: number
}

/** A message an app still has to handle, or couldn't. */
export type PendingWork = {
  event: string
  messageId: string
  threadId: string | null
  folder: string | null
  subject: string | null
  state: 'waiting' | 'failed'
  attempts: number
  at: number
  error: string | null
}

/** What an app shows on its own page. */
export type AppHome = {
  cards: Card[]
  links: Record<string, { threadId: string; folder: string }>
  error: string | null
}

export type TemplateSummary = {
  id: string
  name: string
  description: string
  icon: Icon | null
  events: EventName[]
  widgets: Widget[]
  chips: boolean
  commands: Command[]
  gate: boolean
  permissions: Permission[]
  network: string[]
  settings: SettingField[]
}

export type AppsOverview = {
  providers: {
    id: string
    name: string
    available: boolean
    host?: string | null
    model?: string | null
    code?: string | null
  }[]
  metrics: {
    runs: number
    errors: number
    averageMs: number
    waiting: number
    providers: {
      provider: string
      purpose: 'app' | 'learning' | 'builder'
      calls: number
      errors: number
      tokens: number
      averageMs: number
    }[]
  }
  apps: AppSummary[]
  templates: TemplateSummary[]
  config: {
    provider: string
    paused: boolean
    timezone: string
    quarantineDays: number
    models: { text: string; code: string; embedding: string }
    defaults: { text: string; code: string; embedding: string }
  }
  bindings: { loader: boolean; ai: boolean; vectorize: boolean; queue: boolean }
  /** The chat model's own service, when it isn't Workers AI. */
  outside: { host: string; model: string } | null
  builds: {
    id: string
    appId: string | null
    title: string
    updatedAt: number
  }[]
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

export type Lesson = {
  id: string
  fact: string
  origin: 'owner' | 'learned' | 'app'
  created_at: number
}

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
  /** Messages waiting to be tried again, and ones that failed. */
  waiting: number
  failed: number
  past: boolean
  pastRun: PastRun | null
}

export type OutcomeStatus =
  'applied' | 'dry-run' | 'downgraded' | 'blocked' | 'failed' | 'undone'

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
  submittedByMcp?: boolean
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

export type PanelGroup = {
  app: string
  name: string
  icon: Icon | null
  gate: boolean
  cards: Card[]
  links?: AppHome['links']
  error: string | null
}

/** A short label an app puts on a message in the message list. */
export type AppChip = { app: string; text: string; tone: Tone | null }

/** A message being written, as apps are asked about it. */
export type Writing = {
  id: string
  from: string
  to: string
  cc: string
  bcc: string
  subject: string
  /** What the owner typed, and what's selected, as HTML. */
  written: string
  selection: string
  attachments: string[]
  parent: string | null
}

/** What an app wrote for the message being written. */
export type Writes = {
  text?: string
  replace?: 'selection' | 'message'
  subject?: string
}

type PlacedApp = { id: string; name: string; icon: Icon | null; gate: boolean }

/** A widget on your Home. */
export type HomeWidget = { app: string; widget: string; size: 'small' | 'wide' }

/** A widget one of your apps offers. */
export type AppWidget = {
  app: string
  name: string
  icon: Icon | null
  gate: boolean
  id: string
  title: string
  size: 'small' | 'wide'
}

/** Where you show apps. */
export type AppPlaces = {
  /** In your sidebar, with the number each one shows. */
  sidebar: (PlacedApp & { badge: number; tone: Tone | null })[]
  /** Apps with something to show beside messages. */
  side: (PlacedApp & { hidden: boolean })[]
  /** Apps that label messages in the message list. */
  inbox: (PlacedApp & { hidden: boolean })[]
  /** Apps that help while you write, and what they can do. */
  compose: (PlacedApp & {
    hidden: boolean
    addresses: string[]
    /** It also shows cards there. */
    cards: boolean
    commands: Pick<Command, 'id' | 'label' | 'needs'>[]
  })[]
  /** Everything there is to put on Home or keep floating. */
  widgets: AppWidget[]
  /** What's on your Home, in order. */
  home: HomeWidget[]
}

export type AppCommand = Command & {
  app: string
  appName: string
  addresses: string[]
}

export type Note = {
  id: number
  app: string
  appName: string
  tone: Tone
  title: string
  body: string | null
  at: number
}

/** How much a permission lets an app do, from looking to acting for you. */
export type PermissionGroup = 'read' | 'act' | 'send'

export const PERMISSION_GROUPS: { id: PermissionGroup; label: string }[] = [
  { id: 'read', label: 'What it can see' },
  { id: 'act', label: 'What it can do' },
  { id: 'send', label: 'What it can send for you' },
]

type PermissionInfo = {
  label: string
  detail: string
  risky?: boolean
  group?: PermissionGroup
}

/** Wording that depends on where powerbox runs; an edition can replace it. */
export const appsCopy = {
  runtime:
    'Each app runs in its own sandbox on your Cloudflare account and can only do what you allow.',
  ai: 'Run AI models on your Cloudflare account.',
  ...clientEdition.appsCopy,
}

export const PERMISSION_TEXT: Record<Permission, PermissionInfo> = {
  'mail.read': {
    label: 'Read messages',
    detail: 'The text and links of the mail it handles.',
    group: 'read',
  },
  'mail.search': {
    label: 'Search your mail',
    detail: 'Look up other messages to the same addresses.',
    group: 'read',
  },
  knowledge: {
    label: 'Use what you teach it',
    detail: 'Search the websites and documents you add.',
    group: 'read',
  },
  'mail.organize': {
    label: 'Organize mail',
    detail: 'Label, archive, quarantine, star and mark read.',
    group: 'act',
  },
  'mail.annotate': {
    label: 'Add notes to messages',
    detail: 'A banner at the top of a message.',
    group: 'act',
  },
  'mail.post': {
    label: 'Put messages in your inbox',
    detail: 'Its own messages, like a digest.',
    group: 'act',
  },
  'drafts.create': {
    label: 'Write drafts',
    detail: 'Replies you review and send yourself.',
    group: 'act',
  },
  ai: { label: 'Use AI', detail: appsCopy.ai, group: 'act' },
  storage: {
    label: 'Remember things',
    detail: 'Its own private storage.',
    group: 'act',
  },
  notify: {
    label: 'Notify you',
    detail: 'A powerbox notification.',
    group: 'act',
  },
  'mail.send': {
    label: 'Send replies',
    detail: 'Reply to senders on its own, in Autopilot.',
    risky: true,
    group: 'send',
  },
  'mail.forward': {
    label: 'Forward mail',
    detail: 'Only to addresses you approve.',
    risky: true,
    group: 'send',
  },
}

/** How a permission reads, including ones an edition adds. */
export const permissionText = (p: string): PermissionInfo =>
  PERMISSION_TEXT[p as Permission] ??
  clientEdition.permissions?.[p] ?? { label: p, detail: '' }

export const MODE_TEXT: Record<Mode, { label: string; detail: string }> = {
  off: { label: 'Off', detail: 'Doesn’t run.' },
  'dry-run': {
    label: 'Test only',
    detail: 'Runs and shows what it would do in Activity. Nothing changes.',
  },
  draft: {
    label: 'Drafts',
    detail: 'Acts on your mail, and writes replies as drafts for you to send.',
  },
  autopilot: {
    label: 'Autopilot',
    detail:
      'Acts on your mail and sends replies on its own, within the safety rules.',
  },
}

/** Events that run without anyone asking: mail arriving, sending, a schedule. */
const AUTOMATIC: EventName[] = [
  'mail.received',
  'mail.beforeSend',
  'mail.sent',
  'schedule',
]

type ModeSubject = {
  requested?: Permission[]
  permissions?: Permission[]
  events: EventName[]
}

/**
 * The modes worth offering an app. Drafts and Autopilot differ only for apps
 * that send; for the rest, Autopilot is plainly On. Apps that only answer
 * when asked (panels, commands) are just on or off.
 */
export function modesFor(app: ModeSubject): Mode[] {
  const asked = app.requested ?? app.permissions ?? []
  if (!app.events.some((e) => AUTOMATIC.includes(e)))
    return ['off', 'autopilot']
  if (asked.includes('mail.send'))
    return ['off', 'dry-run', 'draft', 'autopilot']
  return ['off', 'dry-run', 'autopilot']
}

/** How a mode reads for this app. */
export function modeText(mode: Mode, app: ModeSubject) {
  const asked = app.requested ?? app.permissions ?? []
  if (mode === 'autopilot' && !asked.includes('mail.send'))
    return {
      label: 'On',
      detail: app.events.some((e) => e !== 'schedule' && AUTOMATIC.includes(e))
        ? 'Acts on your mail as it arrives.'
        : app.events.includes('schedule')
          ? 'Runs on its schedule.'
          : 'Ready when you open a message or run a command.',
    }
  return MODE_TEXT[mode]
}

/** Where a new app starts: Test only when it acts on its own, else On. */
export const startMode = (app: ModeSubject): Mode =>
  modesFor(app).includes('dry-run') ? 'dry-run' : 'autopilot'

export const EVENT_TEXT: Record<EventName, string> = {
  'mail.received': 'New mail',
  'mail.review': 'Second look',
  'mail.beforeSend': 'Before you send',
  'mail.sent': 'After you send',
  schedule: 'On a schedule',
  command: 'Commands',
  panel: 'Message panel',
  home: 'App page',
  widget: 'Widget',
  compose: 'While you write',
}

/** How an event reads, including ones an edition adds. */
export const eventText = (e: string) =>
  EVENT_TEXT[e as EventName] ?? clientEdition.events?.[e] ?? e
