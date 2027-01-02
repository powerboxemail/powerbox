import { z } from 'zod'
import { d1Store, type Store } from '@powerbox/storage'
import edition from '#edition'
import { Problem, type Settings } from './access'
import {
  addressSql,
  assertReadAddress,
  assertSendAddress,
  assertWriteAddress,
  canReadAddress,
  getWorkspaceSettings,
  resolveAccessScope,
  type AccessScope,
} from './access-scope'
import { accountForAddress, transportFor } from './accounts'
import { ACTIONS, SETTABLE, act, blockedSenders } from './actions'
import {
  activeApiKey,
  assertApiKeyAddress,
  assertApiKeyMessage,
  assertApiKeyMode,
  assertApiKeyRecipients,
  consumeApiKeySendQuota,
  createApiKey,
  isApiKeyToken,
  listApiKeys,
  revokeApiKey,
  updateApiKeyPermissions,
  verifyApiKey,
  type ApiKeyRecord,
} from './api-keys'
import { listAudit, recordAudit, type AuditEntry } from './audit'
import {
  bearerOf,
  createAuthCode,
  exchangeAuthCode,
  getOAuthClient,
  listDevices,
  refreshDeviceToken,
  registerOAuthClient,
  revokeDeviceToken,
  verifyBearerToken,
} from './device-auth'
import {
  deleteDraft,
  getDraft,
  listDrafts,
  newDraft,
  recipients,
  saveDraft,
  sendStoredDraft,
  unschedule,
} from './drafts'
import type { Actor } from './edition'
import { storageUsed } from './limits'
import { announce, connectLive, openMcpEventStream, tabOf } from './live'
import { appsRuntime } from './apps/runtime'
import { handleMcpRpc } from './mcp-http'
import { mcpUnauthorizedResponse } from './mcp-oauth'
import { listScheduled, scheduleDraft } from './schedule'
import { latestSeq, recordSync, syncDelta } from './sync'
import {
  WEBHOOK_EVENTS,
  createWebhook,
  deleteWebhook,
  dispatchWebhookEvent,
  listWebhooks,
} from './webhooks'

const MAX_BODY_BYTES = 1_200_000

async function readJsonBody(request: Request): Promise<unknown> {
  if (!request.headers.get('content-type')?.startsWith('application/json'))
    throw new Problem(415, 'Use JSON.')
  const reader = request.body?.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > MAX_BODY_BYTES) {
        await reader.cancel()
        throw new Problem(413, 'Request too large.')
      }
      chunks.push(value)
    }
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  return JSON.parse(new TextDecoder().decode(bytes))
}

async function resolveActor(
  request: Request,
  env: Settings,
  db: Store,
): Promise<{ actor: Actor; member: Actor; bearer: boolean; apiKey?: ApiKeyRecord }> {
  const token = bearerOf(request)
  if (token) {
    if (isApiKeyToken(token)) {
      const verified = await verifyApiKey(db, token, env)
      return {
        actor: verified.actor,
        member: verified.member,
        bearer: true,
        apiKey: verified.key,
      }
    }
    const member = await verifyBearerToken(db, token, env)
    return { actor: member, member, bearer: true }
  }
  if (
    request.method !== 'GET' &&
    request.headers.get('origin') !== env.BETTER_AUTH_URL
  )
    throw new Problem(403, 'Origin mismatch.')
  const member = await edition.identity(request, env)
  return { actor: member, member, bearer: false }
}

async function withIdempotency(
  db: Store,
  actor: Actor,
  request: Request,
  run: () => Promise<{ status?: number; body: Record<string, unknown> }>,
): Promise<Response> {
  const rawKey = request.headers.get('idempotency-key')?.trim()
  const key = rawKey && rawKey.length <= 128 ? rawKey : null
  if (key) {
    const [existing] = await db.all<{ status: number; response: string }>(
      'SELECT status, response FROM idempotency_keys WHERE key=? AND actor=?',
      key,
      actor.email,
    )
    if (existing)
      return new Response(existing.response, {
        status: existing.status,
        headers: {
          'Content-Type': 'application/json',
          'X-Idempotency-Replayed': '1',
        },
      })
  }
  const result = await run()
  const status = result.status ?? 200
  const serialized = JSON.stringify(result.body)
  if (key && status < 500) {
    await db.run(
      'INSERT INTO idempotency_keys(key, actor, status, response, created_at) VALUES (?,?,?,?,?) ON CONFLICT(key) DO NOTHING',
      key,
      actor.email,
      status,
      serialized,
      Date.now(),
    )
  }
  return new Response(serialized, {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const authorizeSchema = z.object({
  clientId: z.string().trim().min(1).max(120),
  deviceName: z.string().trim().max(120).optional(),
  redirectUri: z.string().trim().min(1).max(1000),
  codeChallenge: z.string().trim().min(43).max(128),
  codeChallengeMethod: z.literal('S256').default('S256'),
  scope: z.string().trim().max(120).optional(),
})

const tokenSchema = z.discriminatedUnion('grantType', [
  z.object({
    grantType: z.literal('authorization_code'),
    code: z.string().min(10).max(256),
    clientId: z.string().trim().min(1).max(120),
    redirectUri: z.string().trim().min(1).max(512),
    codeVerifier: z.string().min(43).max(128),
  }),
  z.object({
    grantType: z.literal('refresh_token'),
    refreshToken: z.string().min(10).max(256),
    clientId: z.string().trim().min(1).max(120),
  }),
])

const actionSchema = z.object({
  action: z.enum(ACTIONS),
  threads: z.array(z.string().min(1).max(600)).min(1).max(500).optional(),
  ids: z.array(z.string().min(1).max(600)).min(1).max(500).optional(),
  until: z.number().int().optional(),
  label: z.string().max(40).optional(),
  pattern: z.string().max(254).optional(),
  existing: z.boolean().optional(),
  assignee: z.string().max(254).optional(),
  states: z
    .array(
      z.object({
        id: z.string().max(600),
        folder: z.enum(SETTABLE),
        unread: z.number().int(),
        starred: z.number().int(),
        prior_folder: z.string().max(20).nullable(),
        snoozed_until: z.number().int().nullable(),
        woke_at: z.number().int().nullable().optional(),
      }),
    )
    .max(2000)
    .optional(),
})

const draftActionSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('new'),
    from: z.string().max(254).optional(),
    to: z.string().max(4000).optional(),
    subject: z.string().max(500).optional(),
    parent: z.string().max(512).optional(),
    mode: z.enum(['reply', 'replyAll', 'forward']).optional(),
    timeZone: z.string().max(64).optional(),
  }),
  z.object({
    op: z.literal('save'),
    id: z.uuid(),
    from: z.string().max(254),
    to: z.string().max(4000),
    cc: z.string().max(4000).default(''),
    bcc: z.string().max(4000).default(''),
    subject: z
      .string()
      .max(500)
      .regex(/^[^\r\n]*$/),
    html: z.string().max(1_000_000),
    parent: z.string().max(512).optional(),
    forward: z.string().max(512).optional(),
    version: z.number().int().min(1).nullable(),
  }),
  z.object({
    op: z.literal('delete'),
    id: z.uuid(),
  }),
])

