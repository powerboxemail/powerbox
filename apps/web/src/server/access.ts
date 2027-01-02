import { betterAuth } from 'better-auth/minimal'
import { drizzleAdapter } from '@better-auth/drizzle-adapter'
import { drizzle } from 'drizzle-orm/d1'
import * as schema from './schema'
import { d1Store } from '@powerbox/storage'
import type { Actor } from './edition'
import { signOutDevices } from './sign-out'

export type Settings = Env &
  Partial<
    Record<
      | 'BETTER_AUTH_URL'
      | 'BETTER_AUTH_SECRET'
      | 'SETUP_KEY'
      | 'OWNER_EMAIL'
      | 'MAIL_DOMAINS'
      | 'CF_API_TOKEN'
      | 'CF_ACCOUNT_ID'
      | 'VAULT_KEY'
      | 'WORKER_NAME'
      | 'WORKSPACE_ID'
      | 'APPS'
      // A chat model for apps in place of Workers AI (docs/configuration.md).
      | 'LLM_URL'
      | 'LLM_API_KEY'
      | 'LLM_MODEL'
      | 'LLM_CODE_MODEL'
      | 'OPENROUTER_API_KEY'
      | 'OPENROUTER_MODEL'
      | 'OPENROUTER_CODE_MODEL'
      | 'VAPID_PUBLIC_KEY'
      | 'VAPID_PRIVATE_KEY'
      | 'VAPID_SUBJECT',
      string
    >
  >
export class Problem extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}
export function auth(env: Settings) {
  if (
    !env.BETTER_AUTH_URL ||
    !env.BETTER_AUTH_SECRET ||
    env.BETTER_AUTH_SECRET.length < 32 ||
    !env.OWNER_EMAIL
  ) {
    throw new Problem(
      503,
      'Initialize the workspace secrets and owner email before signing in.',
    )
  }
  return betterAuth({
    appName: 'powerbox',
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    database: drizzleAdapter(drizzle(env.DB, { schema }), {
      provider: 'sqlite',
      schema,
      transaction: false,
    }),
    emailAndPassword: { enabled: true, minPasswordLength: 12 },
    rateLimit: { enabled: true, storage: 'database' },
    advanced: { ipAddress: { ipAddressHeaders: ['cf-connecting-ip'] } },
  })
}
export async function identity(
  request: Request,
  env: Settings,
): Promise<Actor> {
  const result = await auth(env).api.getSession({ headers: request.headers })
  if (!result) throw new Problem(401, 'Sign in to open your inbox.')
  if (result.user.email.toLowerCase() !== env.OWNER_EMAIL?.toLowerCase())
    throw new Problem(403, 'Workspace access denied.')
  return { email: result.user.email, admin: true, send: true }
}

/** Whether the owner account exists, so /setup can lock itself. */
async function setupDone(env: Settings) {
  const row = await env.DB.prepare('SELECT 1 FROM user LIMIT 1').first()
  return !!row
}

/** Compares secrets without leaking how much of them matched. */
function sameSecret(supplied: string, expected: string) {
  const a = new TextEncoder().encode(supplied)
  const b = new TextEncoder().encode(expected)
  let diff = a.length ^ b.length
  for (let i = 0; i < b.length; i++) diff |= (a[i] ?? 0) ^ b[i]
  return diff === 0
}

/** The setup key proves control of the installation: for setup and recovery. */
function checkSetupKey(env: Settings, supplied: string) {
  if (!env.SETUP_KEY || env.SETUP_KEY.length < 32)
    throw new Problem(
      403,
      'This installation has no setup key. Add a SETUP_KEY secret of at least 32 characters, then try again.',
    )
  if (!sameSecret(supplied, env.SETUP_KEY))
    throw new Problem(403, 'That setup key isn’t right.')
}

