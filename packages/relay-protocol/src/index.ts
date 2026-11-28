/**
 * Signed HTTP protocol between Powerbox and its relay Workers.
 *
 * Every request carries the relay ID, a timestamp, a random nonce and an
 * HMAC-SHA256 signature over the method, path, those values, the mail envelope
 * and a SHA-256 of the body. Responses from a relay are signed too, bound to
 * the request's nonce, so Powerbox only trusts answers from the real relay.
 */

export const PROTOCOL_VERSION = 1
/** Largest raw message either side accepts. Matches Powerbox's mailbox limit. */
export const MAX_MESSAGE_BYTES = 8 * 1024 * 1024
/** How far a signed timestamp may drift from the receiver's clock. */
export const MAX_SKEW_MS = 5 * 60 * 1000
export const MIN_SECRET_LENGTH = 32

export const HEADERS = {
  relay: 'x-powerbox-relay',
  timestamp: 'x-powerbox-timestamp',
  nonce: 'x-powerbox-nonce',
  signature: 'x-powerbox-signature',
  from: 'x-powerbox-mail-from',
  to: 'x-powerbox-rcpt-to',
} as const

export const PATHS = {
  /** Relay → Powerbox: deliver one received message. */
  inbound: '/api/relay/inbound',
  /** Relay → Powerbox: prove the relay can reach Powerbox. */
  ping: '/api/relay/ping',
  /** Powerbox → relay: report configuration and test the path back. */
  health: '/v1/health',
  /** Powerbox → relay: send one message through Email Sending. */
  send: '/v1/send',
} as const

export type Envelope = { from?: string; to?: string }

export class SignatureError extends Error {}

export type Bytes = Uint8Array<ArrayBuffer> | ArrayBuffer

const encoder = new TextEncoder()
const keys = new Map<string, Promise<CryptoKey>>()

function key(secret: string) {
  let found = keys.get(secret)
  if (!found) {
    found = crypto.subtle.importKey(
      'raw',
      encoder.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign', 'verify'],
    )
    if (keys.size > 64) keys.clear()
    keys.set(secret, found)
  }
  return found
}

const b64url = (bytes: Uint8Array<ArrayBuffer>) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')

