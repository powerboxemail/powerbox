import type { Store } from '@powerbox/storage'
import edition from '#edition'
import {
  DEFAULT_MCP_SETTINGS,
  type McpWorkspaceSettings,
} from '../mcp-permissions'
import { Problem } from './access'
import type { ApiKeyRecord } from './api-keys'
import type { Actor } from './edition'
import { recordSync } from './sync'

/**
 * Enterprise team mailbox access control and workspace settings.
 *
 * - Self-hosted (`!edition.member`): one owner, unrestricted access unless an
 *   address-scoped API key is used.
 * - Team workspaces (`edition.member` present):
 *   - Non-admin members strictly see ONLY addresses granted in `address_members`
 *     (fail-closed: zero rows = zero access).
 *   - Admins follow `workspace_settings.admin_mailbox_access`:
 *     - `'all'`: admins can access all workspace mailboxes.
 *     - `'assigned_only'`: even admins only see mailboxes assigned to them.
 * - A member can hold any number of addresses (exact addresses, `@domain`
 *   wildcards for domain/catch-all mail, or `*` for all workspace mail).
 */

export type AdminMailboxAccess = 'all' | 'assigned_only'
export type AddressKind = 'personal' | 'shared'
export type AddressAccess = 'full' | 'read_only'

export type WorkspaceSettings = {
  /** Whether workspace admins automatically see all mailboxes, or only assigned ones. */
  adminMailboxAccess: AdminMailboxAccess
  /** Deliver purely internal same-domain mail (and internal BCCs) directly without external SMTP. */
  directInternalDelivery: boolean
  powerappsEnabled: boolean
  /** Workspace-wide MCP server toggles and guardrails. */
  mcp: McpWorkspaceSettings
}

export const DEFAULT_WORKSPACE_SETTINGS: WorkspaceSettings = {
  adminMailboxAccess: 'all',
  directInternalDelivery: true,
  powerappsEnabled: true,
  mcp: { ...DEFAULT_MCP_SETTINGS },
}

export type AddressMember = {
  address: string
  userEmail: string
  access: AddressAccess
  isPrimary: boolean
  addedBy: string | null
  createdAt: number
}

