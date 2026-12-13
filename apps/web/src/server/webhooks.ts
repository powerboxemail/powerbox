import type { Store } from '@powerbox/storage'
import { Problem } from './access'

export type WebhookEventType = 'mail.received' | 'mail.sent' | 'mail.bounced'

export const WEBHOOK_EVENTS: readonly WebhookEventType[] = [
  'mail.received',
  'mail.sent',
  'mail.bounced',
]

export type WebhookRecord = {
  id: string
  url: string
  events: WebhookEventType[]
  addressFilter: string | null
  domainFilter: string | null
  active: boolean
  createdBy: string
  createdAt: number
}

type WebhookRow = {
  id: string
  url: string
  secret: string
  events_json: string
  address_filter: string | null
  domain_filter: string | null
  active: number
  created_by: string
  created_at: number
}

const PRIVATE_HOST_RE =
  /^(?:localhost|127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.|0\.0\.0\.0|\[::1\]|::1|fc[0-9a-f]{2}:|fd[0-9a-f]{2}:|fe80:)/i

export function validateWebhookUrl(raw: string, allowLocal = false): string {
  let parsed: URL
  try {
    parsed = new URL(raw.trim())
  } catch {
    throw new Problem(400, 'Invalid webhook URL.')
  }
  if (parsed.protocol !== 'https:' && !(allowLocal && parsed.protocol === 'http:')) {
    throw new Problem(400, 'Webhook URL must use https://.')
  }
  if (!allowLocal && PRIVATE_HOST_RE.test(parsed.hostname)) {
    throw new Problem(400, 'Webhook URL cannot target private or loopback networks.')
  }
  return parsed.toString()
}

function randomWebhookSecret(): string {
  const buf = new Uint8Array(24)
  crypto.getRandomValues(buf)
  return 'whsec_' + Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('')
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message))
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, '0')).join('')
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

export async function signWebhookPayload(
  secret: string,
  timestampSec: number,
  body: string,
): Promise<string> {
  const sig = await hmacHex(secret, `${timestampSec}.${body}`)
  return `t=${timestampSec},v1=${sig}`
}

export async function verifyWebhookSignature(
  secret: string,
  header: string | null,
  body: string,
  nowSec = Math.floor(Date.now() / 1000),
  toleranceSec = 300,
): Promise<boolean> {
  if (!header) return false
  const parts = Object.fromEntries(
    header
      .split(',')
      .map((p) => p.trim().split('=', 2))
      .filter((kv): kv is [string, string] => kv.length === 2),
  )
  const ts = Number(parts.t)
  const v1 = parts.v1
  if (!Number.isFinite(ts) || !v1) return false
  if (Math.abs(nowSec - ts) > toleranceSec) return false
  const expected = await hmacHex(secret, `${ts}.${body}`)
  return timingSafeEqual(v1, expected)
}

export async function createWebhook(
  db: Store,
  createdBy: string,
  input: {
    url: string
    events: WebhookEventType[]
    addressFilter?: string
    domainFilter?: string
  },
  allowLocal = false,
): Promise<{ webhook: WebhookRecord; secret: string }> {
  const url = validateWebhookUrl(input.url, allowLocal)
  const id = crypto.randomUUID()
  const secret = randomWebhookSecret()
  const now = Date.now()
  const events = [...new Set(input.events)]
  const addressFilter = input.addressFilter?.trim().toLowerCase() || null
  const domainFilter = input.domainFilter?.trim().toLowerCase().replace(/^@/, '') || null

  await db.run(
    `INSERT INTO webhooks(id, url, secret, events_json, address_filter, domain_filter, active, created_by, created_at)
     VALUES (?,?,?,?,?,?,1,?,?)`,
    id,
    url,
    secret,
    JSON.stringify(events),
    addressFilter,
    domainFilter,
    createdBy,
    now,
  )

  return {
    secret,
    webhook: {
      id,
      url,
      events,
      addressFilter,
      domainFilter,
      active: true,
      createdBy,
      createdAt: now,
    },
  }
}

export async function listWebhooks(db: Store): Promise<WebhookRecord[]> {
  const rows = await db.all<WebhookRow>(
    'SELECT * FROM webhooks WHERE active = 1 ORDER BY created_at DESC',
  )
  return rows.map((r) => ({
    id: r.id,
    url: r.url,
    events: JSON.parse(r.events_json) as WebhookEventType[],
    addressFilter: r.address_filter,
    domainFilter: r.domain_filter,
    active: !!r.active,
    createdBy: r.created_by,
    createdAt: r.created_at,
  }))
}

export async function deleteWebhook(db: Store, id: string): Promise<boolean> {
  const [row] = await db.all<{ id: string }>('SELECT id FROM webhooks WHERE id=?', id)
  if (!row) return false
  await db.run('DELETE FROM webhooks WHERE id=?', id)
  return true
}

export async function dispatchWebhookEvent(
  db: Store,
  event: WebhookEventType,
  payload: {
    address: string
    messageId?: string
    threadId?: string
    from?: string
    to?: string
    subject?: string
    [key: string]: unknown
  },
  fetchFn: typeof fetch = fetch,
): Promise<{ attempted: number; delivered: number }> {
  const rows = await db.all<WebhookRow>('SELECT * FROM webhooks WHERE active = 1')
  const address = payload.address.trim().toLowerCase()
  const domain = address.split('@')[1] ?? ''
  const ts = Math.floor(Date.now() / 1000)
  const envelope = JSON.stringify({
    id: crypto.randomUUID(),
    event,
    createdAt: Date.now(),
    data: payload,
  })

  let attempted = 0
  let delivered = 0
  for (const hook of rows) {
    const events = JSON.parse(hook.events_json) as string[]
    if (!events.includes(event)) continue
    if (hook.address_filter && hook.address_filter !== address) continue
    if (hook.domain_filter && hook.domain_filter !== domain) continue
    attempted++
    const signature = await signWebhookPayload(hook.secret, ts, envelope)
    try {
      const res = await fetchFn(hook.url, {
        method: 'POST',
        redirect: 'error',
        headers: {
          'Content-Type': 'application/json',
          'X-Powerbox-Event': event,
          'X-Powerbox-Signature': signature,
        },
        body: envelope,
      })
      if (res.ok) delivered++
    } catch {
      // Delivery failures never break core mail flow.
    }
  }
  return { attempted, delivered }
}
