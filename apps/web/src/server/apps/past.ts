import { Problem } from '../access'
import { config } from './config'
import { applyEffects } from './effects'
import { loadMailEvents } from './events'
import { invoke, type AppsRuntime } from './runner'
import { appRow, has, scopeSql, specOf, type AppSpec } from './store'
import { tellLimited, tomorrow } from './work'

type Row = {
  id: string
  app_id: string
  state: 'running' | 'done' | 'stopped'
  since: number
  cursor_at: number
  cursor_id: string
  total: number
  seen: number
  acted: number
  failed: number
  claimed_until: number
  note: string | null
  created_at: number
  updated_at: number
}

const BATCH = 8
const LEASE = 5 * 60_000
/** The most messages one run goes through, newest first. */
const MAX_PAST = 2000

const received = (spec: AppSpec) => {
  const scope = scopeSql(spec.addresses)
  return { sql: `m.folder IN ('inbox','archive') AND m.delivery<>'app' AND ${scope.sql}`, args: scope.args }
}

export const pastView = (r: Row) => ({
  id: r.id,
  state: r.state,
  total: r.total,
  seen: r.seen,
  acted: r.acted,
  failed: r.failed,
  note: r.note,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
})

export async function lastPast(rt: AppsRuntime, app: string) {
  const [row] = await rt.db.all<Row>('SELECT * FROM app_past WHERE app_id=? ORDER BY created_at DESC LIMIT 1', app)
  return row ? pastView(row) : null
}

/** How many messages a run over the last `days` would read. */
export async function countPast(rt: AppsRuntime, spec: AppSpec, days: number, now = Date.now()) {
  const w = received(spec)
  const [row] = await rt.db.all<{ n: number }>(
    `SELECT count(*) n FROM messages m WHERE ${w.sql} AND m.created_at>=?`,
    ...w.args,
    now - days * 86_400_000,
  )
  return Math.min(MAX_PAST, row?.n ?? 0)
}

/** Starts an app on the mail of the last `days`. One run at a time. */
export async function startPast(rt: AppsRuntime, appId: string, days: number, now = Date.now()) {
  const spec = await specOf(rt.env, await appRow(rt.db, appId))
  if (!spec.manifest.past) throw new Problem(400, `${spec.name} only works on new mail.`)
  if (spec.mode === 'off' || spec.mode === 'dry-run')
    throw new Problem(409, `Turn ${spec.name} on first, so what it finds is kept.`)
  const total = await countPast(rt, spec, days, now)
  if (!total) throw new Problem(404, 'There’s no mail from that time.')
  const id = crypto.randomUUID()
  const started = await rt.db.run(
    `INSERT INTO app_past(id,app_id,state,since,cursor_at,cursor_id,total,created_at,updated_at)
    SELECT ?,?,'running',?,?,'~',?,?,? WHERE NOT EXISTS (SELECT 1 FROM app_past WHERE app_id=? AND state='running')`,
    id,
    appId,
    now - days * 86_400_000,
    now,
    total,
    now,
    now,
    appId,
  )
  if (!started) throw new Problem(409, `${spec.name} is already going through past mail.`)
  await rt.enqueue({ type: 'past', id })
}

export async function stopPast(rt: AppsRuntime, appId: string) {
  await rt.db.run("UPDATE app_past SET state='stopped', note=NULL, updated_at=? WHERE app_id=? AND state='running'", Date.now(), appId)
}

/** Carries on with runs that paused or lost their Worker. */
export async function resumePast(rt: AppsRuntime, now = Date.now()) {
  for (const { id } of await rt.db.all<{ id: string }>(
    "SELECT id FROM app_past WHERE state='running' AND claimed_until<=? LIMIT 20",
    now,
  ))
    await rt.enqueue({ type: 'past', id })
}

/** Goes through the next few messages, then queues itself for the rest. */
export async function stepPast(rt: AppsRuntime, id: string, now = Date.now()) {
  const { db } = rt
  const claimed = await db.run(
    "UPDATE app_past SET claimed_until=? WHERE id=? AND state='running' AND claimed_until<=?",
    now + LEASE,
    id,
    now,
  )
  if (!claimed) return
  const [run] = await db.all<Row>('SELECT * FROM app_past WHERE id=?', id)
  const row = await appRow(db, run.app_id).catch(() => null)
  const settings = await config(db)
  const end = (state: 'done' | 'stopped', note: string | null) =>
    db.run('UPDATE app_past SET state=?, note=?, claimed_until=0, updated_at=? WHERE id=?', state, note, Date.now(), id)
  if (!row || row.mode === 'off' || row.mode === 'dry-run') return void (await end('stopped', 'The app was turned off.'))
  // Paused: the cron trigger tries again.
  if (settings.paused === '1')
    return void (await db.run('UPDATE app_past SET claimed_until=0, note=? WHERE id=?', 'Apps are paused.', id))
  // It can't reach websites about old mail either, so nobody gets alerts.
  const spec: AppSpec = { ...(await specOf(rt.env, row)), network: [] }
  const w = received(spec)
  const left = MAX_PAST - run.seen
  const mails = await loadMailEvents(
    db,
    `${w.sql} AND m.created_at>=? AND (m.created_at<? OR (m.created_at=? AND m.id<?))`,
    [...w.args, run.since, run.cursor_at, run.cursor_at, run.cursor_id],
    has(spec, 'mail.read'),
    Math.min(BATCH, left),
  )
  const results = await Promise.all(
    mails.map(async (mail) => {
      const past = { ...mail, past: true }
      const result = await invoke(rt, spec, { type: 'mail.received', mail: past }, { messageId: mail.id, timezone: settings.timezone })
      return { mail: past, result }
    }),
  )
  // In order, and only up to the first message that has to wait: the cursor
  // marks everything before it as finished.
  let seen = 0
  let acted = 0
  let failed = 0
  let last: { at: number; id: string } | null = null
  let pause: { until: number; note: string } | null = null
  for (const { mail, result } of results) {
    if (result.cause === 'limit') {
      pause = { until: tomorrow(now), note: 'Out of AI calls for today. It carries on tomorrow.' }
      await tellLimited(rt, spec, result.error ?? '', now)
      break
    }
    if (result.cause === 'busy') {
      pause = { until: now + 5 * 60_000, note: 'The AI model is busy. It carries on in a few minutes.' }
      break
    }
    if (result.error) failed++
    else if (result.effects.length) {
      const { outcomes } = await applyEffects(rt, spec, { type: 'mail.received', mail }, result.effects, { past: true })
      if (outcomes.some((o) => o.status === 'applied')) acted++
    }
    seen++
    last = { at: mail.receivedAt, id: mail.id }
  }
  await db.run(
    `UPDATE app_past SET seen=seen+?, acted=acted+?, failed=failed+?, cursor_at=coalesce(?,cursor_at), cursor_id=coalesce(?,cursor_id),
    claimed_until=?, note=?, updated_at=? WHERE id=?`,
    seen,
    acted,
    failed,
    last?.at ?? null,
    last?.id ?? null,
    pause?.until ?? 0,
    pause?.note ?? null,
    Date.now(),
    id,
  )
  if (pause) return
  if (mails.length < Math.min(BATCH, left) || left <= BATCH) return void (await end('done', null))
  await rt.enqueue({ type: 'past', id })
}
