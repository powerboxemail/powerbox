import type { Store } from '@powerbox/storage'
import {
  sanitizeKeyPermissions,
  type ApiKeyMode,
  type McpKeyPermissions,
} from '../mcp-permissions'
import { Problem, type Settings } from './access'
import { today } from './apps/config'
import type { Actor } from './edition'
import { currentMember } from './member'

export type { ApiKeyMode, McpKeyPermissions }

export const API_KEY_PREFIX = 'pb_live_'

export type ApiKeyRecord = {
  id: string
  name: string
  prefix: string
  createdBy: string
  mode: ApiKeyMode
  addresses: string[] | null
  recipientAllowlist: string[] | null
  maxSendsPerDay: number | null
  mcpPermissions: McpKeyPermissions | null
  lastUsedAt: number | null
  createdAt: number
  revokedAt: number | null
}

type ApiKeyRow = {
  id: string
  name: string
  prefix: string
  created_by: string
  mode: ApiKeyMode
  addresses_json: string | null
  recipient_allowlist_json: string | null
  max_sends_per_day: number | null
  mcp_permissions_json?: string | null
  last_used_at: number | null
  created_at: number
  revoked_at: number | null
}

export function isApiKeyToken(token: string): boolean {
  return token.startsWith(API_KEY_PREFIX)
}

async function sha256Hex(raw: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw))
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