const pushRegisterSchema = z.object({
  platform: z.enum(['web', 'apns', 'fcm']),
  endpoint: z.string().trim().min(1).max(2000),
  keys: z.record(z.string(), z.unknown()).optional(),
})

/**
 * Stable v1 API for native/desktop/mobile clients (Wave 2) and device auth:
 * - OAuth 2.0 PKCE + Bearer/refresh tokens
 * - Cursor-based delta sync + paginated snapshots
 * - Idempotent mutations (Idempotency-Key)
 * - Live WebSocket with cursor seq
 * - Push token registration
 */
async function readOAuthParams(
  request: Request,
): Promise<Record<string, string>> {
  const ct = (request.headers.get('content-type') || '').toLowerCase()
  if (ct.startsWith('application/json')) {
    const obj = (await readJsonBody(request)) as Record<string, unknown>
    return Object.fromEntries(
      Object.entries(obj).map(([k, v]) => [k, v == null ? '' : String(v)]),
    )
  }
  const text = await request.text()
  if (text.length > 64_000) throw new Problem(413, 'Request too large.')
  const params = new URLSearchParams(text)
  return Object.fromEntries(params.entries())
}

export async function v1Api(
  request: Request,
  env: Settings,
  ctx: ExecutionContext,
): Promise<Response> {
  const url = new URL(request.url)
  const path = url.pathname
  const method = request.method
  if (
    method === 'OPTIONS' &&
    (path === '/api/v1/mcp' || path.startsWith('/api/v1/oauth/'))
  ) {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
        'Access-Control-Allow-Headers':
          'Authorization, Content-Type, Accept, Mcp-Session-Id',
      },
    })
  }
  if (method !== 'GET' && method !== 'POST' && method !== 'DELETE')
    throw new Problem(405, 'Method unavailable.')
  const db = d1Store(env.DB)

  // RFC 7591 Dynamic Client Registration for remote MCP OAuth 2.1 clients.
  if (path === '/api/v1/oauth/register' && method === 'POST') {
    const settings = await getWorkspaceSettings(db)
    if (!settings.mcp.enabled)
      throw new Problem(403, 'The MCP server is disabled in workspace settings.')
    const input = z
      .object({
        client_name: z.string().trim().max(120).optional(),
        redirect_uris: z.array(z.string().trim().min(1).max(1000)).min(1).max(10),
      })
      .parse(await readJsonBody(request))
    const client = await registerOAuthClient(db, {
      clientName: input.client_name ?? 'MCP Client',
      redirectUris: input.redirect_uris,
    })
    return Response.json(
      {
        client_id: client.clientId,
        client_name: client.clientName,
        redirect_uris: client.redirectUris,
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        client_id_issued_at: Math.floor(client.createdAt / 1000),
      },
      { status: 201, headers: { 'Cache-Control': 'no-store' } },
    )
  }

  // Standard OAuth 2.1 token endpoint (form-urlencoded or JSON, snake_case responses).
  if (path === '/api/v1/oauth/token' && method === 'POST') {
    const params = await readOAuthParams(request)
    const grantType = params.grant_type
    if (grantType === 'authorization_code') {
      const tokens = await exchangeAuthCode(db, {
        code: params.code ?? '',
        clientId: params.client_id ?? '',
        redirectUri: params.redirect_uri ?? '',
        codeVerifier: params.code_verifier ?? '',
      })
      const [device] = await db.all<{ user_email: string; name: string }>(
        'SELECT user_email,name FROM device_tokens WHERE id=?',
        tokens.deviceId,
      )
      if (device) {
        await recordAudit(
          db,
          { actor: device.user_email, via: 'device' },
          { category: 'sign-in', action: 'device.connect', target: device.name },
        )
      }
      return Response.json(
        {
          access_token: tokens.accessToken,
          token_type: tokens.tokenType,
          expires_in: tokens.expiresIn,
          refresh_token: tokens.refreshToken,
          scope: tokens.scope,
        },
        { headers: { 'Cache-Control': 'no-store' } },
      )
    }
    if (grantType === 'refresh_token') {
      const tokens = await refreshDeviceToken(
        db,
        {
          refreshToken: params.refresh_token ?? '',
          clientId: params.client_id ?? '',
        },
        Date.now(),
        env,
      )
      return Response.json(
        {
          access_token: tokens.accessToken,
          token_type: tokens.tokenType,
          expires_in: tokens.expiresIn,
          refresh_token: tokens.refreshToken,
          scope: tokens.scope,
        },
        { headers: { 'Cache-Control': 'no-store' } },
      )
    }
    return Response.json(
      { error: 'unsupported_grant_type' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    )
  }

  // Public OAuth token exchange / refresh (verified by PKCE or refresh token).
  if (path === '/api/v1/auth/token' && method === 'POST') {
    const input = tokenSchema.parse(await readJsonBody(request))
    if (input.grantType === 'authorization_code') {
      const tokens = await exchangeAuthCode(db, input)
      const [device] = await db.all<{ user_email: string; name: string }>(
        'SELECT user_email,name FROM device_tokens WHERE id=?',
        tokens.deviceId,
      )
      await recordAudit(
        db,
        { actor: device.user_email, via: 'device' },
        { category: 'sign-in', action: 'device.connect', target: device.name },
      )
      return Response.json(tokens)
    }
    return Response.json(await refreshDeviceToken(db, input, Date.now(), env))
  }

  // OAuth token revocation works with a raw token OR with an authenticated actor.
  if (path === '/api/v1/auth/revoke' && method === 'POST') {
    const body = z
      .object({
        token: z.string().min(10).max(256).optional(),
        deviceId: z.uuid().optional(),
      })
      .parse(await readJsonBody(request))
    if (body.token) {
      const revoked = await revokeDeviceToken(db, { token: body.token })
      return Response.json({ ok: true, revoked })
    }
    const { actor } = await resolveActor(request, env, db)
    if (!body.deviceId) throw new Problem(400, 'Provide a token or deviceId.')
    const revoked = await revokeDeviceToken(db, {
      deviceId: body.deviceId,
      userEmail: actor.email,
    })
    if (revoked)
      await recordAudit(
        db,
        { actor: actor.email, via: 'web' },
        { category: 'sign-in', action: 'device.revoke', target: body.deviceId },
      )
    return Response.json({ ok: true, revoked })
  }

  // Everything else requires either a Bearer device token, a scoped API key, or a browser session.
  let resolved: Awaited<ReturnType<typeof resolveActor>>
  try {
    resolved = await resolveActor(request, env, db)
  } catch (err) {
    if (
      path === '/api/v1/mcp' &&
      err instanceof Problem &&
      (err.status === 401 ||
        (err.status === 403 &&
          !bearerOf(request) &&
          !request.headers.get('cookie')))
    ) {
      const origin =
        env.BETTER_AUTH_URL?.trim().replace(/\/+$/, '') || url.origin
      return mcpUnauthorizedResponse(
        origin,
        err.status === 401 ? err.message : 'Authentication required.',
      )
    }
    throw err
  }
  const { actor, member, bearer, apiKey } = resolved
  const accessScope = await resolveAccessScope(db, member, apiKey)
  const log = (entry: AuditEntry) =>
    recordAudit(
      db,
      {
        actor: actor.email,
        via: apiKey ? 'api-key' : bearer ? 'device' : 'web',
        keyId: apiKey?.id,
      },
      entry,
    )

  if (path === '/api/v1/oauth/client' && method === 'GET') {
    if (apiKey)
      throw new Problem(403, 'API keys cannot inspect OAuth clients.')
    const clientId = url.searchParams.get('client_id')?.trim() ?? ''
    const client = clientId ? await getOAuthClient(db, clientId) : null
    return Response.json({ client })
  }

  // Hosted Remote Streamable HTTP MCP Server (Wave 4).
  if (path === '/api/v1/mcp') {
    const incomingSession = request.headers.get('mcp-session-id')?.trim()
    const sessionId =
      incomingSession && incomingSession.length <= 128
        ? incomingSession
        : crypto.randomUUID()
    if (method === 'DELETE') {
      return new Response(null, { status: 204 })
    }
    if (method === 'GET') {
      const settings = await getWorkspaceSettings(db)
      if (!settings.mcp.enabled) {
        throw new Problem(403, 'The MCP server is disabled in workspace settings.')
      }
      const accept = (request.headers.get('accept') || '').toLowerCase()
      if (!accept.includes('text/event-stream')) {
        return new Response('Use Accept: text/event-stream for MCP SSE.', {
          status: 406,
        })
      }
      return openMcpEventStream(request, env, actor, accessScope, sessionId)
    }
    if (method === 'POST') {
      const rpc = (await readJsonBody(request)) as Record<string, unknown>
      if (rpc.id === undefined) {
        return new Response(null, {
          status: 202,
          headers: { 'Mcp-Session-Id': sessionId },
        })
      }
      const reply = await handleMcpRpc(rpc, {
        appRuntime: member.admin && accessScope.unrestricted && env.LOADER
          ? () => appsRuntime(env, ctx) : undefined,
        env,
        db,
        actor,
        apiKey,
        accessScope,
        log,
      })
      return Response.json(reply, {
        headers: { 'Mcp-Session-Id': sessionId },
      })
    }
  }

  // Scoped API Key management (human admin/session only — never manageable by an API key).
  if (path === '/api/v1/keys' && method === 'GET') {
    if (apiKey || !actor.admin)
      throw new Problem(403, 'Admin session required to list API keys.')
    return Response.json({ items: await listApiKeys(db) })
  }

  if (path === '/api/v1/keys' && method === 'POST') {
    if (apiKey || !actor.admin)
      throw new Problem(403, 'Admin session required to create API keys.')
    const mcpPermissionsSchema = z
      .object({
        attachments: z.boolean().optional(),
        otp: z.boolean().optional(),
        drafts: z.boolean().optional(),
        triage: z.boolean().optional(),
        destructive: z.boolean().optional(),
        send: z.boolean().optional(),
        knowledge: z.boolean().optional(),
        appDrafts: z.boolean().optional(),
      })
      .optional()
    const input = z
      .object({
        name: z.string().trim().min(1).max(80),
        mode: z.enum(['read-only', 'draft-only', 'send-guarded']),
        addresses: z.array(z.string().trim().email()).max(50).optional(),
        recipientAllowlist: z
          .array(z.string().trim().min(2).max(254))
          .max(100)
          .optional(),
        maxSendsPerDay: z.number().int().min(1).max(100_000).optional(),
        mcpPermissions: mcpPermissionsSchema,
      })
      .parse(await readJsonBody(request))
    const created = await createApiKey(db, actor, input)
    await log({
      category: 'developers',
      action: 'api_key.create',
      target: created.key.name,
      detail: created.key.mode,
    })
    return Response.json(created, { status: 201 })
  }

  if (path.startsWith('/api/v1/keys/') && path.endsWith('/permissions') && method === 'POST') {
    if (apiKey || !actor.admin)
      throw new Problem(403, 'Admin session required to update API key permissions.')
    const id = z
      .uuid()
      .parse(path.slice('/api/v1/keys/'.length, -'/permissions'.length))
    const permissions = z
      .object({
        attachments: z.boolean().optional(),
        otp: z.boolean().optional(),
        drafts: z.boolean().optional(),
        triage: z.boolean().optional(),
        destructive: z.boolean().optional(),
        send: z.boolean().optional(),
        knowledge: z.boolean().optional(),
        appDrafts: z.boolean().optional(),
      })
      .parse(await readJsonBody(request))
    const key = await updateApiKeyPermissions(db, id, permissions)
    await log({
      category: 'developers',
      action: 'api_key.update',
      target: key.name,
      detail: JSON.stringify(permissions),
    })
    return Response.json({ ok: true, key })
  }

  if (path.startsWith('/api/v1/keys/') && method === 'DELETE') {
    if (apiKey || !actor.admin)
      throw new Problem(403, 'Admin session required to revoke API keys.')
    const id = z.uuid().parse(path.slice('/api/v1/keys/'.length))
    const key = await activeApiKey(db, id)
    const revoked = await revokeApiKey(db, id)
    if (revoked)
      await log({
        category: 'developers',
        action: 'api_key.revoke',
        target: key?.name ?? id,
      })
    return Response.json({ ok: true, revoked })
  }

  if (path === '/api/v1/audit' && method === 'GET') {
    if (apiKey || !actor.admin)
      throw new Problem(403, 'Admin session required to view audit logs.')
    const limit = Number(url.searchParams.get('limit') ?? '100') || 100
    const { items } = await listAudit(db, { limit })
    return Response.json({
      items: items.map((e) => ({
        id: String(e.seq),
        key_id: e.keyId,
        actor: e.actor,
        action: e.action,
        target: e.target,
        status: e.status,
        detail: e.detail,
        created_at: e.at,
      })),
    })
  }

  // Signed Webhook management (Wave 4).
  if (path === '/api/v1/webhooks' && method === 'GET') {
    if (apiKey || !actor.admin)
      throw new Problem(403, 'Admin session required to list webhooks.')
    return Response.json({ items: await listWebhooks(db) })
  }

  if (path === '/api/v1/webhooks' && method === 'POST') {
    if (apiKey || !actor.admin)
      throw new Problem(403, 'Admin session required to create webhooks.')
    const input = z
      .object({
        url: z.string().trim().min(1).max(2000),
        events: z
          .array(z.enum(WEBHOOK_EVENTS as [string, ...string[]]))
          .min(1)
          .max(10),
        addressFilter: z.string().trim().email().optional(),
        domainFilter: z.string().trim().min(2).max(253).optional(),
      })
      .parse(await readJsonBody(request))
    const created = await createWebhook(db, actor.email, {
      url: input.url,
      events: input.events as (
        'mail.received' | 'mail.sent' | 'mail.bounced'
      )[],
      addressFilter: input.addressFilter,
      domainFilter: input.domainFilter,
    })
    await log({
      category: 'developers',
      action: 'webhook.create',
      // The path can hold a secret, so only the host is kept.
      target: new URL(created.webhook.url).host,
      detail: created.webhook.events.join(', '),
    })
    return Response.json(created, { status: 201 })
  }

  if (path.startsWith('/api/v1/webhooks/') && method === 'DELETE') {
    if (apiKey || !actor.admin)
      throw new Problem(403, 'Admin session required to delete webhooks.')
    const id = z.uuid().parse(path.slice('/api/v1/webhooks/'.length))
    const hook = (await listWebhooks(db)).find((w) => w.id === id)
    const deleted = await deleteWebhook(db, id)
    if (deleted)
      await log({
        category: 'developers',
        action: 'webhook.delete',
        target: hook ? new URL(hook.url).host : id,
      })
    return Response.json({ ok: true, deleted })
  }

  if (path.startsWith('/api/v1/threads/') && method === 'GET') {
    assertApiKeyMode(apiKey, 'read')
    const threadId = decodeURIComponent(path.slice('/api/v1/threads/'.length))
    const params: (string | number)[] = [threadId]
    const scopeClause = addressSql(accessScope, 'address')
    const scopeSql = scopeClause ? `AND ${scopeClause.sql}` : ''
    if (scopeClause) params.push(...scopeClause.args)
    const rows = await db.all<{
      id: string
      thread_id: string
      address: string
      folder: string
      sender: string
      sender_name: string | null
      recipient: string
      subject: string
      body: string
      created_at: number
      unread: number
      starred: number
      attachments: string
    }>(
      `SELECT id, thread_id, address, folder, sender, sender_name, recipient, subject, body, created_at, unread, starred, attachments
       FROM messages WHERE thread_id = ? ${scopeSql} ORDER BY created_at ASC`,
      ...params,
    )
    if (!rows.length) throw new Problem(404, 'Thread not found.')
    return Response.json({
      threadId,
      items: rows.map((m) => ({
        ...m,
        unread: !!m.unread,
        starred: !!m.starred,
        attachments: JSON.parse(m.attachments || '[]') as string[],
      })),
    })
  }

  if (path === '/api/v1/live' && method === 'GET') {
    if (apiKey)
      throw new Problem(403, 'API keys cannot open interactive live sessions.')
    if (!bearer && request.headers.get('origin') !== env.BETTER_AUTH_URL)
      throw new Problem(403, 'Origin mismatch.')
    return connectLive(request, env, actor, accessScope)
  }

  if (path === '/api/v1/auth/authorize' && method === 'POST') {
    if (apiKey)
      throw new Problem(403, 'API keys cannot authorize native devices.')
    const input = authorizeSchema.parse(await readJsonBody(request))
    return Response.json(await createAuthCode(db, actor, input))
  }

  if (path === '/api/v1/devices' && method === 'GET') {
    if (apiKey)
      throw new Problem(403, 'API keys cannot list connected devices.')
    const rows = await listDevices(db, actor.email)
    return Response.json({
      items: rows.map((r) => ({
        id: r.id,
        name: r.name,
        clientId: r.client_id,
        scope: r.scope,
        createdAt: r.created_at,
        lastUsedAt: r.last_used_at,
        expiresAt: r.expires_at,
      })),
    })
  }

  if (path === '/api/v1/meta' && method === 'GET') {
    const [cursor, domains, addresses, muted, blocked, bytes] =
      await Promise.all([
        latestSeq(db),
        db.all<{ name: string; catch_all: number; account_id: string }>(
          'SELECT name, catch_all, account_id FROM domains ORDER BY name',
        ),
        db.all<{
          address: string
          display_name: string | null
          source: string
          active: number
          signature: string | null
        }>(
          'SELECT address, display_name, source, active, signature FROM addresses ORDER BY address',
        ),
        db.all<{ thread_id: string; created_at: number }>(
          'SELECT thread_id, created_at FROM muted_threads ORDER BY created_at DESC',
        ),
        blockedSenders(db, accessScope),
        storageUsed(db),
      ])
    const scopeClause = addressSql(accessScope, 'address')
    const scopedThreads = scopeClause
      ? new Set(
          (
            await db.all<{ thread_id: string }>(
              `SELECT DISTINCT thread_id FROM messages
               WHERE thread_id IN (SELECT thread_id FROM muted_threads)
               AND ${scopeClause.sql}`,
              ...scopeClause.args,
            )
          ).map((r) => r.thread_id),
        )
      : null
    const visibleAddresses = addresses.filter((a) =>
      canReadAddress(accessScope, a.address),
    )
    const visibleDomains = accessScope.unrestricted
      ? domains
      : domains.filter((d) =>
          visibleAddresses.some((a) =>
            a.address.toLowerCase().endsWith('@' + d.name.toLowerCase()),
          ),
        )
    return Response.json({
      cursor,
      actor,
      storageUsed: bytes,
      domains: visibleDomains.map((d) => ({
        name: d.name,
        catchAll: !!d.catch_all,
        account: d.account_id,
      })),
      addresses: visibleAddresses.map((a) => ({
        address: a.address,
        displayName: a.display_name,
        source: a.source,
        active: !!a.active,
        signature: a.signature,
      })),
      mutedThreads: (scopedThreads
        ? muted.filter((m) => scopedThreads.has(m.thread_id))
        : muted
      ).map((m) => m.thread_id),
      // Address-scoped API keys don't see workspace blocks; scoped members see their scoped blocks.
      blockedSenders: apiKey?.addresses?.length
        ? []
        : blocked.map((b) => b.pattern),
    })
  }

  if (path === '/api/v1/messages' && method === 'GET') {
    const limit = Math.max(
      1,
      Math.min(500, Number(url.searchParams.get('limit') || 100) || 100),
    )
    const folder = url.searchParams.get('folder')
    const before = url.searchParams.get('before')
    const afterId = url.searchParams.get('afterId') || ''
    const where: string[] = []
    const params: (string | number)[] = []
    if (folder) {
      where.push('m.folder = ?')
      params.push(folder)
    }
    const scopeClause = addressSql(accessScope, 'm.address')
    if (scopeClause) {
      where.push(scopeClause.sql)
      params.push(...scopeClause.args)
    }
    const qParam = url.searchParams.get('q')?.trim()
    if (qParam) {
      const like = `%${qParam.toLowerCase()}%`
      where.push(
        '(lower(m.subject) LIKE ? OR lower(m.body) LIKE ? OR lower(m.sender) LIKE ?)',
      )
      params.push(like, like, like)
    }
    if (before && Number.isFinite(Number(before))) {
      where.push('(m.created_at < ? OR (m.created_at = ? AND m.id < ?))')
      params.push(Number(before), Number(before), afterId)
    }
    const clause = where.length ? 'WHERE ' + where.join(' AND ') : ''
    const [cursor, rows] = await Promise.all([
      latestSeq(db),
      db.all<{
        id: string
        address: string
        folder: string
        sender: string
        sender_name: string | null
        recipient: string
        subject: string
        body: string
        created_at: number
        unread: number
        starred: number
        thread_id: string
        reply_id: string | null
        reply_to: string | null
        internet_id: string | null
        delivery: string
        attachments: string
        raw_bytes: number
        sent_by: string | null
        prior_folder: string | null
        snoozed_until: number | null
        woke_at: number | null
        labels: string | null
      }>(
        `SELECT m.id, m.address, m.folder, m.sender, m.sender_name, m.recipient,
                m.subject, m.body, m.created_at, m.unread, m.starred, m.thread_id,
                m.reply_id, m.reply_to, m.internet_id, m.delivery, m.attachments,
                m.raw_bytes, m.sent_by, m.prior_folder, m.snoozed_until, m.woke_at,
                (SELECT json_group_array(label) FROM message_labels WHERE message_id = m.id) AS labels
         FROM messages m
         ${clause}
         ORDER BY m.created_at DESC, m.id DESC
         LIMIT ?`,
        ...params,
        limit + 1,
      ),
    ])
    const hasMore = rows.length > limit
    const page = hasMore ? rows.slice(0, limit) : rows
    return Response.json({
      cursor,
      hasMore,
      items: page.map((m) => ({
        ...m,
        unread: !!m.unread,
        starred: !!m.starred,
        attachments: JSON.parse(m.attachments || '[]') as string[],
        labels: (JSON.parse(m.labels || '[]') as (string | null)[]).filter(
          (l): l is string => !!l,
        ),
      })),
    })
  }

  if (path === '/api/v1/drafts' && method === 'GET') {
    const [cursor, items] = await Promise.all([
      latestSeq(db),
      listDrafts(db, actor.email),
    ])
    return Response.json({
      cursor,
      items: accessScope.unrestricted
        ? items
        : items.filter((d) => !d.from || canReadAddress(accessScope, d.from)),
    })
  }

  if (path === '/api/v1/sync' && method === 'GET') {
    if (apiKey?.addresses?.length)
      throw new Problem(
        403,
        'Address-scoped API keys cannot read the workspace-wide sync log.',
      )
    const rawCursor = Number(url.searchParams.get('cursor') ?? '0')
    if (!Number.isInteger(rawCursor) || rawCursor < 0)
      throw new Problem(400, 'Cursor must be a non-negative integer.')
    const limit = Number(url.searchParams.get('limit') ?? '500')
    return Response.json(
      await syncDelta(db, rawCursor, limit, {
        scope: accessScope,
        owner: actor.email,
      }),
    )
  }

  if (path === '/api/v1/actions' && method === 'POST') {
    assertApiKeyMode(apiKey, 'mutate')
    const input = actionSchema.parse(await readJsonBody(request))
    if (input.action === 'delete') assertApiKeyMode(apiKey, 'delete')
    if (apiKey?.addresses?.length) {
      if (input.action === 'block' || input.action === 'unblock')
        throw new Problem(
          403,
          'Address-scoped API keys cannot modify workspace-wide sender blocks.',
        )
      if (input.threads?.length) {
        for (const tid of input.threads) {
          const rows = await db.all<{ address: string }>(
            'SELECT DISTINCT address FROM messages WHERE thread_id=?',
            tid,
          )
          for (const r of rows) assertApiKeyAddress(apiKey, r.address)
        }
      }
      const messageIds = [
        ...(input.ids ?? []),
        ...(input.states?.map((s) => s.id) ?? []),
      ]
      if (messageIds.length) {
        const uniqueIds = [...new Set(messageIds)]
        const rows = await db.all<{ address: string }>(
          `SELECT DISTINCT address FROM messages WHERE id IN (${uniqueIds.map(() => '?').join(',')})`,
          ...uniqueIds,
        )
        for (const r of rows) assertApiKeyAddress(apiKey, r.address)
      }
    }
    return withIdempotency(db, actor, request, async () => {
      const result = await act(
        env,
        db,
        input,
        Date.now(),
        actor.email,
        accessScope,
      )
      const seq = await latestSeq(db)
      if (apiKey) {
        await log({
          category: 'api',
          action: `api.action:${input.action}`,
          target: input.threads?.join(',') ?? input.ids?.join(',') ?? '',
        })
      }
      ctx.waitUntil(announce(env, 'change', tabOf(request), seq || undefined))
      return { body: { ...result, seq } }
    })
  }

  if (path === '/api/v1/drafts' && method === 'POST') {
    assertApiKeyMode(apiKey, 'draft')
    const input = draftActionSchema.parse(await readJsonBody(request))
    if (input.op === 'new' && apiKey?.addresses?.length && !input.parent) {
      // Without this, a missing or inactive sender falls back to the
      // workspace's first address, which may be outside the key's scope.
      input.from = (input.from || apiKey.addresses[0]).trim().toLowerCase()
      assertApiKeyAddress(apiKey, input.from)
      const [active] = await db.all(
        'SELECT 1 FROM addresses WHERE address=? AND active=1',
        input.from,
      )
      if (!active)
        throw new Problem(400, `${input.from} isn’t an active address.`)
    }
    if (input.op !== 'delete') {
      if (input.from) {
        assertApiKeyAddress(apiKey, input.from)
        if (!accessScope.unrestricted) assertWriteAddress(accessScope, input.from)
      }
      await assertApiKeyMessage(db, apiKey, input.parent)
      if (input.op === 'save')
        await assertApiKeyMessage(db, apiKey, input.forward)
      if (apiKey?.recipientAllowlist) {
        const fields =
          input.op === 'save'
            ? [input.to, input.cc, input.bcc]
            : [input.to ?? '']
        assertApiKeyRecipients(apiKey, recipients(fields.join(',')))
      }
    }
    /** Refuses a stored draft from an address outside the key's or member's scope. */
    const assertOwnDraft = async (id: string) => {
      if (accessScope.unrestricted && !apiKey?.addresses?.length) return
      const existing = await getDraft(db, actor.email, id)
      if (existing.from) {
        assertApiKeyAddress(apiKey, existing.from)
        if (!accessScope.unrestricted)
          assertWriteAddress(accessScope, existing.from)
      }
    }
    return withIdempotency(db, actor, request, async () => {
      if (input.op === 'new') {
        const draft = await newDraft(env, db, actor.email, {
          ...input,
          accessScope,
        })
        const seq = await latestSeq(db)
        ctx.waitUntil(
          announce(
            env,
            'change',
            tabOf(request),
            seq || undefined,
            draft.from || undefined,
          ),
        )
        return { body: { draft, seq } }
      }
      if (input.op === 'delete') {
        await assertOwnDraft(input.id)
        await unschedule(db, actor.email, input.id)
        await deleteDraft(env, db, actor.email, input.id)
        const seq = await latestSeq(db)
        ctx.waitUntil(announce(env, 'change', tabOf(request), seq || undefined))
        return { body: { ok: true, seq } }
      }
      const { op: _op, version, ...content } = input
      if (version !== null) await assertOwnDraft(input.id)
      const saved = await saveDraft(
        db,
        actor.email,
        content,
        version,
        accessScope,
      )
      const seq = await latestSeq(db)
      return { body: { ...saved, seq } }
    })
  }

  if (path === '/api/v1/scheduled' && method === 'GET') {
    const items = await listScheduled(db, actor.email)
    return Response.json({
      items: accessScope.unrestricted
        ? items
        : items.filter((d) => !d.from || canReadAddress(accessScope, d.from)),
    })
  }

  // Cancelling keeps the message as a draft.
  if (path.startsWith('/api/v1/scheduled/') && method === 'DELETE') {
    assertApiKeyMode(apiKey, 'send')
    const id = z.uuid().parse(path.slice('/api/v1/scheduled/'.length))
    const draft = await getDraft(db, actor.email, id)
    assertApiKeyAddress(apiKey, draft.from)
    if (!accessScope.unrestricted) assertWriteAddress(accessScope, draft.from)
    const cancelled = await unschedule(db, actor.email, id)
    if (cancelled) {
      await recordSync(
        db,
        'draft',
        id,
        'upsert',
        { scheduledAt: null },
        Date.now(),
        { address: draft.from || null, owner: actor.email },
      )
      await log({
        category: 'mail',
        action: 'mail.unschedule',
        target: draft.to,
      })
    }
    const seq = await latestSeq(db)
    ctx.waitUntil(
      announce(
        env,
        'change',
        tabOf(request),
        seq || undefined,
        draft.from || undefined,
      ),
    )
    return Response.json({ ok: true, cancelled, seq })
  }

  if (path === '/api/v1/send' && method === 'POST') {
    assertApiKeyMode(apiKey, 'send')
    if (!actor.send)
      throw new Problem(403, 'You do not have permission to send mail.')
    const raw = await readJsonBody(request)
    // When to send: a time with its offset, or milliseconds since 1970.
    const sendTime = z
      .union([
        z.iso.datetime({ offset: true }).transform((v) => Date.parse(v)),
        z.number().int(),
      ])
      .optional()
    const sendSchema = z.union([
      z.object({ id: z.uuid(), sendAt: sendTime }),
      z.object({
        from: z.string().trim().email(),
        to: z.union([
          z.string().trim().min(3).max(4000),
          z.array(z.string().trim().email()).min(1).max(50),
        ]),
        cc: z.string().max(4000).optional(),
        bcc: z.string().max(4000).optional(),
        subject: z
          .string()
          .max(500)
          .regex(/^[^\r\n]*$/),
        text: z.string().max(1_000_000).optional(),
        html: z.string().max(1_000_000).optional(),
        inReplyTo: z.string().max(512).optional(),
        sendAt: sendTime,
      }),
    ])
    const input = sendSchema.parse(raw)
    return withIdempotency(db, actor, request, async () => {
      let draftId: string
      let fromAddr: string
      let toList: string[]
      let subjectLine: string
      if ('id' in input) {
        const draft = await getDraft(db, actor.email, input.id)
        draftId = input.id
        fromAddr = draft.from.toLowerCase()
        toList = recipients([draft.to, draft.cc, draft.bcc].join(','))
        subjectLine = draft.subject
      } else {
        fromAddr = input.from.toLowerCase()
        const toStr = Array.isArray(input.to) ? input.to.join(', ') : input.to
        toList = recipients([toStr, input.cc ?? '', input.bcc ?? ''].join(','))
        subjectLine = input.subject
        assertApiKeyAddress(apiKey, fromAddr)
        assertApiKeyRecipients(apiKey, toList)
        await assertApiKeyMessage(db, apiKey, input.inReplyTo)
        const html =
          input.html ??
          (input.text ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/\n/g, '<br>')
        const created = await newDraft(env, db, actor.email, {
          from: fromAddr,
          to: toStr,
          subject: input.subject,
          parent: input.inReplyTo,
          mode: input.inReplyTo ? 'reply' : undefined,
          accessScope,
        })
        await saveDraft(
          db,
          actor.email,
          {
            id: created.id,
            from: fromAddr,
            to: toStr,
            cc: input.cc ?? '',
            bcc: input.bcc ?? '',
            subject: input.subject,
            html,
            parent: input.inReplyTo,
          },
          created.version,
          accessScope,
        )
        draftId = created.id
      }
      assertApiKeyAddress(apiKey, fromAddr)
      if (!accessScope.unrestricted) assertSendAddress(accessScope, actor, fromAddr)
      assertApiKeyRecipients(apiKey, toList)
      if (input.sendAt !== undefined) {
        const { at } = await scheduleDraft(
          env,
          db,
          actor,
          { id: draftId, at: input.sendAt },
          apiKey,
          Date.now(),
          accessScope,
        )
        await log({
          category: 'mail',
          action: 'mail.schedule',
          target: toList.join(', '),
          detail: `For ${new Date(at).toISOString()}, from ${fromAddr}`,
        })
        const seq = await latestSeq(db)
        ctx.waitUntil(
          announce(env, 'change', tabOf(request), seq || undefined, fromAddr),
        )
        return {
          body: { ok: true, scheduled: true, id: draftId, sendAt: at, seq },
        }
      }
      const releaseQuota = await consumeApiKeySendQuota(db, apiKey)
      try {
        const owner = await accountForAddress(db, env, fromAddr)
        await sendStoredDraft(
          env,
          db,
          actor.email,
          draftId,
          transportFor(env, owner),
          undefined,
          { actor, account: owner, apiKey, accessScope },
        )
      } catch (err) {
        await releaseQuota()
        throw err
      }
      await log({
        category: 'mail',
        action: 'mail.send',
        target: toList.join(', '),
        detail: 'From ' + fromAddr,
      })
      const seq = await latestSeq(db)
      ctx.waitUntil(
        announce(env, 'change', tabOf(request), seq || undefined, fromAddr),
      )
      ctx.waitUntil(
        dispatchWebhookEvent(db, 'mail.sent', {
          address: fromAddr,
          from: fromAddr,
          to: toList.join(', '),
          subject: subjectLine,
        }),
      )
      return { body: { ok: true, seq } }
    })
  }

  if (path === '/api/v1/push' && method === 'GET') {
    if (apiKey)
      throw new Problem(403, 'API keys cannot manage push subscriptions.')
    const rows = await db.all<{
      id: string
      platform: string
      endpoint: string
      created_at: number
    }>(
      'SELECT id, platform, endpoint, created_at FROM push_subscriptions WHERE actor=? ORDER BY created_at DESC',
      actor.email,
    )
    return Response.json({
      items: rows.map((r) => ({
        id: r.id,
        platform: r.platform,
        endpoint: r.endpoint,
        createdAt: r.created_at,
      })),
    })
  }

  if (path === '/api/v1/push/register' && method === 'POST') {
    if (apiKey)
      throw new Problem(403, 'API keys cannot manage push subscriptions.')
    const input = pushRegisterSchema.parse(await readJsonBody(request))
    const id = crypto.randomUUID()
    const now = Date.now()
    await db.run(
      `INSERT INTO push_subscriptions(id, actor, platform, endpoint, keys_json, created_at)
       VALUES (?,?,?,?,?,?)
       ON CONFLICT(actor, endpoint) DO UPDATE SET platform=excluded.platform, keys_json=excluded.keys_json`,
      id,
      actor.email,
      input.platform,
      input.endpoint,
      input.keys ? JSON.stringify(input.keys) : null,
      now,
    )
    const [row] = await db.all<{ id: string }>(
      'SELECT id FROM push_subscriptions WHERE actor=? AND endpoint=?',
      actor.email,
      input.endpoint,
    )
    return Response.json({ id: row?.id ?? id })
  }

  if (path.startsWith('/api/v1/push/') && method === 'DELETE') {
    if (apiKey)
      throw new Problem(403, 'API keys cannot manage push subscriptions.')
    const id = z.uuid().parse(path.slice('/api/v1/push/'.length))
    await db.run(
      'DELETE FROM push_subscriptions WHERE id=? AND actor=?',
      id,
      actor.email,
    )
    return Response.json({ ok: true })
  }

  throw new Problem(404, 'Unknown v1 endpoint.')
}
