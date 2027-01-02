import type { Store } from '@powerbox/storage'
import type { EventName } from '@powerbox/powerapps'
import { today } from './config'
import type { AppsRuntime, Invocation, Job } from './runner'
import type { AppSpec } from './store'

/** One app's work on one message. */
export type Work = { app: string; event: EventName; message: string }

const MINUTE = 60_000
const HOUR = 60 * MINUTE
/** How long to wait after each busy answer. After the last, it's given up. */
const RETRY_AFTER = [2 * MINUTE, 10 * MINUTE, 30 * MINUTE, 2 * HOUR, 6 * HOUR]
/** Longer than any run may take, so only a run that died is taken over. */
const LEASE = 5 * MINUTE

/**
 * Takes one piece of work, or returns false when it's done, being done, or
 * not due yet. Queues can deliver a job twice; this makes sure an app
 * handles it once.
 */
export async function claim(db: Store, w: Work, now = Date.now()) {
  return !!(await db.run(
    `INSERT INTO app_work(app_id,event,message_id,state,attempts,at) VALUES (?,?,?,'running',1,?)
    ON CONFLICT(app_id,event,message_id) DO UPDATE SET state='running', attempts=attempts+1, at=excluded.at
    WHERE (app_work.state='waiting' AND app_work.at<=excluded.at) OR (app_work.state='running' AND app_work.at<excluded.at-?)`,
    w.app,
    w.event,
    w.message,
    now,
    LEASE,
  ))
}

const settle = (db: Store, w: Work, state: string, at: number, error: string | null) =>
  db.run('UPDATE app_work SET state=?, at=?, error=? WHERE app_id=? AND event=? AND message_id=?', state, at, error, w.app, w.event, w.message)

/** The first moment of tomorrow in UTC, when the day's AI calls start over. */
export const tomorrow = (now: number) => (Math.floor(now / (24 * HOUR)) + 1) * 24 * HOUR

/**
 * Records how work ended. When the model was busy it's tried again later;
 * out of AI calls for the day, it waits until tomorrow and the owner is told
 * once.
 */
export async function finish(rt: AppsRuntime, spec: AppSpec, w: Work, result: Invocation, now = Date.now()) {
  const { db } = rt
  if (!result.error) return settle(db, w, 'done', now, null)
  if (result.cause === 'limit') {
    // Spread over the first half hour, so they don't all start at midnight.
    await settle(db, w, 'waiting', tomorrow(now) + Math.floor(Math.random() * 30) * MINUTE, result.error)
    await tellLimited(rt, spec, result.error, now)
    return
  }
  if (result.cause === 'busy') {
    const [row] = await db.all<{ attempts: number }>(
      'SELECT attempts FROM app_work WHERE app_id=? AND event=? AND message_id=?',
      w.app,
      w.event,
      w.message,
    )
    const wait = RETRY_AFTER[(row?.attempts ?? 1) - 1]
    if (wait) return settle(db, w, 'waiting', now + wait, result.error)
  }
  await settle(db, w, 'failed', now, result.error)
}

/** Tells the owner, once a day, that an app is out of AI calls. */
export async function tellLimited(rt: AppsRuntime, spec: AppSpec, why: string, now = Date.now()) {
  const day = today(now)
  const first = await rt.db.run('UPDATE apps SET limited_day=? WHERE id=? AND limited_day IS NOT ?', day, spec.id, day)
  if (first)
    await rt.db.run(
      'INSERT INTO app_notifications(app_id,at,title,body) VALUES (?,?,?,?)',
      spec.id,
      now,
      `${spec.name} is out of AI calls for today`,
      `${why} Mail that needs AI waits until tomorrow.`,
    )
}

const jobOf = (r: { app_id: string; event: string; message_id: string }): Job | null =>
  r.event === 'mail.received' || r.event === 'mail.review'
    ? { type: r.event, messageId: r.message_id, appId: r.app_id }
    : r.event === 'mail.sent'
      ? { type: 'mail.sent', messageId: r.message_id, draftId: r.message_id, appId: r.app_id }
      : null

/** Queues work whose wait is over, and work a stopped Worker left behind. */
export async function dueWork(rt: AppsRuntime, now = Date.now()) {
  const rows = await rt.db.all<{ app_id: string; event: string; message_id: string }>(
    `SELECT w.app_id,w.event,w.message_id FROM app_work w JOIN apps a ON a.id=w.app_id AND a.mode<>'off'
    WHERE (w.state='waiting' AND w.at<=?) OR (w.state='running' AND w.at<?) ORDER BY w.at LIMIT 100`,
    now,
    now - LEASE,
  )
  for (const r of rows) {
    const job = jobOf(r)
    if (job) await rt.enqueue(job)
  }
  return rows.length
}

/** Tries everything an app couldn't finish again, now. */
export async function retryWork(rt: AppsRuntime, app: string, now = Date.now()) {
  await rt.db.run("UPDATE app_work SET state='waiting', at=?, attempts=0 WHERE app_id=? AND state IN ('waiting','failed')", now, app)
  return dueWork(rt, now)
}

/** What an app still has to do, or couldn't. */
export async function pendingWork(db: Store, app: string) {
  return db.all<{
    event: string
    message_id: string
    state: 'waiting' | 'failed'
    attempts: number
    at: number
    error: string | null
    subject: string | null
    thread_id: string | null
    folder: string | null
  }>(
    `SELECT w.event,w.message_id,w.state,w.attempts,w.at,w.error,m.subject,m.thread_id,m.folder
    FROM app_work w LEFT JOIN messages m ON m.id=w.message_id
    WHERE w.app_id=? AND w.state IN ('waiting','failed') ORDER BY w.at DESC LIMIT 50`,
    app,
  )
}

/** Forgets finished work after two weeks, far past any queue's redelivery. */
export async function pruneWork(db: Store, now: number) {
  await db.run('DELETE FROM app_work WHERE at<? AND state<>?', now - 14 * 24 * HOUR, 'waiting')
  await db.run("DELETE FROM app_past WHERE updated_at<? AND state<>'running'", now - 90 * 24 * HOUR)
}
