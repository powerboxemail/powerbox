/**
 * powerbox relay: runs on a second Cloudflare account so that account's
 * domains can receive and send through one powerbox inbox.
 *
 * - email: Email Routing hands each message here. The relay forwards the raw
 *   MIME to powerbox over HTTPS, signed with RELAY_SECRET.
 * - POST /v1/send: powerbox asks the relay to send through this account's
 *   Email Sending binding.
 * - POST /v1/health: powerbox checks the relay's configuration and the signed
 *   path back to powerbox.
 *
 * The relay stores nothing. When powerbox can't take a message, the relay
 * forwards it to FALLBACK_FORWARD if set (a verified Email Routing
 * destination), and otherwise throws so Email Routing reports a failure.
 */
import {
  HEADERS,
  MAX_ATTACHMENTS,
  MAX_RECIPIENTS,
  MAX_SEND_REQUEST_BYTES,
  fromBase64,
  MAX_MESSAGE_BYTES,
  MIN_SECRET_LENGTH,
  PATHS,
  PROTOCOL_VERSION,
  SignatureError,
  classifySendError,
  readLimited,
  signRequest,
  signedJson,
  verifyRequest,
  type Bytes,
  type HealthReport,
  type SendRequest,
  type SendResult,
} from '@powerbox/relay-protocol'

const RELAY_VERSION = '1.3.0'

export interface RelayEnv {
  RELAY_ID?: string
  RELAY_SECRET?: string
  POWERBOX_URL?: string
  /** Optional verified destination that receives mail powerbox can't take. */
  FALLBACK_FORWARD?: string
  EMAIL?: SendEmail
}

type Config = { id: string; secret: string; origin: string }

const ATTEMPTS = 3
const ATTEMPT_TIMEOUT_MS = 25_000
const BACKOFF_MS = [0, 1_000, 4_000]

function config(env: RelayEnv): Config | string {
  if (!env.RELAY_ID || !/^[A-Za-z0-9_-]{1,64}$/.test(env.RELAY_ID))
    return 'RELAY_ID is missing or invalid.'
  if (!env.RELAY_SECRET || env.RELAY_SECRET.length < MIN_SECRET_LENGTH)
    return 'RELAY_SECRET is missing or shorter than 32 characters.'
  let url: URL
  try {
    url = new URL(env.POWERBOX_URL ?? '')
  } catch {
    return 'POWERBOX_URL is missing or not a URL.'
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))
    return 'POWERBOX_URL must use https.'
  return { id: env.RELAY_ID, secret: env.RELAY_SECRET, origin: url.origin }
}

class Temporary extends Error {}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Posts to powerbox, signed. Returns the parsed JSON reply and its status. */
async function call(
  cfg: Config,
  path: string,
  body: Bytes,
  envelope: { from?: string; to?: string } = {},
  contentType = 'application/json',
) {
  const headers = await signRequest({
    secret: cfg.secret,
    relay: cfg.id,
    method: 'POST',
    path,
    body,
    envelope,
  })
  const res = await fetch(cfg.origin + path, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': contentType },
    body,
    redirect: 'manual',
    signal: AbortSignal.timeout(ATTEMPT_TIMEOUT_MS),
  })
  const data = (await res.json().catch(() => null)) as {
    ok?: boolean
    reject?: string
    error?: string
  } | null
  return { status: res.status, data }
}

/**
 * Delivers one message to powerbox, retrying transient failures. Returns a
 * permanent rejection reason, or nothing when powerbox accepted the message.
 * Throws Temporary when delivery should be retried by the sending server.
 */
async function deliver(
  cfg: Config,
  raw: Bytes,
  envelope: { from: string; to: string },
): Promise<string | undefined> {
  let last = 'powerbox did not answer.'
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    if (BACKOFF_MS[attempt]) await sleep(BACKOFF_MS[attempt])
    try {
      const { status, data } = await call(
        cfg,
        PATHS.inbound,
        raw,
        envelope,
        'message/rfc822',
      )
      if (status === 200 && data?.ok) return undefined
      // powerbox looked at the message and refused it for good, for example
      // an unknown mailbox. Bounce it instead of retrying.
      if (status === 422 && data?.reject) return data.reject.slice(0, 200)
      last = `powerbox answered ${status}${data?.error ? ': ' + data.error : ''}`
      // A bad signature or unknown relay won't fix itself within seconds.
      // Fail temporarily so mail survives while the configuration is fixed.
      if (status === 401 || status === 403) break
      if (status < 500 && status !== 408 && status !== 429) break
    } catch (error) {
      last =
        error instanceof Error && error.name === 'TimeoutError'
          ? 'powerbox timed out.'
          : 'powerbox is unreachable.'
    }
  }
  throw new Temporary(last)
}

