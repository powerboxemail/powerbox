import { AsyncLocalStorage } from 'node:async_hooks'
import type { Store } from '@powerbox/storage'

/**
 * The workspace's audit log: who changed what, when and from where. Only
 * admins can read it. Entries can't be edited, and the database refuses to
 * delete one before its year is up (see migration 0016).
 *
 * Nothing secret goes in: no passwords, tokens, keys, subjects or message
 * text. Record what changed and who it concerned.
 */

export const AUDIT_CATEGORIES = [
  'sign-in',
  'team',
  'domains',
  'addresses',
  'accounts',
  'mail',
  'data',
  'developers',
  'api',
  'apps',
  'billing',
] as const
export type AuditCategory = (typeof AUDIT_CATEGORIES)[number]
export type AuditStatus = 'ok' | 'denied' | 'error'
/** How a change was made. `schedule` is powerbox itself, sending a scheduled message. */
export type AuditVia = 'web' | 'device' | 'api-key' | 'schedule'

/** Who is acting and from where, taken from the request. */
export type AuditSource = {
  actor: string
  via: AuditVia
  keyId?: string | null
  ip?: string | null
  agent?: string | null
}

export type AuditEntry = {
  category: AuditCategory
  /** What happened, like `domain.connect`. The page has names for these. */
  action: string
  target?: string | null
  status?: AuditStatus
  detail?: string | null
}

export type AuditEvent = {
  seq: number
  at: number
  actor: string
  via: AuditVia
  keyId: string | null
  /** The API key's name, when one was used. */
  keyName: string | null
  category: AuditCategory
  action: string
  target: string | null
  status: AuditStatus
  detail: string | null
  ip: string | null
  agent: string | null
}

export const AUDIT_DAYS = 365
const DAY = 86_400_000

const clip = (value: string | null | undefined, max: number) =>
  value
    ? value
        // Control characters could forge lines in an export or a terminal.
        .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
        .trim()
        .slice(0, max) || null
    : null

type Origin = Pick<AuditSource, 'ip' | 'agent'>
const origins = new AsyncLocalStorage<Origin>()

/**
 * Runs a request with where it came from at hand, so code far from the
 * request can record an entry without passing it along.
 */
export const withOrigin = <T>(request: Request, fn: () => T) =>
  origins.run(
    {
      ip: request.headers.get('cf-connecting-ip'),
      agent: request.headers.get('user-agent'),
    },
    fn,
  )

/**
 * Adds an entry. It never throws: what it records already happened, so
 * failing the request would only hide that. A lost entry is logged. The
 * address and browser come from the current request unless given.
 */
