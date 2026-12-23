/**
 * The marketing site's Worker. Static files come from the Vite build in
 * ./dist; the only route it handles itself is POST /api/waitlist, which
 * adds an email address to the waitlist in D1.
 */

export interface Env {
  DB: D1Database
  ASSETS: Fetcher
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

const json = (body: unknown, status = 200, headers: HeadersInit = {}) =>
  Response.json(body, {
    status,
    headers: { 'cache-control': 'no-store', ...headers },
  })

/** Reads the address from a JSON body or a plain form post. */
async function readEmail(request: Request): Promise<string> {
  const type = request.headers.get('content-type') ?? ''
  if (type.includes('application/json')) {
    const body = (await request.json().catch(() => null)) as {
      email?: unknown
    } | null
    return typeof body?.email === 'string' ? body.email : ''
  }
  const form = await request.formData().catch(() => null)
  const value = form?.get('email')
  return typeof value === 'string' ? value : ''
}

export async function joinWaitlist(request: Request, env: Env) {
  if (request.method !== 'POST')
    return json({ error: 'Use POST.' }, 405, { allow: 'POST' })
  if (Number(request.headers.get('content-length') ?? 0) > 4096)
    return json({ error: 'That request is too large.' }, 413)

  // Without JavaScript the form posts here directly: send the visitor back
  // to the page rather than showing them JSON.
  const fromForm = !request.headers
    .get('content-type')
    ?.includes('application/json')
  const back = (result: string) =>
    Response.redirect(new URL(`/?waitlist=${result}`, request.url).href, 303)

  const email = (await readEmail(request)).trim().toLowerCase()
  if (email.length > 254 || !EMAIL.test(email))
    return fromForm
      ? back('invalid')
      : json({ error: 'Enter a valid email address.' }, 400)

  // An address that's already on the list is left as it is. The reply is the
  // same either way, so the form doesn't reveal who has signed up.
  await env.DB.prepare(
    'INSERT INTO waitlist (email) VALUES (?) ON CONFLICT (email) DO NOTHING',
  )
    .bind(email)
    .run()
  return fromForm ? back('joined') : json({ ok: true })
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url)
    if (pathname === '/api/waitlist') return joinWaitlist(request, env)
    return env.ASSETS.fetch(request)
  },
} satisfies ExportedHandler<Env>