async function email(message: ForwardableEmailMessage, env: RelayEnv) {
  const cfg = config(env)
  if (typeof cfg === 'string') {
    console.error('Relay is not configured:', cfg)
    throw new Temporary('Relay is not configured.')
  }
  if (message.rawSize > MAX_MESSAGE_BYTES)
    return message.setReject('Message exceeds the 8 MiB mailbox limit')
  const raw = await readLimited(message.raw, MAX_MESSAGE_BYTES)
  if (!raw) return message.setReject('Message exceeds the 8 MiB mailbox limit')
  try {
    const reject = await deliver(cfg, raw, {
      from: message.from,
      to: message.to,
    })
    if (reject) message.setReject(reject)
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'unknown error'
    if (env.FALLBACK_FORWARD) {
      try {
        await message.forward(
          env.FALLBACK_FORWARD,
          new Headers({
            'X-powerbox-Relay': 'fallback; ' + reason.slice(0, 120),
          }),
        )
        console.error('Relay forwarded a message to the fallback:', reason)
        return
      } catch {
        console.error('Relay fallback forward failed')
      }
    }
    // Nothing accepted the message. Throwing fails this delivery in Email
    // Routing instead of dropping it silently.
    console.error('Relay delivery failed:', reason)
    throw error
  }
}

const text = (body: string, status: number) =>
  new Response(body, {
    status,
    headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' },
  })

function validSend(value: unknown): value is SendRequest {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  const address = (a: unknown) =>
    typeof a === 'string' && a.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(a)
  const list = (a: unknown) =>
    a === undefined || (Array.isArray(a) && a.every(address))
  const from =
    address(v.from) ||
    (!!v.from &&
      typeof v.from === 'object' &&
      address((v.from as Record<string, unknown>).email) &&
      typeof (v.from as Record<string, unknown>).name === 'string')
  const to =
    address(v.to) || (Array.isArray(v.to) && v.to.length > 0 && list(v.to))
  const count =
    (Array.isArray(v.to) ? v.to.length : 1) +
    (Array.isArray(v.cc) ? v.cc.length : 0) +
    (Array.isArray(v.bcc) ? v.bcc.length : 0)
  const headers =
    v.headers === undefined ||
    (!!v.headers &&
      typeof v.headers === 'object' &&
      Object.entries(v.headers).every(
        ([k, h]) =>
          /^[A-Za-z0-9-]{1,64}$/.test(k) &&
          typeof h === 'string' &&
          !/[\r\n]/.test(h),
      ))
  const attachments =
    v.attachments === undefined ||
    (Array.isArray(v.attachments) &&
      v.attachments.length <= MAX_ATTACHMENTS &&
      v.attachments.every((a: unknown) => {
        if (!a || typeof a !== 'object') return false
        const f = a as Record<string, unknown>
        return (
          typeof f.filename === 'string' &&
          f.filename.length > 0 &&
          f.filename.length <= 255 &&
          !/[\r\n]/.test(f.filename) &&
          typeof f.type === 'string' &&
          /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(f.type) &&
          (f.disposition === 'attachment' ||
            (f.disposition === 'inline' &&
              typeof f.contentId === 'string' &&
              /^[A-Za-z0-9._@-]{1,200}$/.test(f.contentId))) &&
          typeof f.content === 'string'
        )
      }))
  return (
    from &&
    to &&
    list(v.cc) &&
    list(v.bcc) &&
    count <= MAX_RECIPIENTS &&
    typeof v.subject === 'string' &&
    !/[\r\n]/.test(v.subject) &&
    typeof v.text === 'string' &&
    (v.html === undefined || typeof v.html === 'string') &&
    headers &&
    attachments
  )
}

