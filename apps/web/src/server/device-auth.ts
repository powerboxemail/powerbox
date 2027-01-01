import type { Store } from '@powerbox/storage'
import { Problem, type Settings } from './access'
import type { Actor } from './edition'
import { currentMember } from './member'

const CODE_TTL_MS = 5 * 60_000
const ACCESS_TTL_MS = 30 * 86_400_000
const TOUCH_INTERVAL_MS = 60_000

const enc = new TextEncoder()

function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

async function sha256Bytes(value: string): Promise<Uint8Array> {
  return new Uint8Array(
    await crypto.subtle.digest('SHA-256', enc.encode(value)),
  )
}

export async function sha256Hex(value: string): Promise<string> {
  const bytes = await sha256Bytes(value)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

/** RFC 7636 S256 PKCE code_challenge from a code_verifier. */
export async function pkceChallenge(verifier: string): Promise<string> {
  return toBase64Url(await sha256Bytes(verifier))
}

function sameString(a: string, b: string): boolean {
  const ab = enc.encode(a)
  const bb = enc.encode(b)
  let diff = ab.length ^ bb.length
  for (let i = 0; i < bb.length; i++) diff |= (ab[i] ?? 0) ^ bb[i]
  return diff === 0
}

function randomToken(prefix: string): string {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return prefix + toBase64Url(bytes)
}

/** Allowed OAuth redirect URIs for native/desktop/CLI clients. */
export function validRedirectUri(uri: string): boolean {
  if (uri === 'urn:ietf:wg:oauth:2.0:oob') return true
  try {
    const u = new URL(uri)
    if (u.protocol === 'powerbox:') return true
    if (
      u.protocol === 'http:' &&
      (u.hostname === '127.0.0.1' ||
        u.hostname === 'localhost' ||
        u.hostname === '[::1]')
    )
      return true
    return false
  } catch {
    return false
  }
}

const MCP_APP_SCHEMES = new Set([
  'powerbox:',
  'cursor:',
  'vscode:',
  'vscode-insiders:',
  'claude:',
])

const PRIVATE_HOST_RE =
  /^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.|\[::1\]|172\.(1[6-9]|2\d|3[01])\.)/i

/** Redirect URIs allowed during RFC 7591 dynamic client registration for MCP OAuth 2.1. */
export function validOAuthRedirectUri(uri: string): boolean {
  if (validRedirectUri(uri)) return true
  try {
    const u = new URL(uri)
    if (u.username || u.password) return false
    if (MCP_APP_SCHEMES.has(u.protocol)) return true
    if (u.protocol === 'https:' && u.hostname.includes('.') && !PRIVATE_HOST_RE.test(u.hostname)) {
      return true
    }
    return false
  } catch {
    return false
  }
}

export type OAuthClientRecord = {
  clientId: string
  clientName: string
  redirectUris: string[]
  createdAt: number
}

/** RFC 7591 Dynamic Client Registration for remote MCP OAuth 2.1 clients. */
export async function registerOAuthClient(
  db: Store,
  input: { clientName: string; redirectUris: string[] },
  now = Date.now(),
): Promise<OAuthClientRecord> {
  const clientName = input.clientName.trim().slice(0, 120) || 'MCP Client'
  const uris = [...new Set(input.redirectUris.map((u) => u.trim()).filter(Boolean))]
  if (!uris.length || uris.length > 10)
    throw new Problem(400, 'Provide between 1 and 10 redirect_uris.')
  for (const uri of uris) {
    if (uri.length > 1000 || !validOAuthRedirectUri(uri)) {
      throw new Problem(400, `Unsupported redirect URI: ${uri}`)
    }
  }
  const clientId = randomToken('pbo_')
  await db.run(
    'INSERT INTO oauth_clients(client_id, client_name, redirect_uris_json, created_at) VALUES (?,?,?,?)',
    clientId,
    clientName,
    JSON.stringify(uris),
    now,
  )
  return { clientId, clientName, redirectUris: uris, createdAt: now }
}

