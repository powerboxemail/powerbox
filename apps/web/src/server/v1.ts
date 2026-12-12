import { z } from 'zod'
import { d1Store, type Store } from '@powerbox/storage'
import edition from '#edition'
import { Problem, type Settings } from './access'
import { accountForAddress, transportFor } from './accounts'
import { ACTIONS, SETTABLE, act, blockedSenders } from './actions'
import {
  bearerOf,
  createAuthCode,
  exchangeAuthCode,
  listDevices,
  refreshDeviceToken,
  revokeDeviceToken,
  verifyBearerToken,
} from './device-auth'
import {
  deleteDraft,
  getDraft,
  listDrafts,
  newDraft,
  saveDraft,
  sendStoredDraft,
} from './drafts'
import type { Actor } from './edition'
import { storageUsed } from './limits'
import { announce, connectLive, tabOf } from './live'
import { latestSeq, syncDelta } from './sync'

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
): Promise<{ actor: Actor; bearer: boolean }> {
  const token = bearerOf(request)
  if (token) return { actor: await verifyBearerToken(db, token, env), bearer: true }
  if (request.method !== 'GET' && request.headers.get('origin') !== env.BETTER_AUTH_URL)
    throw new Problem(403, 'Origin mismatch.')
  return { actor: await edition.identity(request, env), bearer: false }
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
  deviceName: z.string().trim().min(1).max(120),
  redirectUri: z.string().trim().min(1).max(512),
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
export async function v1Api(
  request: Request,
  env: Settings,
  ctx: ExecutionContext,
): Promise<Response> {
  const url = new URL(request.url)
  const path = url.pathname
  const method = request.method
  if (method !== 'GET' && method !== 'POST' && method !== 'DELETE')
    throw new Problem(405, 'Method unavailable.')
  const db = d1Store(env.DB)

  // Public OAuth token exchange / refresh (verified by PKCE or refresh token).
  if (path === '/api/v1/auth/token' && method === 'POST') {
    const input = tokenSchema.parse(await readJsonBody(request))
    if (input.grantType === 'authorization_code')
      return Response.json(await exchangeAuthCode(db, input))
    return Response.json(await refreshDeviceToken(db, input))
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
    return Response.json({ ok: true, revoked })
  }

  // Everything else requires either a Bearer device token or a browser session.
  const { actor, bearer } = await resolveActor(request, env, db)

  if (path === '/api/v1/live' && method === 'GET') {
    if (!bearer && request.headers.get('origin') !== env.BETTER_AUTH_URL)
      throw new Problem(403, 'Origin mismatch.')
    return connectLive(request, env, actor)
  }

  if (path === '/api/v1/auth/authorize' && method === 'POST') {
    const input = authorizeSchema.parse(await readJsonBody(request))
    return Response.json(await createAuthCode(db, actor, input))
  }

  if (path === '/api/v1/devices' && method === 'GET') {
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
        blockedSenders(db),
        storageUsed(db),
      ])
    return Response.json({
      cursor,
      actor,
      storageUsed: bytes,
      domains: domains.map((d) => ({
        name: d.name,
        catchAll: !!d.catch_all,
        account: d.account_id,
      })),
      addresses: addresses.map((a) => ({
        address: a.address,
        displayName: a.display_name,
        source: a.source,
        active: !!a.active,
        signature: a.signature,
      })),
      mutedThreads: muted.map((m) => m.thread_id),
      blockedSenders: blocked.map((b) => b.pattern),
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
    return Response.json({ cursor, items })
  }

  if (path === '/api/v1/sync' && method === 'GET') {
    const rawCursor = Number(url.searchParams.get('cursor') ?? '0')
    if (!Number.isInteger(rawCursor) || rawCursor < 0)
      throw new Problem(400, 'Cursor must be a non-negative integer.')
    const limit = Number(url.searchParams.get('limit') ?? '500')
    return Response.json(await syncDelta(db, rawCursor, limit))
  }

  if (path === '/api/v1/actions' && method === 'POST') {
    const input = actionSchema.parse(await readJsonBody(request))
    return withIdempotency(db, actor, request, async () => {
      const result = await act(env, db, input, Date.now(), actor.email)
      const seq = await latestSeq(db)
      ctx.waitUntil(announce(env, 'change', tabOf(request), seq || undefined))
      return { body: { ...result, seq } }
    })
  }

  if (path === '/api/v1/drafts' && method === 'POST') {
    const input = draftActionSchema.parse(await readJsonBody(request))
    return withIdempotency(db, actor, request, async () => {
      if (input.op === 'new') {
        const draft = await newDraft(env, db, actor.email, input)
        const seq = await latestSeq(db)
        ctx.waitUntil(announce(env, 'change', tabOf(request), seq || undefined))
        return { body: { draft, seq } }
      }
      if (input.op === 'delete') {
        await deleteDraft(env, db, actor.email, input.id)
        const seq = await latestSeq(db)
        ctx.waitUntil(announce(env, 'change', tabOf(request), seq || undefined))
        return { body: { ok: true, seq } }
      }
      const { op: _op, version, ...content } = input
      const saved = await saveDraft(db, actor.email, content, version)
      const seq = await latestSeq(db)
      return { body: { ...saved, seq } }
    })
  }

  if (path === '/api/v1/send' && method === 'POST') {
    if (!actor.send)
      throw new Problem(403, 'You do not have permission to send mail.')
    const input = z.object({ id: z.uuid() }).parse(await readJsonBody(request))
    return withIdempotency(db, actor, request, async () => {
      const draft = await getDraft(db, actor.email, input.id)
      const owner = await accountForAddress(db, env, draft.from.toLowerCase())
      await sendStoredDraft(
        env,
        db,
        actor.email,
        input.id,
        transportFor(env, owner),
        undefined,
        { actor, account: owner },
      )
      const seq = await latestSeq(db)
      ctx.waitUntil(announce(env, 'change', tabOf(request), seq || undefined))
      return { body: { ok: true, seq } }
    })
  }

  if (path === '/api/v1/push' && method === 'GET') {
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