export type AccessScope = {
  /** True when unrestricted (self-hosted owner, or unrestricted admin without key narrowing). */
  unrestricted: boolean
  /** Lowercase addresses readable by this actor. Empty + !unrestricted = zero access. */
  read: Set<string>
  /** Lowercase addresses where the actor has 'full' (read + mutate) access. */
  write: Set<string>
  /** Lowercase addresses the actor is allowed to send mail from. */
  send: Set<string>
  /** Actor's preferred primary address (if set and accessible). */
  primary: string | null
  /** True when the actor can read workspace-wide metadata (all domains, workspace blocks). */
  workspaceWide: boolean
  /** Wildcard grants held by this actor (used for dynamic catch-all visibility). */
  wildcards: { all: boolean; domains: Set<string> }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const DOMAIN_SCOPE_RE = /^@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/

const boolSetting = (raw: string | undefined, fallback: boolean) =>
  raw === '0' || raw === 'false'
    ? false
    : raw === '1' || raw === 'true'
      ? true
      : fallback

export async function getWorkspaceSettings(
  db: Store,
): Promise<WorkspaceSettings> {
  const rows = await db.all<{ key: string; value: string }>(
    'SELECT key, value FROM workspace_settings',
  )
  const map = new Map(rows.map((r) => [r.key, r.value]))
  const adminAccess = map.get('admin_mailbox_access')
  return {
    adminMailboxAccess:
      adminAccess === 'assigned_only' || adminAccess === 'all'
        ? adminAccess
        : DEFAULT_WORKSPACE_SETTINGS.adminMailboxAccess,
    powerappsEnabled: map.get('powerapps_enabled') !== '0',
    directInternalDelivery: boolSetting(
      map.get('direct_internal_delivery'),
      DEFAULT_WORKSPACE_SETTINGS.directInternalDelivery,
    ),
    mcp: {
      enabled: boolSetting(map.get('mcp_enabled'), DEFAULT_MCP_SETTINGS.enabled),
      allowAttachments: boolSetting(
        map.get('mcp_allow_attachments'),
        DEFAULT_MCP_SETTINGS.allowAttachments,
      ),
      allowTriage: boolSetting(
        map.get('mcp_allow_triage'),
        DEFAULT_MCP_SETTINGS.allowTriage,
      ),
      allowDestructive: boolSetting(
        map.get('mcp_allow_destructive'),
        DEFAULT_MCP_SETTINGS.allowDestructive,
      ),
      allowOtp: boolSetting(map.get('mcp_allow_otp'), DEFAULT_MCP_SETTINGS.allowOtp),
      allowAppDrafts: boolSetting(map.get('mcp_allow_app_drafts'), false),
      allowKnowledge: boolSetting(
        map.get('mcp_allow_knowledge'),
        DEFAULT_MCP_SETTINGS.allowKnowledge,
      ),
    },
  }
}

export type WorkspaceSettingsPatch = {
  adminMailboxAccess?: AdminMailboxAccess
  directInternalDelivery?: boolean
  powerappsEnabled?: boolean
  mcp?: Partial<McpWorkspaceSettings>
}

export async function updateWorkspaceSettings(
  db: Store,
  patch: WorkspaceSettingsPatch,
  actorEmail: string,
  now = Date.now(),
): Promise<WorkspaceSettings> {
  const writes: [string, string][] = []
  if (patch.adminMailboxAccess !== undefined) {
    if (
      patch.adminMailboxAccess !== 'all' &&
      patch.adminMailboxAccess !== 'assigned_only'
    )
      throw new Problem(400, 'Invalid adminMailboxAccess setting.')
    writes.push(['admin_mailbox_access', patch.adminMailboxAccess])
  }
  if (patch.directInternalDelivery !== undefined) {
    writes.push([
      'direct_internal_delivery',
      patch.directInternalDelivery ? '1' : '0',
    ])
  }
  if (patch.powerappsEnabled !== undefined)
    writes.push(['powerapps_enabled', patch.powerappsEnabled ? '1' : '0'])
  if (patch.mcp) {
    const mcpMap: [keyof McpWorkspaceSettings, string][] = [
      ['enabled', 'mcp_enabled'],
      ['allowAttachments', 'mcp_allow_attachments'],
      ['allowTriage', 'mcp_allow_triage'],
      ['allowDestructive', 'mcp_allow_destructive'],
      ['allowOtp', 'mcp_allow_otp'],
      ['allowAppDrafts', 'mcp_allow_app_drafts'],
      ['allowKnowledge', 'mcp_allow_knowledge'],
    ]
    for (const [field, key] of mcpMap) {
      if (patch.mcp[field] !== undefined) {
        writes.push([key, patch.mcp[field] ? '1' : '0'])
      }
    }
  }
  for (const [key, value] of writes) {
    await db.run(
      `INSERT INTO workspace_settings(key, value, updated_by, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_by=excluded.updated_by, updated_at=excluded.updated_at`,
      key,
      value,
      actorEmail,
      now,
    )
  }
  return getWorkspaceSettings(db)
}

type MemberRow = {
  address: string
  user_email: string
  access: AddressAccess
  is_primary: number
  added_by: string | null
  created_at: number
}

const toMember = (r: MemberRow): AddressMember => ({
  address: r.address.toLowerCase(),
  userEmail: r.user_email.toLowerCase(),
  access: r.access === 'read_only' ? 'read_only' : 'full',
  isPrimary: !!r.is_primary,
  addedBy: r.added_by ?? null,
  createdAt: r.created_at,
})

/** Lists address_members rows, optionally filtered to one address/scope. */
export async function listAddressMembers(
  db: Store,
  address?: string,
): Promise<AddressMember[]> {
  const rows = address
    ? await db.all<MemberRow>(
        'SELECT address, user_email, access, is_primary, added_by, created_at FROM address_members WHERE lower(address)=lower(?) ORDER BY user_email',
        address.trim(),
      )
    : await db.all<MemberRow>(
        'SELECT address, user_email, access, is_primary, added_by, created_at FROM address_members ORDER BY address, user_email',
      )
  return rows.map(toMember)
}

/** Lists all address_members rows granted to one member. */
export async function listMemberAddresses(
  db: Store,
  userEmail: string,
): Promise<AddressMember[]> {
  const rows = await db.all<MemberRow>(
    'SELECT address, user_email, access, is_primary, added_by, created_at FROM address_members WHERE lower(user_email)=lower(?) ORDER BY is_primary DESC, address',
    userEmail.trim(),
  )
  return rows.map(toMember)
}

/** Grants a member access to an address, `@domain` wildcard, or `*`. */
export async function setAddressMember(
  db: Store,
  input: {
    address: string
    userEmail: string
    access?: AddressAccess
    isPrimary?: boolean
  },
  addedBy: string,
  now = Date.now(),
): Promise<AddressMember> {
  const address = input.address.trim().toLowerCase()
  const userEmail = input.userEmail.trim().toLowerCase()
  const access: AddressAccess = input.access === 'read_only' ? 'read_only' : 'full'
  if (!EMAIL_RE.test(userEmail) || userEmail.length > 254)
    throw new Problem(400, 'Choose a valid member email.')
  if (address === '*') {
    // Workspace-wide wildcard grant.
  } else if (address.startsWith('@')) {
    if (!DOMAIN_SCOPE_RE.test(address))
      throw new Problem(400, 'Choose a valid @domain scope.')
    const domain = address.slice(1)
    const [exists] = await db.all('SELECT 1 FROM domains WHERE name=?', domain)
    if (!exists) throw new Problem(404, `Domain ${domain} is not connected.`)
  } else {
    if (!EMAIL_RE.test(address) || address.length > 254)
      throw new Problem(400, 'Choose a valid mailbox address.')
    const [exists] = await db.all(
      'SELECT 1 FROM addresses WHERE lower(address)=?',
      address,
    )
    if (!exists) throw new Problem(404, `Address ${address} does not exist.`)
  }
  const isPrimary = input.isPrimary && !address.startsWith('@') && address !== '*' ? 1 : 0
  if (isPrimary) {
    await db.run(
      'UPDATE address_members SET is_primary=0 WHERE lower(user_email)=?',
      userEmail,
    )
  }
  await db.run(
    `INSERT INTO address_members(address, user_email, access, is_primary, added_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(address, user_email) DO UPDATE SET
       access=excluded.access,
       is_primary=CASE WHEN excluded.is_primary=1 THEN 1 ELSE address_members.is_primary END,
       added_by=excluded.added_by`,
    address,
    userEmail,
    access,
    isPrimary,
    addedBy,
    now,
  )
  await recordSync(db, 'address', address, 'upsert', {
    memberAdded: userEmail,
    access,
  }, now, { address })
  return {
    address,
    userEmail,
    access,
    isPrimary: !!isPrimary,
    addedBy,
    createdAt: now,
  }
}

/**
 * Revokes a member's grant for an address/scope and unassigns any open thread
 * assignments they can no longer access.
 */
export async function removeAddressMember(
  db: Store,
  address: string,
  userEmail: string,
  now = Date.now(),
): Promise<{ removed: boolean; unassignedThreads: number }> {
  const cleanAddress = address.trim().toLowerCase()
  const cleanUser = userEmail.trim().toLowerCase()
  const removed =
    (await db.run(
      'DELETE FROM address_members WHERE lower(address)=? AND lower(user_email)=?',
      cleanAddress,
      cleanUser,
    )) > 0
  if (!removed) return { removed: false, unassignedThreads: 0 }

  // Unassign any threads assigned to this user that they no longer have access to.
  const remaining = await listMemberAddresses(db, cleanUser)
  const hasAll = remaining.some((m) => m.address === '*')
  let unassignedThreads = 0
  if (!hasAll) {
    const exact = new Set(
      remaining
        .filter((m) => m.address !== '*' && !m.address.startsWith('@'))
        .map((m) => m.address),
    )
    const domains = new Set(
      remaining
        .filter((m) => m.address.startsWith('@'))
        .map((m) => m.address.slice(1)),
    )
    const assigned = await db.all<{ thread_id: string; address: string }>(
      `SELECT DISTINCT ta.thread_id, lower(m.address) address
       FROM thread_assignments ta
       JOIN messages m ON m.thread_id = ta.thread_id
       WHERE lower(ta.assignee_email) = ?`,
      cleanUser,
    )
    const orphaned = assigned.filter((row) => {
      const dom = row.address.split('@')[1] ?? ''
      return !exact.has(row.address) && !domains.has(dom)
    })
    if (orphaned.length) {
      const ids = [...new Set(orphaned.map((o) => o.thread_id))]
      unassignedThreads = await db.run(
        `DELETE FROM thread_assignments WHERE thread_id IN (SELECT value FROM json_each(?))`,
        JSON.stringify(ids),
      )
      for (const o of orphaned) {
        await recordSync(db, 'assignment', o.thread_id, 'delete', null, now, {
          address: o.address,
        })
      }
    }
  }
  await recordSync(
    db,
    'address',
    cleanAddress,
    'upsert',
    { memberRemoved: cleanUser },
    now,
    { address: cleanAddress },
  )
  return { removed: true, unassignedThreads }
}

/**
 * Migration helper for existing Cloud workspaces: backfills explicit
 * `address_members` grants for every existing member across all current
 * addresses (or wildcard `'*'`) so workspaces switch cleanly to strict
 * fail-closed access control without losing existing access.
 */
export async function migrateWorkspaceMembers(
  db: Store,
  memberEmails: readonly string[],
  actorEmail = 'system-migration',
  mode: 'existing_addresses' | 'wildcard' = 'existing_addresses',
  now = Date.now(),
): Promise<{ granted: number }> {
  const uniqueMembers = [
    ...new Set(memberEmails.map((e) => e.trim().toLowerCase()).filter(Boolean)),
  ]
  if (!uniqueMembers.length) return { granted: 0 }
  const targets =
    mode === 'wildcard'
      ? ['*']
      : (
          await db.all<{ address: string }>(
            'SELECT lower(address) address FROM addresses ORDER BY address',
          )
        ).map((r) => r.address)
  let granted = 0
  for (const userEmail of uniqueMembers) {
    for (let i = 0; i < targets.length; i++) {
      const changed = await db.run(
        `INSERT INTO address_members(address, user_email, access, is_primary, added_by, created_at)
         VALUES (?, ?, 'full', ?, ?, ?)
         ON CONFLICT(address, user_email) DO NOTHING`,
        targets[i],
        userEmail,
        mode === 'existing_addresses' && i === 0 ? 1 : 0,
        actorEmail,
        now,
      )
      granted += changed
    }
  }
  return { granted }
}

/**
 * Checks whether `userEmail` has access to `address` in this workspace.
 * Used for thread assignment validation and scoped Web Push delivery.
 */
export async function canUserAccessAddress(
  db: Store,
  userEmail: string,
  address: string,
  options: { isAdmin?: boolean; settings?: WorkspaceSettings } = {},
): Promise<boolean> {
  const cleanUser = userEmail.trim().toLowerCase()
  const cleanAddress = address.trim().toLowerCase()
  const domain = cleanAddress.split('@')[1] ?? ''
  if (!edition.member) return true
  const settings = options.settings ?? (await getWorkspaceSettings(db))
  if (options.isAdmin && settings.adminMailboxAccess === 'all') return true
  const [hit] = await db.all(
    `SELECT 1 FROM address_members
     WHERE lower(user_email) = ? AND lower(address) IN (?, ?, '*')
     LIMIT 1`,
    cleanUser,
    cleanAddress,
    '@' + domain,
  )
  return !!hit
}

/**
 * Lists member emails that explicitly hold access to `address` in `address_members`
 * (including `@domain` and `*` grants).
 */
export async function memberEmailsForAddress(
  db: Store,
  address: string,
): Promise<Set<string>> {
  const clean = address.trim().toLowerCase()
  const domain = clean.split('@')[1] ?? ''
  const rows = await db.all<{ user_email: string }>(
    `SELECT DISTINCT lower(user_email) user_email FROM address_members
     WHERE lower(address) IN (?, ?, '*')`,
    clean,
    '@' + domain,
  )
  return new Set(rows.map((r) => r.user_email))
}

/**
 * Resolves the effective fail-closed `AccessScope` for an authenticated actor
 * (and optional API key).
 */
export async function resolveAccessScope(
  db: Store,
  actor: Actor,
  apiKey?: ApiKeyRecord,
): Promise<AccessScope> {
  const team = !!edition.member
  const actorExplicit =
    actor.addresses !== undefined
      ? new Set(actor.addresses.map((a) => a.trim().toLowerCase()).filter(Boolean))
      : null
  const keyExplicit =
    apiKey && apiKey.addresses !== null
      ? new Set(apiKey.addresses.map((a) => a.trim().toLowerCase()).filter(Boolean))
      : null
  const canSendGlobally =
    actor.send && (!apiKey || apiKey.mode === 'send-guarded')

  let unrestricted = false
  let read = new Set<string>()
  let write = new Set<string>()
  let primary: string | null = null
  const wildcards = { all: false, domains: new Set<string>() }

  if (!team) {
    // Self-hosted single owner: unrestricted unless narrowed by explicit actor.addresses.
    if (actorExplicit) {
      read = new Set(actorExplicit)
      write = new Set(actorExplicit)
    } else {
      unrestricted = true
    }
  } else {
    const settings = await getWorkspaceSettings(db)
    if (actor.admin && settings.adminMailboxAccess === 'all' && !actorExplicit) {
      unrestricted = true
    } else {
      const [grants, knownRows] = await Promise.all([
        listMemberAddresses(db, actor.email),
        db.all<{ address: string }>('SELECT lower(address) address FROM addresses'),
      ])
      const known = knownRows.map((r) => r.address)
      for (const g of grants) {
        if (g.address === '*') {
          wildcards.all = true
          for (const a of known) {
            read.add(a)
            if (g.access === 'full') write.add(a)
          }
        } else if (g.address.startsWith('@')) {
          const dom = g.address.slice(1)
          wildcards.domains.add(dom)
          for (const a of known) {
            if (a.endsWith('@' + dom)) {
              read.add(a)
              if (g.access === 'full') write.add(a)
            }
          }
        } else {
          read.add(g.address)
          if (g.access === 'full') write.add(g.address)
          if (g.isPrimary && !primary) primary = g.address
        }
      }
      if (actorExplicit) {
        // When an edition supplies explicit addresses (e.g. keyActor or custom edition),
        // intersect with DB grants if any exist, or honor explicit addresses for key actors.
        if (apiKey) {
          // For API keys, `actor.addresses` came from `keyActor` (handled below via keyExplicit).
        } else if (grants.length) {
          read = new Set([...read].filter((a) => actorExplicit.has(a)))
          write = new Set([...write].filter((a) => actorExplicit.has(a)))
        } else {
          read = new Set(actorExplicit)
          write = new Set(actorExplicit)
        }
      }
    }
  }

  // Narrow by API key address allowlist (if the key is address-scoped).
  if (keyExplicit) {
    if (unrestricted) {
      unrestricted = false
      read = new Set(keyExplicit)
      write = new Set(keyExplicit)
    } else {
      read = new Set([...read].filter((a) => keyExplicit.has(a)))
      write = new Set([...write].filter((a) => keyExplicit.has(a)))
    }
    wildcards.all = false
    wildcards.domains.clear()
  }

  // API key mode: read-only keys cannot mutate or send; draft-only keys can mutate
  // non-destructive mail state (like trash/archive) per existing contract, but cannot send.
  if (apiKey?.mode === 'read-only') {
    write = new Set()
  }

  const send = canSendGlobally ? new Set(write) : new Set<string>()
  if (primary && !read.has(primary)) primary = null

  return {
    unrestricted,
    read,
    write,
    send,
    primary,
    workspaceWide: unrestricted && !keyExplicit,
    wildcards,
  }
}

export function canReadAddress(scope: AccessScope, address: string): boolean {
  const clean = address.trim().toLowerCase()
  if (scope.unrestricted || scope.wildcards.all) return true
  if (scope.read.has(clean)) return true
  const dom = clean.split('@')[1] ?? ''
  return !!dom && scope.wildcards.domains.has(dom)
}

export function canWriteAddress(scope: AccessScope, address: string): boolean {
  const clean = address.trim().toLowerCase()
  if (scope.unrestricted) return true
  return scope.write.has(clean)
}

export function canSendFromAddress(
  scope: AccessScope,
  actor: Actor,
  address: string,
): boolean {
  if (!actor.send) return false
  const clean = address.trim().toLowerCase()
  if (scope.unrestricted) return true
  return scope.send.has(clean)
}

export function assertReadAddress(
  scope: AccessScope,
  address: string,
  status = 404,
): void {
  if (!canReadAddress(scope, address)) {
    throw new Problem(
      status,
      status === 404
        ? 'Message not found.'
        : `You do not have access to ${address}.`,
    )
  }
}

export function assertWriteAddress(scope: AccessScope, address: string): void {
  if (!canWriteAddress(scope, address)) {
    throw new Problem(
      403,
      canReadAddress(scope, address)
        ? `You have read-only access to ${address}.`
        : `You do not have access to ${address}.`,
    )
  }
}

export function assertSendAddress(
  scope: AccessScope,
  actor: Actor,
  address: string,
): void {
  if (!actor.send)
    throw new Problem(403, 'You do not have permission to send mail.')
  if (!canSendFromAddress(scope, actor, address)) {
    throw new Problem(
      403,
      canReadAddress(scope, address)
        ? `You do not have permission to send from ${address}.`
        : `You do not have access to ${address}.`,
    )
  }
}

/**
 * Returns a SQL WHERE fragment (`sql`, `args`) restricting `column` to the
 * actor's readable addresses. Fail-closed (`1=0`) when the actor has zero
 * assigned addresses.
 */
export function addressSql(
  scope: AccessScope,
  column = 'address',
): { sql: string; args: string[] } | null {
  if (scope.unrestricted || scope.wildcards.all) return null
  const exact = [...scope.read]
  const domains = [...scope.wildcards.domains]
  if (!exact.length && !domains.length) return { sql: '1=0', args: [] }
  if (!domains.length && exact.length === 1) {
    return { sql: `lower(${column}) = ?`, args: [exact[0]] }
  }
  if (!domains.length) {
    return {
      sql: `lower(${column}) IN (SELECT value FROM json_each(?))`,
      args: [JSON.stringify(exact)],
    }
  }
  const parts: string[] = []
  const args: string[] = []
  if (exact.length) {
    parts.push(`lower(${column}) IN (SELECT value FROM json_each(?))`)
    args.push(JSON.stringify(exact))
  }
  parts.push(
    `substr(lower(${column}), instr(lower(${column}), '@') + 1) IN (SELECT value FROM json_each(?))`,
  )
  args.push(JSON.stringify(domains))
  return { sql: `(${parts.join(' OR ')})`, args }
}

/**
 * Returns the actor's allowed readable addresses as a sorted lowercase array,
 * or `null` when unrestricted.
 */
export function scopeAddressesList(scope: AccessScope): string[] | null {
  if (scope.unrestricted || scope.wildcards.all) return null
  return [...scope.read].sort()
}