/** Looks up a dynamically registered OAuth client by clientId, or null if absent. */
export async function getOAuthClient(
  db: Store,
  clientId: string,
): Promise<OAuthClientRecord | null> {
  const clean = clientId.trim()
  if (!clean) return null
  const [row] = await db.all<{
    client_id: string
    client_name: string
    redirect_uris_json: string
    created_at: number
  }>(
    'SELECT client_id, client_name, redirect_uris_json, created_at FROM oauth_clients WHERE client_id=?',
    clean,
  )
  if (!row) return null
  return {
    clientId: row.client_id,
    clientName: row.client_name,
    redirectUris: JSON.parse(row.redirect_uris_json) as string[],
    createdAt: row.created_at,
  }
}

export type AuthorizeInput = {
  clientId: string
  deviceName?: string
  redirectUri: string
  codeChallenge: string
  scope?: string
}

/** Issues a single-use PKCE authorization code for a signed-in user. */
export async function createAuthCode(
  db: Store,
  actor: Actor,
  input: AuthorizeInput,
  now = Date.now(),
) {
  const registered = await getOAuthClient(db, input.clientId)
  const redirectAllowed = registered
    ? registered.redirectUris.includes(input.redirectUri)
    : validRedirectUri(input.redirectUri)
  if (!redirectAllowed)
    throw new Problem(400, 'Unsupported redirect URI.')
  if (input.codeChallenge.length < 43 || input.codeChallenge.length > 128)
    throw new Problem(400, 'Invalid PKCE code challenge.')
  const code = randomToken('pbc_')
  const expiresAt = now + CODE_TTL_MS
  const deviceName =
    input.deviceName?.trim() || registered?.clientName || 'Connected app'
  await db.run(
    `INSERT INTO device_codes
      (code_hash, user_email, client_id, device_name, redirect_uri, code_challenge, scope, expires_at)
     VALUES (?,?,?,?,?,?,?,?)`,
    await sha256Hex(code),
    actor.email.toLowerCase(),
    input.clientId,
    deviceName,
    input.redirectUri,
    input.codeChallenge,
    input.scope || (registered ? 'mcp' : 'mail'),
    expiresAt,
  )
  return { code, expiresAt }
}

type CodeRow = {
  code_hash: string
  user_email: string
  client_id: string
  device_name: string
  redirect_uri: string
  code_challenge: string
  scope: string
  expires_at: number
  used_at: number | null
}

