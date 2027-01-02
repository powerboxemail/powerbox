import type { AppChip, Note } from './apps-model'
import type { McpWorkspaceSettings } from './mcp-permissions'

/** Conversations per page of a mail list. */
export const LIST_PAGE_SIZE = 40

export type Folder =
  | 'inbox'
  | 'starred'
  | 'sent'
  | 'drafts'
  | 'scheduled'
  | 'archive'
  | 'outbox'
  | 'quarantine'
  | 'snoozed'
  | 'trash'
export type Mail = {
  id: string
  address: string
  folder: string
  sender: string
  sender_name?: string | null
  recipient: string
  subject: string
  body: string
  created_at: number
  unread: number
  starred: number
  delivery: string
  thread_id: string
  reply_to: string | null
  attachments: string
  /** Labels apps (or you) gave the message. */
  labels?: string[]
  /** Banners apps added, in a conversation. */
  notes?: Note[]
  /** Search hits, with matches between \u0002 and \u0003. */
  hit_subject?: string
  hit_body?: string
  /** When a snoozed message comes back. */
  snoozed_until?: number | null
  /** When a snoozed message returned to the inbox. */
  woke_at?: number | null
  /** In a conversation: you sent it (it has no received original). */
  outgoing?: boolean
  /** In a conversation: its sender is blocked. */
  blocked?: boolean
  /** In a conversation: who it was addressed and copied to, when known. */
  to?: string[]
  cc?: string[]
  /** In a conversation: who sent it from a shared inbox, when known. */
  sent_by?: string | null
  /** In a conversation: its attachments, in order, when known. */
  files?: { name: string; type: string; size: number }[]
}
/** A row of the list: one conversation, shown by its newest matching message. */
export type Conversation = Mail & {
  count: number
  /** Who wrote, oldest first; '' is you. */
  people: string[]
  files: number
  labels: string[]
  /** What apps say about it, one short label each. */
  chips?: AppChip[]
  muted: boolean
  assignee?: string | null
}
export type Readiness = 'ready' | 'action' | 'unknown'
export type DomainSummary = {
  name: string
  zone: string | null
  apex: boolean
  simulated: boolean
  catchAll: boolean
  checkedAt: number | null
  account: string
  receiving: Readiness
  sending: Readiness
  security: Readiness
}
export type Identity = {
  address: string
  display_name: string | null
  source: string
  active: number
  signature?: string | null
  kind?: 'personal' | 'shared'
  canSend?: boolean
  memberCount?: number
}
export type WorkspaceSettings = {
  adminMailboxAccess: 'all' | 'assigned_only'
  directInternalDelivery: boolean
  powerappsEnabled?: boolean
  mcp?: McpWorkspaceSettings
}
export type Check = { ok: boolean | null; detail: string }
export type DnsRecord = {
  type: 'MX' | 'TXT' | 'CNAME'
  name: string
  content: string
  priority?: string
  purpose: 'receiving' | 'sending' | 'security'
}
export type DomainDetail = DomainSummary & {
  checks: Partial<Record<string, Check>>
  records: DnsRecord[]
  addresses: Identity[]
  automated: boolean
  worker: string
  accountLabel: string
  homeAccount: boolean
}
export type AccountSummary = {
  id: string
  label: string
  home: boolean
  worker: string
  relayUrl: string | null
  automated: boolean
  tokenFromEnv: boolean
  cloudflareAccount: string | null
  managed: boolean
  relayVersion: string | null
  updateAvailable: boolean
  latestVersion: string
  rotating: boolean
  fallback: string | null
  tokenExpiresAt: number | null
  state: Readiness
  checkedAt: number | null
  lastInboundAt: number | null
  domains: number
}
export type AccountDetail = AccountSummary & {
  checks: Partial<Record<string, Check>>
  domainNames: string[]
  setup: { name: string; file: string; command: string } | null
  activity: {
    at: number
    actor: string
    action: string
    detail: string | null
  }[]
  /** Something the last change couldn't finish, to show the owner. */
  notice: string | null
}
export type CloudflareAccountChoice = {
  id: string
  name: string
  /** powerbox account already using it, if any. */
  connected: string | null
  /** powerbox itself runs here, so it joins the main account. */
  host: boolean
}
export type Session = {
  email: string
  admin: boolean
  send: boolean
  addresses: string[]
  identities: Identity[]
  domains: DomainSummary[]
  accounts: AccountSummary[]
  cloudflare: boolean
  /**
   * Whether powerbox runs on this workspace's own Cloudflare account, its
   * main account. Without one, domains connect only through added accounts.
   */
  mainAccount: boolean
  /** Whether apps are on for this workspace. Off, nothing of theirs shows. */
  apps: boolean
  appsAvailable?: boolean
  /** Whether others can share this workspace. If not, assigning is hidden. */
  team: boolean
  /** The signed-in member's default sending address, if configured. */
  primaryAddress?: string | null
  /** Configurable workspace-level behavior (admin mailbox access, direct delivery). */
  workspaceSettings?: WorkspaceSettings
  /** Where the API and MCP server answer, if not at the address on screen. */
  apiOrigin?: string
  /** Stored bytes across messages and draft uploads in this workspace. */
  storageUsed?: number
  /** Pictures chosen for addresses and people here: each one's id, by address. */
  pictures?: Record<string, string>
}
/** Someone this workspace writes with. */
export type Contact = { email: string; name: string | null }
export type Upload = { id: string; name: string; type: string; size: number }
export type Draft = {
  id: string
  from: string
  to: string
  cc: string
  bcc: string
  subject: string
  html: string
  parent?: string
  forward?: string
  version: number
  updatedAt: number
  attachments: Upload[]
  /** Set to go out later, so it can't be edited until that's cancelled. */
  scheduled?: { at: number; state: ScheduleState; error: string | null }
}
export type ScheduleState = 'scheduled' | 'sending' | 'failed'
export type DraftSummary = {
  id: string
  from: string
  to: string
  subject: string
  snippet: string
  updatedAt: number
}
export type ScheduledSummary = DraftSummary & {
  files: number
  sendAt: number
  state: ScheduleState
  error: string | null
  /** When it's tried again, after a failure that may pass. */
  retryAt: number | null
}
/** Sanitized message HTML from /api/message. */
export type RenderedMail = {
  html: string
  blocked: number
  trackers: number
  remote: boolean
  trusted: boolean
  /** No colours of its own: shown in the app theme rather than on white. */
  adaptive: boolean
}