function randomSecret(bytes = 32): string {
  const buf = new Uint8Array(bytes)
  crypto.getRandomValues(buf)
  let s = ''
  for (const b of buf) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function mapRow(r: ApiKeyRow): ApiKeyRecord {
  return {
    id: r.id,
    name: r.name,
    prefix: r.prefix,
    createdBy: r.created_by,
    mode: r.mode,
    addresses: r.addresses_json ? (JSON.parse(r.addresses_json) as string[]) : null,
    recipientAllowlist: r.recipient_allowlist_json
      ? (JSON.parse(r.recipient_allowlist_json) as string[])
      : null,
    maxSendsPerDay: r.max_sends_per_day,
    mcpPermissions: r.mcp_permissions_json
      ? sanitizeKeyPermissions(
          r.mode,
          JSON.parse(r.mcp_permissions_json) as McpKeyPermissions,
        )
      : null,
    lastUsedAt: r.last_used_at,
    createdAt: r.created_at,
    revokedAt: r.revoked_at,
  }
}

export async function createApiKey(
  db: Store,
  actor: Actor,
  input: {
    name: string
    mode: ApiKeyMode
    addresses?: string[]
    recipientAllowlist?: string[]
    maxSendsPerDay?: number
    mcpPermissions?: McpKeyPermissions
  },
): Promise<{ key: ApiKeyRecord; secret: string }> {
  const id = crypto.randomUUID()
  const rawToken = API_KEY_PREFIX + randomSecret(32)
  const prefix = rawToken.slice(0, 16)
  const keyHash = await sha256Hex(rawToken)
  const now = Date.now()
  const addresses = input.addresses?.length
    ? [...new Set(input.addresses.map((a) => a.trim().toLowerCase()).filter(Boolean))]
    : null
  const allowlist = input.recipientAllowlist?.length
    ? [...new Set(input.recipientAllowlist.map((r) => r.trim().toLowerCase()).filter(Boolean))]
    : null
  const maxSends =
    input.maxSendsPerDay !== undefined ? Math.max(1, Math.floor(input.maxSendsPerDay)) : null
  const mcpPermissions = sanitizeKeyPermissions(input.mode, input.mcpPermissions)

  await db.run(
    `INSERT INTO api_keys(
       id, name, prefix, key_hash, created_by, mode,
       addresses_json, recipient_allowlist_json, max_sends_per_day, mcp_permissions_json, created_at
     ) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    id,
    input.name.trim(),
    prefix,
    keyHash,
    actor.email,
    input.mode,
    addresses ? JSON.stringify(addresses) : null,
    allowlist ? JSON.stringify(allowlist) : null,
    maxSends,
    mcpPermissions ? JSON.stringify(mcpPermissions) : null,
    now,
  )

  return {
    secret: rawToken,
    key: {
      id,
      name: input.name.trim(),
      prefix,
      createdBy: actor.email,
      mode: input.mode,
      addresses,
      recipientAllowlist: allowlist,
      maxSendsPerDay: maxSends,
      mcpPermissions,
      lastUsedAt: null,
      createdAt: now,
      revokedAt: null,
    },
  }
}

export async function updateApiKeyPermissions(
  db: Store,
  id: string,
  permissions: McpKeyPermissions,
): Promise<ApiKeyRecord> {
  const existing = await activeApiKey(db, id)
  if (!existing) throw new Problem(404, 'API key not found.')
  const next = sanitizeKeyPermissions(existing.mode, {
    ...(existing.mcpPermissions ?? {}),
    ...permissions,
  })
  await db.run(
    'UPDATE api_keys SET mcp_permissions_json=? WHERE id=? AND revoked_at IS NULL',
    next ? JSON.stringify(next) : null,
    id,
  )
  return { ...existing, mcpPermissions: next }
}

export async function listApiKeys(db: Store): Promise<ApiKeyRecord[]> {
  const rows = await db.all<ApiKeyRow>(
    'SELECT * FROM api_keys WHERE revoked_at IS NULL ORDER BY created_at DESC',
  )
  return rows.map(mapRow)
}

export async function revokeApiKey(db: Store, id: string): Promise<boolean> {
  const now = Date.now()
  const [existing] = await db.all<{ id: string }>(
    'SELECT id FROM api_keys WHERE id=? AND revoked_at IS NULL',
    id,
  )
  if (!existing) return false
  await db.run('UPDATE api_keys SET revoked_at=? WHERE id=?', now, id)
  return true
}

/** Who a key acts for: never an admin, and only allowed to send if both it and its creator are. */
export const keyActor = (key: ApiKeyRecord, member: Actor): Actor => ({
  email: key.createdBy,
  admin: false,
  send: key.mode === 'send-guarded' && member.send,
  addresses: key.addresses ?? undefined,
})

/** A key by its ID, or null once it's revoked. */
export async function activeApiKey(db: Store, id: string) {
  const [row] = await db.all<ApiKeyRow>(
    'SELECT * FROM api_keys WHERE id=? AND revoked_at IS NULL',
    id,
  )
  return row ? mapRow(row) : null
}

/**
 * The key a request carries and who it acts for. A key acts for the person
 * who created it, so it stops working when they leave the workspace.
 */
export async function verifyApiKey(
  db: Store,
  rawToken: string,
  env: Settings,
): Promise<{ actor: Actor; key: ApiKeyRecord; member: Actor }> {
  const keyHash = await sha256Hex(rawToken)
  const [row] = await db.all<ApiKeyRow>(
    'SELECT * FROM api_keys WHERE key_hash=? AND revoked_at IS NULL',
    keyHash,
  )
  if (!row) throw new Problem(401, 'Invalid or revoked API key.')
  const member = await currentMember(row.created_by, env)
  if (!member)
    throw new Problem(
      403,
      'Whoever created this API key no longer has access to this workspace.',
    )
  const now = Date.now()
  await db.run('UPDATE api_keys SET last_used_at=? WHERE id=?', now, row.id)
  const key = mapRow({ ...row, last_used_at: now })
  return { actor: keyActor(key, member), key, member }
}

export function assertApiKeyMode(
  key: ApiKeyRecord | undefined,
  needed: 'read' | 'draft' | 'mutate' | 'delete' | 'send',
): void {
  if (!key) return
  if (needed === 'read') return
  if (needed === 'draft' && (key.mode === 'draft-only' || key.mode === 'send-guarded')) return
  if (needed === 'mutate' && key.mode !== 'read-only') return
  // Deleting for good can't be undone, so a key that only drafts can't do it.
  if (
    (needed === 'send' || needed === 'delete') &&
    key.mode === 'send-guarded'
  )
    return
  throw new Problem(
    403,
    `API key "${key.name}" has mode "${key.mode}" and cannot perform "${needed}" actions.`,
  )
}

export function assertApiKeyAddress(key: ApiKeyRecord | undefined, address: string): void {
  if (!key?.addresses?.length) return
  const clean = address.trim().toLowerCase()
  if (!key.addresses.includes(clean)) {
    throw new Problem(
      403,
      `API key "${key.name}" is scoped to [${key.addresses.join(', ')}] and cannot access ${clean}.`,
    )
  }
}

/**
 * Refuses a message this key may not touch, by a message ID the client gave
 * (the one a draft answers or forwards). It doesn't say whose it is. An ID
 * that isn't there passes: there's nothing to protect, and a draft may
 * outlive the message it answers.
 */
export async function assertApiKeyMessage(
  db: Store,
  key: ApiKeyRecord | undefined,
  id: string | undefined,
): Promise<void> {
  if (!id || !key?.addresses?.length) return
  const [row] = await db.all<{ address: string }>(
    'SELECT address FROM messages WHERE id=?',
    id,
  )
  if (row && !key.addresses.includes(row.address.toLowerCase()))
    throw new Problem(404, 'Message unavailable.')
}

/** One address and nothing else: no list, display name or spaces. */
const SINGLE_ADDRESS = /^[^\s@<>(),;:"[\]\\]+@[^\s@<>(),;:"[\]\\]+$/

/**
 * Checks who a message goes to against the key's allowlist. Pass the
 * addresses `recipients()` finds, since those are the ones sending uses.
 * Anything that isn't exactly one address is refused.
 */
export function assertApiKeyRecipients(
  key: ApiKeyRecord | undefined,
  recipients: readonly string[],
): void {
  if (!key?.recipientAllowlist?.length) return
  for (const raw of recipients) {
    const email = raw.trim().toLowerCase()
    const allowed =
      SINGLE_ADDRESS.test(email) &&
      key.recipientAllowlist.some((rule) =>
        rule.startsWith('@') ? email.endsWith(rule) : email === rule,
      )
    if (!allowed) {
      throw new Problem(
        403,
        `Recipient ${email} is not permitted by API key "${key.name}" allowlist.`,
      )
    }
  }
}

export async function consumeApiKeySendQuota(
  db: Store,
  key: ApiKeyRecord | undefined,
): Promise<() => Promise<void>> {
  if (!key || key.maxSendsPerDay === null) return async () => {}
  const day = today()
  await db.run(
    `INSERT INTO api_key_usage(key_id, day, sends) VALUES (?, ?, 1)
     ON CONFLICT(key_id, day) DO UPDATE SET sends = sends + 1`,
    key.id,
    day,
  )
  const [row] = await db.all<{ sends: number }>(
    'SELECT sends FROM api_key_usage WHERE key_id=? AND day=?',
    key.id,
    day,
  )
  if ((row?.sends ?? 0) > key.maxSendsPerDay) {
    await db.run(
      'UPDATE api_key_usage SET sends = max(0, sends - 1) WHERE key_id=? AND day=?',
      key.id,
      day,
    )
    throw new Problem(
      429,
      `API key "${key.name}" reached its daily send cap (${key.maxSendsPerDay}/day).`,
    )
  }
  return async () => {
    await db.run(
      'UPDATE api_key_usage SET sends = max(0, sends - 1) WHERE key_id=? AND day=?',
      key.id,
      day,
    )
  }
}