function fromB64url(value: string) {
  const text = atob(value.replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(text, (c) => c.charCodeAt(0))
}

export async function sha256(body: Bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', body))
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('')
}

/** A new random secret suitable for RELAY_SECRET. */
export function createSecret() {
  return b64url(crypto.getRandomValues(new Uint8Array(32)))
}

const clean = (value: string | undefined) => {
  if (value && /[\r\n]/.test(value))
    throw new SignatureError('Header values cannot contain line breaks.')
  return value ?? ''
}

function canonical(parts: {
  method: string
  path: string
  relay: string
  timestamp: string
  nonce: string
  envelope: Envelope
  digest: string
}) {
  return [
    'powerbox-relay-v' + PROTOCOL_VERSION,
    parts.method.toUpperCase(),
    parts.path,
    parts.relay,
    parts.timestamp,
    parts.nonce,
    clean(parts.envelope.from).toLowerCase(),
    clean(parts.envelope.to).toLowerCase(),
    parts.digest,
  ].join('\n')
}

async function mac(secret: string, text: string) {
  return new Uint8Array(
    await crypto.subtle.sign('HMAC', await key(secret), encoder.encode(text)),
  )
}

async function check(secret: string, text: string, signature: string) {
  const match = /^v1=([A-Za-z0-9_-]{43})$/.exec(signature)
  if (!match) return false
  let bytes: Uint8Array<ArrayBuffer>
  try {
    bytes = fromB64url(match[1])
  } catch {
    return false
  }
  // crypto.subtle.verify compares in constant time.
  return crypto.subtle.verify(
    'HMAC',
    await key(secret),
    bytes,
    encoder.encode(text),
  )
}

/** Headers that sign a request from `relay` (or to it) with `secret`. */
export async function signRequest(options: {
  secret: string
  relay: string
  method: string
  path: string
  body: Bytes
  envelope?: Envelope
  now?: number
  nonce?: string
}) {
  const timestamp = String(options.now ?? Date.now())
  const nonce = options.nonce ?? crypto.randomUUID()
  const envelope = options.envelope ?? {}
  const text = canonical({
    method: options.method,
    path: options.path,
    relay: clean(options.relay),
    timestamp,
    nonce,
    envelope,
    digest: await sha256(options.body),
  })
  const headers: Record<string, string> = {
    [HEADERS.relay]: options.relay,
    [HEADERS.timestamp]: timestamp,
    [HEADERS.nonce]: nonce,
    [HEADERS.signature]: 'v1=' + b64url(await mac(options.secret, text)),
  }
  if (envelope.from) headers[HEADERS.from] = envelope.from
  if (envelope.to) headers[HEADERS.to] = envelope.to
  return headers
}

/** The relay ID a request claims, before its signature is checked. */
export function claimedRelay(headers: Headers) {
  const relay = headers.get(HEADERS.relay) ?? ''
  return /^[A-Za-z0-9_-]{1,64}$/.test(relay) ? relay : null
}

/**
 * Checks a signed request. Throws SignatureError when the signature, the
 * timestamp or any signed value is wrong.
 */
export async function verifyRequest(options: {
  secret: string
  method: string
  path: string
  headers: Headers
  body: Bytes
  now?: number
}) {
  const h = options.headers
  const relay = claimedRelay(h)
  const timestamp = h.get(HEADERS.timestamp) ?? ''
  const nonce = h.get(HEADERS.nonce) ?? ''
  const signature = h.get(HEADERS.signature) ?? ''
  if (!relay || !/^\d{13}$/.test(timestamp) || !/^[\w-]{8,64}$/.test(nonce))
    throw new SignatureError('Missing or malformed signature headers.')
  const skew = Math.abs((options.now ?? Date.now()) - Number(timestamp))
  if (skew > MAX_SKEW_MS)
    throw new SignatureError(
      'Signature timestamp is outside the allowed window. Check the clock.',
    )
  const envelope = {
    from: h.get(HEADERS.from) ?? undefined,
    to: h.get(HEADERS.to) ?? undefined,
  }
  const text = canonical({
    method: options.method,
    path: options.path,
    relay,
    timestamp,
    nonce,
    envelope,
    digest: await sha256(options.body),
  })
  if (!(await check(options.secret, text, signature)))
    throw new SignatureError('Signature does not match.')
  return { relay, nonce, envelope }
}

const responseText = async (nonce: string, status: number, body: Bytes) =>
  [
    'powerbox-relay-response-v' + PROTOCOL_VERSION,
    nonce,
    String(status),
    await sha256(body),
  ].join('\n')

/** A JSON response signed for the request that carried `nonce`. */
export async function signedJson(
  secret: string,
  nonce: string,
  data: unknown,
  status = 200,
) {
  const body = new Uint8Array(encoder.encode(JSON.stringify(data)))
  const signature =
    'v1=' + b64url(await mac(secret, await responseText(nonce, status, body)))
  return new Response(body, {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      [HEADERS.signature]: signature,
    },
  })
}

/** Whether `response` was signed by the holder of `secret` for `nonce`. */
export async function verifyResponse(
  secret: string,
  nonce: string,
  status: number,
  headers: Headers,
  body: Bytes,
) {
  return check(
    secret,
    await responseText(nonce, status, body),
    headers.get(HEADERS.signature) ?? '',
  )
}

/** Reads a request or response body, refusing more than `limit` bytes. */
export async function readLimited(
  stream: ReadableStream<Uint8Array> | null,
  limit: number,
) {
  if (!stream) return new Uint8Array(0)
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > limit) {
      await reader.cancel().catch(() => {})
      return null
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  return bytes
}

export type HealthReport = {
  protocol: number
  relay: string
  version: string
  sending: boolean
  powerbox: string
  inbound: { ok: boolean; detail: string }
}

export type SendAttachment = {
  filename: string
  type: string
  disposition: 'attachment' | 'inline'
  contentId?: string
  /** Base64-encoded bytes. */
  content: string
}

export type SendRequest = {
  from: string | { email: string; name: string }
  to: string | string[]
  cc?: string[]
  bcc?: string[]
  subject: string
  text: string
  html?: string
  headers?: Record<string, string>
  attachments?: SendAttachment[]
}

