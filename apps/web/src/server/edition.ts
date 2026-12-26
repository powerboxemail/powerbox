import type { Manifest } from '@powerbox/powerapps'
import type { Store } from '@powerbox/storage'
import type { Settings } from './access'
import type { Account } from './accounts'
import type { AppsRuntime } from './apps/runner'
import type { AuditEntry } from './audit'
import type { Checks, DnsRecord, DomainRow } from './domains'
import type { SendInput } from './mail'
import type { MailTransport } from './transport'

/** Who is making a request, and what they may do. */
export type Actor = {
  email: string
  admin: boolean
  send: boolean
  id?: string
  name?: string
  addresses?: readonly string[]
}

/** What an edition can limit in a workspace. */
export type Limited = 'domains' | 'addresses' | 'apps'

/**
 * The most of each thing a workspace may have. A missing number means no
 * limit. `aiCallsPerDay` caps the AI chat calls its apps and the app
 * builder make in a UTC day, all together. `hint` follows the message when
 * a limit is reached, such as where to upgrade.
 */
export type Limits = Partial<Record<Limited, number>> & {
  aiCallsPerDay?: number
  catchAll?: boolean
  storageBytes?: number
  sendsPerDay?: number
  maxRecipientsPerMessage?: number
  seats?: number
  hint?: string
}

/** Custom DNS provisioning and verification for non-Cloudflare mail pipelines. */
export type DomainProvider = {
  records(domain: string, report?: string): DnsRecord[]
  check(db: Store, row: DomainRow, account: Account): Promise<Checks>
  provision?(db: Store, row: DomainRow, env: Settings): Promise<void>
  disconnect?(db: Store, row: DomainRow, env: Settings): Promise<void>
}

/** What powerbox knows when it looks for the workspace some work belongs to. */
export type Scope =
  /** A browser or relay request. */
  | { request: Request }
  /** Mail from Email Routing, by envelope sender and recipient. */
  | { email: { from: string; to: string } }
  /** Queued jobs and app Workers, by the workspace ID they were tagged with. */
  | { id: string | undefined }

/** A built-in app, as source. */
export type Template = {
  id: string
  manifest: Manifest
  code: string
  hash: string
}

/** What an edition adds to Powerapps. Every part is optional. */
export type EditionApps = {
  /**
   * Whether apps are on for a workspace. Without this, they're on only when
   * the Worker's `APPS` variable is `on`. See `appsEnabled`.
   */
  enabled?(env: Settings): boolean | Promise<boolean>
  /** Permissions apps may ask for besides core's, like `ui.views`. */
  permissions?: readonly string[]
  /**
   * Checks what a manifest adds under `contributes` and returns it as the
   * edition stores it. Throws a `Problem` (400) when it's wrong. Without
   * this, apps that contribute anything are refused.
   */
  contributes?(value: unknown, manifest: Manifest): unknown
  /** Source of the edition.js module every app Worker loads (see RuntimeExtension). */
  runtime?: string
  /** More built-in apps. One with a core app's id replaces it. */
  templates?: readonly Template[]
  /** Added to the app builder's reference, after core's guide. */
  guide?: string
  /**
   * Workers AI models to use when a workspace hasn't picked its own, in
   * place of core's: `text` for apps, `code` for the app builder.
   */
  models?: { text?: string; code?: string }
}

/** A signed-in request to one of the edition's own endpoints. */
export type EditionRequest = {
  env: Settings
  actor: Actor
  apps: AppsRuntime
  /** Whether apps are on for this workspace. Off, the edition shows none of theirs. */
  appsEnabled: boolean
  /** Adds an entry to the workspace's audit log, as the person signed in. Never throws. */
  audit(entry: AuditEntry): Promise<void>
}

/**
 * Decides how one deployment of powerbox hosts workspaces and signs people
 * in. Core code imports the edition as `#edition`. This repository maps it to
 * the self-hosted edition (one owner, one workspace, the Worker's own
 * bindings), and another build can alias it to its own.
 *
 * A workspace is the `Settings` powerbox runs with: the Worker's env with
 * bindings and variables for that workspace. Every binding in it must see
 * only that workspace's data, and `WORKSPACE_ID` must name it whenever the
 * Worker hosts more than one, so queued jobs and app Workers find their way
 * back to it.
 */
export interface Edition {
  /**
   * Requests the edition answers itself, before powerbox picks a workspace:
   * its own sign-up or billing endpoints, say. Return nothing to pass the
   * request on.
   */
  route?(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response | undefined>
  /** The workspace some work belongs to, or null when there's none. */
  workspace(scope: Scope, env: Env): Promise<Settings | null>
  /** Every workspace, for scheduled housekeeping. */
  workspaces(env: Env): AsyncIterable<Settings>
  /** Handles `/api/auth/*` for a workspace. */
  auth(request: Request, env: Settings): Promise<Response>
  /** Who's signed in to a workspace. Throws a `Problem` (401 or 403) otherwise. */
  identity(request: Request, env: Settings): Promise<Actor>
  /**
   * Optional live workspace membership & role lookup by email, used when
   * verifying or refreshing native Bearer device tokens so removed members
   * lose access immediately and non-admins never escalate to admin.
   * Provide it when more than one person can share a workspace: without it,
   * powerbox hides what's only for teams, like assigning conversations.
   */
  member?(email: string, env: Settings): Promise<Actor | null>
  /**
   * How many domains, addresses (added by people, not catch-all) and apps a
   * workspace may have, checked each time one is added. Omit for no limits.
   */
  limits?(env: Settings): Promise<Limits>
  /**
   * The edition's own endpoints under `/api/edition/`, for people signed in
   * to a workspace. powerbox has already checked the session, the origin of
   * POSTs and their size. Return nothing for paths it doesn't know (404).
   */
  api?(request: Request, context: EditionRequest): Promise<Response | undefined>
  /** What the edition adds to Powerapps. */
  apps?: EditionApps
  /**
   * Optional custom outbound transport for a workspace (e.g. Cloud Free/Paid
   * sending pools). Return undefined to use core's Cloudflare/relay transport.
   */
  transport?(
    env: Settings,
    account: Account,
    draft: SendInput,
  ): Promise<MailTransport | undefined>
  /**
   * Optional pre-send check (e.g. Cloud abuse circuit breakers or verified-
   * domain requirements). Throw a `Problem` to refuse the send.
   */
  beforeSend?(env: Settings, actor: Actor, draft: SendInput): Promise<void>
  /**
   * Optional domain DNS provider (e.g. Cloud any-registrar MX + SES DKIM).
   * Omit to use core's Cloudflare Email Routing/Sending checks and records.
   */
  domainProvider?(env: Settings): DomainProvider | undefined
  /**
   * Whether a workspace's main account is the Cloudflare account powerbox
   * runs on, where domains deliver straight to the Worker and send with its
   * EMAIL binding. True when omitted. An edition that hosts workspaces on
   * its own account sets it false: that account isn't theirs, so they
   * connect domains only through Cloudflare accounts they add.
   *
   * A function decides it per workspace: an edition can give the one
   * workspace that runs its own domain a main account, and no other.
   */
  mainAccount?: boolean | ((env: Settings) => boolean)
  /**
   * The address a workspace's API and MCP server answer at, like
   * `https://acme.example.com`. Set it when the page can be open at an address
   * several workspaces share: an API key alone doesn't pick one there. Omit
   * it and settings show the address the page is open at.
   */
  apiOrigin?(env: Settings): string | undefined
}
