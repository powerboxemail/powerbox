import { betterAuth } from 'better-auth/minimal'
import { drizzleAdapter } from '@better-auth/drizzle-adapter'
import { drizzle } from 'drizzle-orm/d1'
import * as schema from './schema'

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
      | 'WORKER_NAME',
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
    appName: 'Powerbox',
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
export async function identity(request: Request, env: Settings) {
  const result = await auth(env).api.getSession({ headers: request.headers })
  if (!result) throw new Problem(401, 'Sign in to open your inbox.')
  if (result.user.email.toLowerCase() !== env.OWNER_EMAIL?.toLowerCase())
    throw new Problem(403, 'Workspace access denied.')
  return { email: result.user.email, admin: true, send: true }
}

export async function handleAuth(request: Request, env: Settings) {
  const path = new URL(request.url).pathname
  const service = auth(env)
  if (path === '/api/auth/sign-up/email' && request.method === 'POST') {
    const supplied = request.headers.get('x-powerbox-setup') || ''
    if (
      !env.SETUP_KEY ||
      env.SETUP_KEY.length < 32 ||
      supplied !== env.SETUP_KEY
    )
      throw new Problem(403, 'Invalid setup key.')
    const data = (await request.clone().json()) as { email?: string }
    if (data.email?.toLowerCase() !== env.OWNER_EMAIL?.toLowerCase())
      throw new Problem(403, 'Use the configured owner email.')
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