/** Largest send request a relay accepts: attachments travel base64-encoded. */
export const MAX_SEND_REQUEST_BYTES = 40 * 1024 * 1024
/** Cloudflare Email Sending limits. */
export const MAX_RECIPIENTS = 50
export const MAX_ATTACHMENTS = 32

/** Base64 without blowing the stack on large inputs. */
export function toBase64(bytes: Uint8Array) {
  let out = ''
  for (let i = 0; i < bytes.length; i += 0x8000)
    out += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(out)
}

export function fromBase64(text: string) {
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

/**
 * `sent: false` means the relay is sure nothing was submitted, so the same
 * draft can safely be tried again. `sent: 'unknown'` means it might have been.
 */
export type SendResult =
  | { ok: true; messageId: string }
  | {
      ok: false
      sent: false | 'unknown'
      error: string
      /** Cloudflare's Email Sending error code, when there is one. */
      code?: string | null
    }

/**
 * Email Sending error codes that mean Cloudflare refused the message before
 * accepting it, so nothing was sent and the same draft can be sent again.
 * Anything else (E_DELIVERY_FAILED, E_INTERNAL_SERVER_ERROR, unknown) might
 * have been sent. https://developers.cloudflare.com/email-service/
 */
const REFUSED: Record<string, string> = {
  E_VALIDATION_ERROR: 'Cloudflare rejected the message as invalid.',
  E_FIELD_MISSING: 'A required field is missing.',
  E_TOO_MANY_RECIPIENTS: 'Too many recipients (50 at most).',
  E_TOO_MANY_ATTACHMENTS: 'Too many attachments (32 at most).',
  E_CONTENT_TOO_LARGE: 'The message is too large to send.',
  E_SENDER_NOT_VERIFIED: 'This sender address isn’t allowed to send.',
  E_SENDER_DOMAIN_NOT_AVAILABLE:
    'This domain isn’t onboarded to Email Sending on its Cloudflare account.',
  E_SENDER_DOMAIN_NOT_CONFIGURED:
    'This domain isn’t configured for Email Sending yet.',
  E_EMAIL_SENDING_NOT_READY:
    'Email Sending is still being set up for this domain. Try again in a few minutes.',
  E_RECIPIENT_NOT_ALLOWED:
    'Cloudflare doesn’t allow sending to this recipient.',
  E_RECIPIENT_PLAN_RESTRICTED:
    'On the Workers Free plan you can only send to verified destination addresses. Verify this recipient in Email Routing, or upgrade the account to Workers Paid.',
  E_RECIPIENT_SUPPRESSED:
    'This recipient is on the suppression list after earlier bounces or complaints.',
  E_ACCOUNT_SUSPENDED: 'Email Sending is paused for this Cloudflare account.',
  E_RATE_LIMIT_EXCEEDED: 'Sending too fast. Wait a moment and try again.',
  E_DAILY_LIMIT_EXCEEDED: 'The daily sending limit is reached.',
  E_HEADER_NOT_ALLOWED: 'A message header isn’t allowed.',
  E_HEADER_USE_API_FIELD: 'A message header must be set another way.',
  E_HEADER_VALUE_INVALID: 'A message header value is invalid.',
  E_HEADER_VALUE_TOO_LONG: 'A message header is too long.',
  E_HEADER_NAME_INVALID: 'A message header name is invalid.',
  E_HEADERS_TOO_LARGE: 'The message headers are too large.',
  E_HEADERS_TOO_MANY: 'The message has too many headers.',
}

/** Whether an error from `SendEmail.send()` proves nothing was sent. */
export function classifySendError(error: unknown): {
  refused: boolean
  code: string | null
  message: string
} {
  const raw = error instanceof Error ? error.message : String(error)
  const code =
    error && typeof error === 'object' && 'code' in error
      ? String((error as { code: unknown }).code)
      : (/\bE_[A-Z_]+\b/.exec(raw)?.[0] ?? null)
  // A malformed call throws a TypeError before anything is sent.
  if (error instanceof TypeError && !code)
    return { refused: true, code: null, message: raw.slice(0, 300) }
  if (code && code in REFUSED)
    return { refused: true, code, message: REFUSED[code] }
  return { refused: false, code, message: raw.slice(0, 300) || 'Send failed.' }
}