/** Exchanges an authorization code + PKCE verifier for access and refresh tokens. */
export async function exchangeAuthCode(
  db: Store,
  input: {
    code: string
    clientId: string
    redirectUri: string
    codeVerifier: string
  },
  now = Date.now(),
) {
  const hash = await sha256Hex(input.code)
  const [row] = await db.all<CodeRow>(
    'SELECT * FROM device_codes WHERE code_hash=?',
    hash,
  )
  if (!row || row.used_at !== null || row.expires_at <= now)
    throw new Problem(400, 'Authorization code is invalid or expired.')
  if (
    row.client_id !== input.clientId ||
    row.redirect_uri !== input.redirectUri
  )
    throw new Problem(400, 'Authorization code mismatch.')
  const computed = await pkceChallenge(input.codeVerifier)
  if (!sameString(computed, row.code_challenge))
    throw new Problem(400, 'PKCE verification failed.')
  const claimed = await db.run(
    'UPDATE device_codes SET used_at=? WHERE code_hash=? AND used_at IS NULL',
    now,
    hash,
  )
  if (!claimed) throw new Problem(400, 'Authorization code already used.')

  const deviceId = crypto.randomUUID()
  const accessToken = randomToken('pbd_')
  const refreshToken = randomToken('pbr_')
  const expiresAt = now + ACCESS_TTL_MS
  await db.run(
    `INSERT INTO device_tokens
      (id, user_email, client_id, name, token_hash, refresh_hash, scope, created_at, expires_at, last_used_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    deviceId,
    row.user_email,
    row.client_id,
    row.device_name,
    await sha256Hex(accessToken),
    await sha256Hex(refreshToken),
    row.scope,
    now,
    expiresAt,
    now,
  )
  return {
    tokenType: 'Bearer' as const,
    accessToken,
    refreshToken,
    expiresIn: Math.floor(ACCESS_TTL_MS / 1000),
    expiresAt,
    deviceId,
    scope: row.scope,
  }
}

type TokenRow = {
  id: string
  user_email: string
  client_id: string
  name: string
  scope: string
  created_at: number
  expires_at: number
  last_used_at: number | null
  revoked_at: number | null
}

/** Rotates a refresh token into a fresh access + refresh token pair. */
export async function refreshDeviceToken(
  db: Store,
  input: { refreshToken: string; clientId: string },
  now = Date.now(),
  env?: Settings,
) {
  const hash = await sha256Hex(input.refreshToken)
  const [row] = await db.all<TokenRow>(
    'SELECT * FROM device_tokens WHERE refresh_hash=?',
    hash,
  )
  if (!row || row.revoked_at !== null || row.client_id !== input.clientId)
    throw new Problem(401, 'Refresh token is invalid or revoked.')
  if (env && !(await currentMember(row.user_email, env)))
    throw new Problem(403, 'Workspace access denied.')
  const accessToken = randomToken('pbd_')
  const refreshToken = randomToken('pbr_')
  const expiresAt = now + ACCESS_TTL_MS
  const updated = await db.run(
    `UPDATE device_tokens
     SET token_hash=?, refresh_hash=?, expires_at=?, last_used_at=?
     WHERE id=? AND refresh_hash=? AND revoked_at IS NULL`,
    await sha256Hex(accessToken),
    await sha256Hex(refreshToken),
    expiresAt,
    now,
    row.id,
    hash,
  )
  if (!updated) throw new Problem(401, 'Refresh token already rotated.')
  return {
    tokenType: 'Bearer' as const,
    accessToken,
    refreshToken,
    expiresIn: Math.floor(ACCESS_TTL_MS / 1000),
    expiresAt,
    deviceId: row.id,
    scope: row.scope,
  }
}

/** Extracts a Bearer token from an Authorization header, or null if absent. */
export function bearerOf(request: Request): string | null {
  const header = request.headers.get('authorization')
  if (!header) return null
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim())
  return match ? match[1] : null
}

/** Verifies a Bearer device token and returns the corresponding Actor. */
export async function verifyBearerToken(
  db: Store,
  token: string,
  env: Settings,
  now = Date.now(),
): Promise<Actor> {
  const [row] = await db.all<TokenRow>(
    'SELECT * FROM device_tokens WHERE token_hash=?',
    await sha256Hex(token),
  )
  if (!row || row.revoked_at !== null || row.expires_at <= now)
    throw new Problem(401, 'Device token is invalid or expired.')
  const member = await currentMember(row.user_email, env)
  if (!member) throw new Problem(403, 'Workspace access denied.')
  const actor: Actor = { ...member, id: member.id ?? row.id }
  if (!row.last_used_at || now - row.last_used_at >= TOUCH_INTERVAL_MS)
    await db.run(
      'UPDATE device_tokens SET last_used_at=? WHERE id=?',
      now,
      row.id,
    )
  return actor
}

/** Revokes a device by token string (public OAuth revocation) or by device ID. */
export async function revokeDeviceToken(
  db: Store,
  input: { token?: string; deviceId?: string; userEmail?: string },
  now = Date.now(),
): Promise<boolean> {
  if (input.token) {
    const hash = await sha256Hex(input.token)
    const changed = await db.run(
      'UPDATE device_tokens SET revoked_at=? WHERE (token_hash=? OR refresh_hash=?) AND revoked_at IS NULL',
      now,
      hash,
      hash,
    )
    return changed > 0
  }
  if (input.deviceId && input.userEmail) {
    const changed = await db.run(
      'UPDATE device_tokens SET revoked_at=? WHERE id=? AND lower(user_email)=lower(?) AND revoked_at IS NULL',
      now,
      input.deviceId,
      input.userEmail,
    )
    return changed > 0
  }
  return false
}

export async function listDevices(db: Store, userEmail: string) {
  return db.all<{
    id: string
    name: string
    client_id: string
    scope: string
    created_at: number
    last_used_at: number | null
    expires_at: number
  }>(
    `SELECT id, name, client_id, scope, created_at, last_used_at, expires_at
     FROM device_tokens
     WHERE lower(user_email)=lower(?) AND revoked_at IS NULL
     ORDER BY created_at DESC`,
    userEmail,
  )
}
