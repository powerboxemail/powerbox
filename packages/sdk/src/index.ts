export type ApiKeyMode = 'read-only' | 'draft-only' | 'send-guarded'

export interface PowerboxClientOptions {
  baseUrl: string
  apiKey: string
  fetch?: typeof fetch
}

export interface SendEmailInput {
  from: string
  to: string | string[]
  cc?: string
  bcc?: string
  subject: string
  text?: string
  html?: string
  inReplyTo?: string
  idempotencyKey?: string
  /**
   * When to send it: a `Date`, milliseconds since 1970, or an ISO time with
   * its offset, up to a year ahead. Left out, it's sent now.
   */
  sendAt?: Date | number | string
}

export interface SendResult {
  ok: boolean
  seq: number
  /** Set when it's waiting to go out at `sendAt`. */
  scheduled?: boolean
  id?: string
  sendAt?: number
}

export interface ScheduledItem {
  id: string
  from: string
  to: string
  subject: string
  snippet: string
  updatedAt: number
  /** How many files it carries. */
  files: number
  sendAt: number
  state: 'scheduled' | 'sending' | 'failed'
  /** Why it couldn't be sent, after a failure. */
  error: string | null
  /** When it's tried again, after a failure that may pass. */
  retryAt: number | null
}

export interface CreateDraftInput {
  from: string
  to: string
  subject: string
  html: string
  cc?: string
  bcc?: string
}

export interface MessageItem {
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
  unread: boolean
  starred: boolean
  attachments: string[]
  labels?: string[]
}

export class PowerboxApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.name = 'PowerboxApiError'
    this.status = status
  }
}

function validateBaseUrl(raw: string): string {
  const parsed = new URL(raw.trim())
  const isLoopback = ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(parsed.hostname)
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) {
    throw new Error('PowerboxClient requires https:// for remote servers (http:// allowed only for loopback).')
  }
  return parsed.origin + parsed.pathname.replace(/\/$/, '')
}

export class PowerboxClient {
  readonly baseUrl: string
  private readonly apiKey: string
  private readonly fetchFn: typeof fetch

  constructor(options: PowerboxClientOptions) {
    this.baseUrl = validateBaseUrl(options.baseUrl)
    this.apiKey = options.apiKey.trim()
    this.fetchFn = options.fetch ?? fetch
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    body?: unknown,
    idempotencyKey?: string,
  ): Promise<T> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
    }
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey

    const res = await this.fetchFn(`${this.baseUrl}${path}`, {
      method,
      redirect: 'error',
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    const text = await res.text()
    const json = text ? (JSON.parse(text) as Record<string, unknown>) : {}
    if (!res.ok) {
      throw new PowerboxApiError(
        res.status,
        String(json.error ?? json.message ?? `HTTP ${res.status}`),
      )
    }
    return json as T
  }

  async send(input: SendEmailInput): Promise<SendResult> {
    const { idempotencyKey, sendAt, ...payload } = input
    return this.request(
      'POST',
      '/api/v1/send',
      sendAt === undefined
        ? payload
        : { ...payload, sendAt: sendAt instanceof Date ? sendAt.getTime() : sendAt },
      idempotencyKey ?? crypto.randomUUID(),
    )
  }

  /** Mail waiting to go out, and mail that couldn't be sent on time. */
  async listScheduled(): Promise<{ items: ScheduledItem[] }> {
    return this.request('GET', '/api/v1/scheduled')
  }

  /** Stops a scheduled message. It's kept as a draft. */
  async cancelScheduled(id: string): Promise<{ ok: boolean; cancelled: boolean; seq: number }> {
    return this.request('DELETE', `/api/v1/scheduled/${encodeURIComponent(id)}`)
  }

  async listMessages(opts?: {
    folder?: string
    q?: string
    limit?: number
    before?: number
  }): Promise<{ cursor: number; hasMore: boolean; items: MessageItem[] }> {
    const params = new URLSearchParams()
    if (opts?.folder) params.set('folder', opts.folder)
    if (opts?.q) params.set('q', opts.q)
    if (opts?.limit) params.set('limit', String(opts.limit))
    if (opts?.before) params.set('before', String(opts.before))
    const qs = params.toString()
    return this.request('GET', `/api/v1/messages${qs ? `?${qs}` : ''}`)
  }

  async getThread(threadId: string): Promise<{ threadId: string; items: MessageItem[] }> {
    return this.request('GET', `/api/v1/threads/${encodeURIComponent(threadId)}`)
  }

  async createDraft(input: CreateDraftInput): Promise<{ id: string; seq: number }> {
    const created = await this.request<{ draft: { id: string; version: number } }>(
      'POST',
      '/api/v1/drafts',
      { op: 'new', from: input.from, to: input.to, subject: input.subject },
    )
    const saved = await this.request<{ seq: number }>('POST', '/api/v1/drafts', {
      op: 'save',
      id: created.draft.id,
      from: input.from,
      to: input.to,
      cc: input.cc ?? '',
      bcc: input.bcc ?? '',
      subject: input.subject,
      html: input.html,
      version: created.draft.version,
    })
    return { id: created.draft.id, seq: saved.seq }
  }

  async act(input: {
    action: string
    threads?: string[]
    ids?: string[]
    label?: string
    assignee?: string
    until?: number
  }): Promise<{ ok?: boolean; seq: number }> {
    return this.request('POST', '/api/v1/actions', input, crypto.randomUUID())
  }

  async mcpRpc<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    id: string | number | null = 1,
  ): Promise<T> {
    return this.request('POST', '/api/v1/mcp', {
      jsonrpc: '2.0',
      id,
      method,
      params,
    })
  }
}

async function hmacSha256Hex(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload))
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, '0')).join('')
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

export async function verifyWebhookSignature(options: {
  secret: string
  signatureHeader: string | null
  rawBody: string
  nowSec?: number
  toleranceSec?: number
}): Promise<boolean> {
  if (!options.signatureHeader) return false
  const parts = Object.fromEntries(
    options.signatureHeader
      .split(',')
      .map((s) => s.trim().split('=', 2))
      .filter((kv): kv is [string, string] => kv.length === 2),
  )
  const ts = Number(parts.t)
  const v1 = parts.v1
  if (!Number.isFinite(ts) || !v1) return false
  const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000)
  if (Math.abs(nowSec - ts) > (options.toleranceSec ?? 300)) return false
  const expected = await hmacSha256Hex(options.secret, `${ts}.${options.rawBody}`)
  return timingSafeEqual(v1, expected)
}