/** The binding's message, with attachments decoded from base64. */
function toBinding(message: SendRequest) {
  const { attachments, ...rest } = message
  return {
    ...rest,
    ...(attachments?.length
      ? {
          attachments: attachments.map((a) =>
            a.disposition === 'inline'
              ? {
                  disposition: 'inline' as const,
                  contentId: a.contentId!,
                  filename: a.filename,
                  type: a.type,
                  content: fromBase64(a.content),
                }
              : {
                  disposition: 'attachment' as const,
                  filename: a.filename,
                  type: a.type,
                  content: fromBase64(a.content),
                },
          ),
        }
      : {}),
  }
}

async function fetchHandler(request: Request, env: RelayEnv) {
  const url = new URL(request.url)
  if (request.method === 'GET' && url.pathname === '/')
    return text('powerbox relay', 200)
  if (
    request.method !== 'POST' ||
    (url.pathname !== PATHS.health && url.pathname !== PATHS.send)
  )
    return text('Not found', 404)
  const cfg = config(env)
  if (typeof cfg === 'string') return text(cfg, 503)
  const refuse = (error: string) =>
    Response.json({ ok: false, sent: false, error }, { status: 401 })
  if (request.headers.get(HEADERS.relay) !== cfg.id) {
    await request.body?.cancel().catch(() => {})
    return refuse('Unknown relay ID.')
  }
  const body = await readLimited(request.body, MAX_SEND_REQUEST_BYTES)
  if (!body) return text('Request too large', 413)
  let nonce: string
  try {
    nonce = (
      await verifyRequest({
        secret: cfg.secret,
        method: request.method,
        path: url.pathname,
        headers: request.headers,
        body,
      })
    ).nonce
  } catch (error) {
    if (error instanceof SignatureError) return refuse(error.message)
    throw error
  }
  const reply = (data: unknown, status = 200) =>
    signedJson(cfg.secret, nonce, data, status)

  if (url.pathname === PATHS.health) {
    let inbound = { ok: false, detail: 'Not tested' }
    try {
      const nonceBody = new Uint8Array(
        new TextEncoder().encode(JSON.stringify({ nonce })),
      )
      const { status, data } = await call(cfg, PATHS.ping, nonceBody)
      inbound =
        status === 200 && data?.ok
          ? { ok: true, detail: 'powerbox accepted a signed test delivery' }
          : {
              ok: false,
              detail: `powerbox answered ${status}${data?.error ? ': ' + data.error : ''}`,
            }
    } catch {
      inbound = { ok: false, detail: 'powerbox is unreachable from the relay' }
    }
    const report: HealthReport = {
      protocol: PROTOCOL_VERSION,
      relay: cfg.id,
      version: RELAY_VERSION,
      sending: !!env.EMAIL,
      powerbox: cfg.origin,
      inbound,
    }
    return reply(report)
  }

  // POST /v1/send
  let message: unknown
  try {
    message = JSON.parse(new TextDecoder().decode(body))
  } catch {
    message = null
  }
  if (!validSend(message))
    return reply(
      {
        ok: false,
        sent: false,
        error: 'Invalid message.',
      } satisfies SendResult,
      400,
    )
  if (!env.EMAIL)
    return reply(
      {
        ok: false,
        sent: false,
        error: 'The relay has no EMAIL binding. Redeploy it.',
      } satisfies SendResult,
      503,
    )
  try {
    const result = await env.EMAIL.send(toBinding(message))
    return reply({
      ok: true,
      messageId: result.messageId,
    } satisfies SendResult)
  } catch (error) {
    const result = classifySendError(error)
    console.error('Relay send failed:', result.code ?? 'no code')
    // Cloudflare refused the message outright, so the draft can be sent again.
    if (result.refused)
      return reply(
        {
          ok: false,
          sent: false,
          error: result.message,
          code: result.code,
        } satisfies SendResult,
        422,
      )
    // Otherwise it may have gone out. powerbox keeps it in the Outbox.
    return reply(
      {
        ok: false,
        sent: 'unknown',
        error: 'Cloudflare: ' + result.message,
        code: result.code,
      } satisfies SendResult,
      502,
    )
  }
}

export default {
  fetch: fetchHandler,
  email,
} satisfies ExportedHandler<RelayEnv>