export async function recordAudit(
  db: Store,
  source: AuditSource,
  entry: AuditEntry,
  now = Date.now(),
) {
  const { ip, agent } = { ...origins.getStore(), ...source }
  try {
    await db.run(
      `INSERT INTO audit_events(at,actor,via,key_id,category,action,target,status,detail,ip,agent)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      now,
      clip(source.actor, 254) ?? 'unknown',
      source.via,
      source.keyId ?? null,
      entry.category,
      entry.action.slice(0, 80),
      clip(entry.target, 500),
      entry.status ?? 'ok',
      clip(entry.detail, 500),
      clip(ip, 64),
      clip(agent, 300),
    )
  } catch {
    console.error('powerbox could not write an audit entry', entry.action)
  }
}

const FAILURES_PER_HOUR = 20

/**
 * Records a failed sign-in. One network address can add at most 20 an hour,
 * so someone guessing passwords can't fill the log.
 */
export async function recordFailedSignIn(
  db: Store,
  source: AuditSource,
  entry: AuditEntry,
  now = Date.now(),
) {
  const [row] = await db
    .all<{ n: number }>(
      `SELECT count(*) n FROM (
        SELECT 1 FROM audit_events
        WHERE at>? AND category='sign-in' AND status<>'ok' AND ip IS ? LIMIT ?)`,
      now - 3_600_000,
      clip(source.ip ?? origins.getStore()?.ip, 64),
      FAILURES_PER_HOUR,
    )
    .catch(() => [{ n: 0 }])
  if ((row?.n ?? 0) < FAILURES_PER_HOUR)
    await recordAudit(db, source, { status: 'denied', ...entry }, now)
}

/** Records a sign-in, or a failed one within its hourly limit. */
export const recordSignIn = (db: Store, actor: string, entry: AuditEntry) =>
  (entry.status === 'denied' ? recordFailedSignIn : recordAudit)(
    db,
    { actor, via: 'web' },
    entry,
  )

export type AuditQuery = {
  category?: AuditCategory
  status?: AuditStatus
  actor?: string
  /** Text to find in the action, target, detail, person or IP address. */
  q?: string
  from?: number
  to?: number
  /** Only entries older than this one, for the next page. */
  before?: number
  limit?: number
}

type Row = Omit<AuditEvent, 'keyId' | 'keyName'> & {
  key_id: string | null
  key_name: string | null
}

export async function listAudit(
  db: Store,
  query: AuditQuery,
): Promise<{ items: AuditEvent[]; next: number | null }> {
  const limit = Math.max(1, Math.min(500, Math.floor(query.limit ?? 50)))
  const where: string[] = []
  const values: (string | number)[] = []
  const add = (sql: string, ...bound: (string | number)[]) => {
    where.push(sql)
    values.push(...bound)
  }
  if (query.category) add('e.category=?', query.category)
  if (query.status) add('e.status=?', query.status)
  if (query.actor) add('e.actor=? COLLATE NOCASE', query.actor)
  if (query.from !== undefined) add('e.at>=?', query.from)
  if (query.to !== undefined) add('e.at<?', query.to)
  if (query.before !== undefined) add('e.seq<?', query.before)
  for (const word of (query.q ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 8))
    // instr, not LIKE: % and _ in a search are just characters.
    add(
      `instr(lower(e.action||' '||e.actor||' '||coalesce(e.target,'')||' '||coalesce(e.detail,'')||' '||coalesce(e.ip,'')||' '||coalesce(k.name,'')), ?)>0`,
      word.toLowerCase(),
    )
  const rows = await db.all<Row>(
    `SELECT e.seq,e.at,e.actor,e.via,e.key_id,k.name key_name,e.category,e.action,e.target,e.status,e.detail,e.ip,e.agent
     FROM audit_events e LEFT JOIN api_keys k ON k.id=e.key_id
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY e.seq DESC LIMIT ?`,
    ...values,
    limit + 1,
  )
  const page = rows.slice(0, limit)
  return {
    items: page.map(({ key_id, key_name, ...r }) => ({
      ...r,
      keyId: key_id,
      keyName: key_name,
    })),
    next: rows.length > limit ? page[page.length - 1].seq : null,
  }
}

/**
 * What a sign-in request did, for the log: the edition's own endpoints under
 * `/api/auth/`. Null for ones that change nothing.
 */
export function signInEntry(path: string, status: number): AuditEntry | null {
  const action = {
    '/api/auth/sign-in/email': 'sign-in',
    '/api/auth/sign-out': 'sign-out',
    '/api/auth/sign-up/email': 'account.create',
    '/api/auth/change-password': 'password.change',
    '/api/auth/recover': 'password.reset',
    '/api/auth/reset-password': 'password.reset',
  }[path]
  // A server error isn't someone being refused.
  if (!action || status >= 500) return null
  const ok = status < 400
  return {
    category: 'sign-in',
    action,
    status: ok ? 'ok' : 'denied',
    detail: ok ? null : status === 429 ? 'Too many attempts' : 'Refused',
  }
}

/** Runs a sign-in request and records what it did. `who` is asked first: signing out ends the session. */
export async function auditedSignIn(
  request: Request,
  who: () => Promise<string | null>,
  run: () => Promise<Response>,
  record: (actor: string, entry: AuditEntry) => Promise<unknown>,
) {
  const path = new URL(request.url).pathname
  if (request.method !== 'POST' || !signInEntry(path, 200)) return run()
  const body = (await request
    .clone()
    .json()
    .catch(() => null)) as { email?: unknown } | null
  const actor =
    typeof body?.email === 'string' && body.email
      ? body.email.trim().toLowerCase()
      : await who().catch(() => null)
  let status = 500
  try {
    const response = await run()
    status = response.status
    return response
  } catch (error) {
    status = (error as { status?: number })?.status ?? 500
    throw error
  } finally {
    const entry = signInEntry(path, status)
    // Signing out without a session is nobody signing out.
    if (entry && (actor || entry.status === 'denied'))
      await record(actor ?? 'unknown', entry)
  }
}

/** Everyone in the log, to filter by. */
export async function auditActors(db: Store) {
  const rows = await db.all<{ actor: string }>(
    "SELECT actor FROM audit_events WHERE NOT (category='sign-in' AND status<>'ok') GROUP BY actor COLLATE NOCASE ORDER BY actor COLLATE NOCASE LIMIT 200",
  )
  return rows.map((r) => r.actor)
}

/** One CSV field. A leading =, +, - or @ would run as a formula in a spreadsheet. */
export function csvField(value: string | number | null) {
  let text = value === null ? '' : String(value)
  if (/^[=+\-@\t\r]/.test(text)) text = "'" + text
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

const CSV_COLUMNS = [
  'time',
  'person',
  'via',
  'api_key',
  'category',
  'action',
  'target',
  'result',
  'detail',
  'ip',
  'user_agent',
]

/** Everything a query matches as CSV, read a page at a time as it downloads. */
export function auditCsv(db: Store, query: AuditQuery) {
  const encoder = new TextEncoder()
  let before = query.before
  let started = false
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!started) {
        started = true
        // The byte order mark makes Excel read it as UTF-8.
        controller.enqueue(
          encoder.encode('\ufeff' + CSV_COLUMNS.join(',') + '\r\n'),
        )
      }
      const { items, next } = await listAudit(db, {
        ...query,
        before,
        limit: 500,
      })
      if (items.length)
        controller.enqueue(
          encoder.encode(
            items
              .map((e) =>
                [
                  new Date(e.at).toISOString(),
                  e.actor,
                  e.via,
                  e.keyName ?? e.keyId,
                  e.category,
                  e.action,
                  e.target,
                  e.status,
                  e.detail,
                  e.ip,
                  e.agent,
                ]
                  .map(csvField)
                  .join(','),
              )
              .join('\r\n') + '\r\n',
          ),
        )
      if (next === null) controller.close()
      else before = next
    },
  })
}

/** Drops entries past the retention window, some at a time. */
export async function pruneAudit(db: Store, now = Date.now()) {
  // The database compares with its own clock, so leave it a day's slack.
  await db.run(
    'DELETE FROM audit_events WHERE seq IN (SELECT seq FROM audit_events WHERE at<? ORDER BY at LIMIT 5000)',
    now - (AUDIT_DAYS + 1) * DAY,
  )
  await db.run(
    'DELETE FROM api_audit_log WHERE created_at<?',
    now - AUDIT_DAYS * DAY,
  )
}
