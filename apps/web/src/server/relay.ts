import { d1Store } from '@powerbox/storage'
import {
  MAX_MESSAGE_BYTES,
  PATHS,
  SignatureError,
  claimedRelay,
  readLimited,
  verifyRequest,
} from '@powerbox/relay-protocol'
import type { Settings } from './access'
import { HOME, relaySecrets, type AccountRow } from './accounts'
import { ingest } from './mail'
import { appsRuntime } from './apps/runtime'
import { appsEnabled } from './apps/enabled'

const reply = (data: object, status = 200) =>
  Response.json(data, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })

/**
 * Endpoints that relay Workers call. They don't use sessions: each request
 * must carry a valid signature from a relay powerbox knows.
 *
 * Status codes tell the relay what to do: 200 delivered, 422 bounce the
 * message for good, anything else fail temporarily so the sender retries.
 */
export async function relayEndpoint(
  request: Request,
  env: Settings,
  ctx: ExecutionContext,
) {
  const path = new URL(request.url).pathname
  if (path !== PATHS.inbound && path !== PATHS.ping)
    return reply({ error: 'Unknown relay endpoint.' }, 404)
  if (request.method !== 'POST')
    return reply({ error: 'Method unavailable.' }, 405)
  try {
    const db = d1Store(env.DB)
    const id = claimedRelay(request.headers)
    const [row] =
      id && id !== HOME
        ? await db.all<AccountRow>(
            'SELECT * FROM accounts WHERE id=? AND relay_secret IS NOT NULL',
            id,
          )
        : []
    if (!row) {
      await request.body?.cancel().catch(() => {})
      return reply({ error: 'Unknown relay.' }, 401)
    }
    const body = await readLimited(
      request.body,
      path === PATHS.inbound ? MAX_MESSAGE_BYTES : 4096,
    )
    if (!body)
      return path === PATHS.inbound
        ? reply({ reject: 'Message exceeds the 8 MiB mailbox limit' }, 422)
        : reply({ error: 'Request too large.' }, 413)
    // During a secret rotation the relay may still sign with the old one.
    let envelope
    let failure: SignatureError | null = null
    for (const secret of await relaySecrets(env, row)) {
      try {
        envelope = (
          await verifyRequest({
            secret,
            method: request.method,
            path,
            headers: request.headers,
            body,
          })
        ).envelope
        break
      } catch (error: unknown) {
        if (!(error instanceof SignatureError)) throw error
        failure = error
      }
    }
    if (!envelope)
      return reply(
        { error: failure?.message ?? 'Signature does not match.' },
        401,
      )
    if (path === PATHS.ping) return reply({ ok: true })
    if (!envelope.to || !envelope.to.includes('@'))
      return reply({ reject: 'Missing recipient' }, 422)
    const result = await ingest(
      env,
      { from: envelope.from ?? '', to: envelope.to, raw: body },
      row.id,
      (await appsEnabled(env)) ? appsRuntime(env, ctx) : undefined,
    )
    await db.run(
      'UPDATE accounts SET last_inbound_at=? WHERE id=?',
      Date.now(),
      row.id,
    )
    return result.reject
      ? reply({ reject: result.reject }, 422)
      : reply({ ok: true })
  } catch {
    console.error('powerbox relay delivery failed', path)
    return reply({ error: 'Temporary failure. Try again.' }, 503)
  }
}