export async function handleAuth(request: Request, env: Settings) {
  const path = new URL(request.url).pathname
  if (path === '/api/auth/setup-status' && request.method === 'GET')
    return Response.json(
      { done: await setupDone(env) },
      { headers: { 'Cache-Control': 'no-store' } },
    )
  const service = auth(env)
  if (path === '/api/auth/sign-up/email' && request.method === 'POST') {
    // One owner per installation: once it exists, setup is closed.
    if (await setupDone(env))
      throw new Problem(409, 'powerbox is already set up. Sign in instead.')
    checkSetupKey(env, request.headers.get('x-powerbox-setup') || '')
    const data = (await request.clone().json()) as { email?: string }
    if (data.email?.toLowerCase() !== env.OWNER_EMAIL?.toLowerCase())
      throw new Problem(403, 'Use the configured owner email.')
  } else if (path === '/api/auth/recover' && request.method === 'POST') {
    return recover(request, env, service)
  } else if (path === '/api/auth/change-password') {
    // Needs the current password and a session; Better Auth rate-limits it.
    const data = (await request
      .clone()
      .json()
      .catch(() => null)) as { revokeOtherSessions?: unknown } | null
    const response = await service.handler(request)
    // "Sign out on my other devices" means native apps too, not only browsers.
    if (response.ok && data?.revokeOtherSessions === true && env.OWNER_EMAIL)
      await signOutDevices(d1Store(env.DB), env.OWNER_EMAIL)
    return response
  } else if (
    ![
      '/api/auth/sign-in/email',
      '/api/auth/sign-out',
      '/api/auth/get-session',
    ].includes(path)
  ) {
    throw new Problem(404, 'Unknown authentication endpoint.')
  }
  return service.handler(request)
}

const RECOVER_TRIES = 5
const RECOVER_WINDOW = 15 * 60_000

/**
 * Five recovery attempts per address every 15 minutes, counted in the same
 * table Better Auth uses for its own limits.
 */
async function throttle(env: Settings, key: string) {
  const now = Date.now()
  const row = await env.DB.prepare(
    'SELECT count, last_request FROM rate_limit WHERE key=?',
  )
    .bind(key)
    .first<{ count: number; last_request: number }>()
  const fresh = !row || now - row.last_request > RECOVER_WINDOW
  if (!fresh && row.count >= RECOVER_TRIES)
    throw new Problem(
      429,
      'Too many attempts. Wait 15 minutes, then try again.',
    )
  await env.DB.prepare(
    `INSERT INTO rate_limit (id, key, count, last_request) VALUES (?, ?, 1, ?)
     ON CONFLICT(key) DO UPDATE SET count = ?, last_request = ?`,
  )
    .bind(
      crypto.randomUUID(),
      key,
      now,
      fresh ? 1 : row.count + 1,
      fresh ? now : row.last_request,
    )
    .run()
}

/**
 * A forgotten password: the owner's email and the installation's setup key
 * set a new one. Every session and device token ends, so a stolen one stops
 * working too.
 */
async function recover(
  request: Request,
  env: Settings,
  service: ReturnType<typeof auth>,
) {
  const body = (await request.json().catch(() => ({}))) as {
    email?: unknown
    setupKey?: unknown
    newPassword?: unknown
  }
  const email = typeof body.email === 'string' ? body.email.trim() : ''
  const password = typeof body.newPassword === 'string' ? body.newPassword : ''
  await throttle(
    env,
    'recover:' + (request.headers.get('cf-connecting-ip') ?? 'local'),
  )
  checkSetupKey(env, typeof body.setupKey === 'string' ? body.setupKey : '')
  if (email.toLowerCase() !== env.OWNER_EMAIL?.toLowerCase())
    throw new Problem(
      403,
      'Use the owner email this installation was set up with.',
    )
  if (password.length < 12 || password.length > 128)
    throw new Problem(400, 'Use a password of 12 to 128 characters.')
  const context = await service.$context
  const user = await context.internalAdapter.findUserByEmail(email)
  if (!user)
    throw new Problem(404, 'There’s no account yet. Set up powerbox first.')
  await context.internalAdapter.updatePassword(
    user.user.id,
    await context.password.hash(password),
  )
  await context.internalAdapter.deleteUserSessions(user.user.id)
  await signOutDevices(d1Store(env.DB), user.user.email)
  return Response.json({ ok: true })
}
