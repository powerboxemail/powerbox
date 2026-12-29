import type { Store } from '@powerbox/storage'
import { Problem, type Settings } from './access'
import {
  assertSendAddress,
  resolveAccessScope,
  type AccessScope,
} from './access-scope'
import { accountForAddress, transportFor } from './accounts'
import {
  activeApiKey,
  consumeApiKeySendQuota,
  keyActor,
  type ApiKeyRecord,
} from './api-keys'
import { recordAudit } from './audit'
import {
  composeDraft,
  deleteDraft,
  getDraft,
  sendStoredDraft,
  summaryOf,
  type ScheduleState,
} from './drafts'
import type { Actor } from './edition'
import { wakeAt } from './live'
import { SendFailed } from './mail'
import { currentMember } from './member'
import { recordSync } from './sync'
import { dispatchWebhookEvent } from './webhooks'

/**
 * Send later. A scheduled message stays a draft, locked, with a row in
 * `scheduled_sends`. The workspace's hub wakes at the time it's due
 * (live-hub.ts), and the 5-minute cron catches anything the hub missed.
 *
 * A row is claimed before its message is sent, and the Outbox claim in
 * `sendDraft` allows one submission per draft, so a message goes out once
 * however many of these run at the same time.
 */

const MINUTE = 60_000
/** Clocks differ a little: a time this far in the past still means now. */
const GRACE = 2 * MINUTE
export const MAX_AHEAD_DAYS = 365
const MAX_SCHEDULED = 200
/** A send that hasn't finished after this long was cut off. */
const LEASE = 10 * MINUTE
const RETRIES = [5, 10, 20, 40, 60].map((m) => m * MINUTE)
/**
 * Past this, a message isn't sent any more: "good morning" the next day is
 * worse than asking what to do.
 */
const TOO_LATE = 6 * 60 * MINUTE

type Row = {
  draft_id: string
  owner: string
  send_at: number
  next_at: number
  state: ScheduleState
  attempts: number
  error: string | null
  key_id: string | null
}

/** Sets a draft to go out at `at`, or moves one that's already scheduled. */
export async function scheduleDraft(
  env: Settings,
  db: Store,
  actor: Actor,
  input: { id: string; at: number; version?: number },
  apiKey?: ApiKeyRecord,
  now = Date.now(),
  accessScope?: AccessScope,
) {
  if (!actor.send)
    throw new Problem(403, 'You do not have permission to send mail.')
  if (!Number.isFinite(input.at) || input.at < now - GRACE)
    throw new Problem(400, 'Choose a time in the future.')
  if (input.at > now + MAX_AHEAD_DAYS * 86_400_000)
    throw new Problem(400, 'Choose a time within a year.')
  const at = Math.max(Math.floor(input.at), now)
  const draft = await getDraft(db, actor.email, input.id)
  if (input.version !== undefined && input.version !== draft.version)
    throw new Problem(
      409,
      'This draft was changed in another window. Reload it to continue.',
    )
  const scope = accessScope ?? (await resolveAccessScope(db, actor, apiKey))
  if (!scope.unrestricted) assertSendAddress(scope, actor, draft.from)
  // Anything that would stop it from going out is said now, not at 8 am.
  await composeDraft(db, draft, apiKey)
  const [waiting] = await db.all<{ n: number }>(
    'SELECT count(*) n FROM scheduled_sends WHERE owner=? AND draft_id<>?',
    actor.email,
    input.id,
  )
  if ((waiting?.n ?? 0) >= MAX_SCHEDULED)
    throw new Problem(
      409,
      `You can have up to ${MAX_SCHEDULED} scheduled messages.`,
    )
  const saved = await db.run(
    `INSERT INTO scheduled_sends(draft_id,owner,send_at,next_at,state,key_id,created_at)
     VALUES (?,?,?,?,'scheduled',?,?)
     ON CONFLICT(draft_id) DO UPDATE SET send_at=excluded.send_at, next_at=excluded.next_at,
       state='scheduled', attempts=0, error=NULL, key_id=excluded.key_id
     WHERE scheduled_sends.state<>'sending'`,
    input.id,
    actor.email,
    at,
    at,
    apiKey?.id ?? null,
    now,
  )
  if (!saved) throw new Problem(409, 'This message is being sent.')
  await recordSync(db, 'draft', input.id, 'upsert', { scheduledAt: at }, now, {
    address: draft.from || null,
    owner: actor.email,
  })
  await wakeAt(env, at)
  return { id: input.id, at, moved: !!draft.scheduled }
}

/** Scheduled messages, next one first. Ones that failed come before the rest. */
export async function listScheduled(db: Store, owner: string) {
  const rows = await db.all<
    Row & { id: string; content: string; updated_at: number; files: number }
  >(
    `SELECT s.*, d.id, d.content, d.updated_at,
      (SELECT count(*) FROM uploads u WHERE u.draft_id=d.id) files
    FROM scheduled_sends s JOIN drafts d ON d.id=s.draft_id AND d.owner=s.owner
    WHERE s.owner=? ORDER BY s.state='failed' DESC, s.send_at, s.draft_id LIMIT ?`,
    owner,
    MAX_SCHEDULED,
  )
  return rows.map((r) => ({
    ...summaryOf(r),
    files: r.files,
    sendAt: r.send_at,
    state: r.state,
    error: r.error,
    /** When it tries again, after a failure that may pass. */
    retryAt: r.state === 'scheduled' && r.attempts > 0 ? r.next_at : null,
  }))
}

/** When the next message is due in this workspace, or null. */
export async function nextDue(db: Store) {
  const [row] = await db.all<{ at: number | null }>(
    "SELECT min(next_at) at FROM scheduled_sends WHERE state<>'failed'",
  )
  return row?.at ?? null
}

/** What the caller does after a message went out, like telling the apps. */
export type AfterSend = (draftId: string) => Promise<unknown>

/** Sends everything that's due. Returns how many rows it dealt with. */
export async function sendDue(
  env: Settings,
  db: Store,
  now: () => number = Date.now,
  after?: AfterSend,
) {
  let handled = 0
  // Each pass takes what's due then; the limit keeps one run from going on forever.
  for (let pass = 0; pass < 10; pass++) {
    const due = await db.all<Row>(
      "SELECT * FROM scheduled_sends WHERE state<>'failed' AND next_at<=? ORDER BY next_at LIMIT 20",
      now(),
    )
    if (!due.length) break
    for (const row of due)
      if (await sendOne(env, db, row, now, after)) handled++
  }
  return handled
}

async function sendOne(
  env: Settings,
  db: Store,
  row: Row,
  now: () => number,
  after?: AfterSend,
) {
  const claimed = await db.run(
    "UPDATE scheduled_sends SET state='sending', next_at=?, attempts=attempts+1 WHERE draft_id=? AND state=? AND next_at=?",
    now() + LEASE,
    row.draft_id,
    row.state,
    row.next_at,
  )
  if (!claimed) return false
  const source = {
    actor: row.owner,
    via: 'schedule' as const,
    keyId: row.key_id,
  }
  let to = ''
  try {
    if (row.state === 'sending' && (await settleCutOff(env, db, row)))
      return true
    if (now() - row.send_at > TOO_LATE)
      throw new Problem(
        400,
        row.error ??
          'powerbox couldn’t send this on time. Choose a new time, or send it now.',
      )
    const { actor, apiKey, member } = await senderOf(env, db, row)
    const draft = await getDraft(db, row.owner, row.draft_id).catch(() => null)
    if (!draft) {
      await db.run('DELETE FROM scheduled_sends WHERE draft_id=?', row.draft_id)
      return true
    }
    const accessScope = await resolveAccessScope(db, member, apiKey)
    to = draft.to
    const from = draft.from.toLowerCase()
    const account = await accountForAddress(db, env, from)
    const release = await consumeApiKeySendQuota(db, apiKey)
    try {
      await sendStoredDraft(
        env,
        db,
        row.owner,
        row.draft_id,
        transportFor(env, account),
        undefined,
        { actor, account, apiKey, scheduled: true, accessScope },
      )
    } catch (error) {
      await release()
      throw error
    }
    await recordAudit(db, source, {
      category: 'mail',
      action: 'mail.send',
      target: to,
      detail: 'Sent on schedule from ' + from,
    })
    if (row.key_id)
      await dispatchWebhookEvent(db, 'mail.sent', {
        address: from,
        from,
        to: draft.to,
        subject: draft.subject,
      }).catch(() => {})
    await after?.(row.draft_id).catch(() =>
      console.error('powerbox could not queue mail.sent'),
    )
  } catch (error) {
    const known = error instanceof Problem
    if (!known) console.error('powerbox could not send a scheduled message')
    // It may have gone out, so it waits in the Outbox instead (see sendDraft).
    const unclear = error instanceof SendFailed && error.sent === 'unknown'
    const passing =
      !unclear &&
      (error instanceof SendFailed
        ? error.retry
        : !known || error.status === 429 || error.status >= 500)
    const wait = RETRIES[Math.min(row.attempts, RETRIES.length - 1)]
    const again = passing && now() + wait - row.send_at <= TOO_LATE
    const reason = known
      ? error.message.replace(/ Your draft is unchanged\.$/, '')
      : 'Something went wrong while sending this.'
    if (!unclear) {
      await db.run(
        "UPDATE scheduled_sends SET state=?, next_at=?, error=? WHERE draft_id=? AND state='sending'",
        again ? 'scheduled' : 'failed',
        again ? now() + wait : now(),
        reason,
        row.draft_id,
      )
      await recordSync(
        db,
        'draft',
        row.draft_id,
        'upsert',
        {
          scheduleState: again ? 'scheduled' : 'failed',
        },
        now(),
        { owner: row.owner },
      )
    }
    if (!again)
      await recordAudit(db, source, {
        category: 'mail',
        action: 'mail.send',
        target: to || null,
        status: 'error',
        detail: 'Scheduled message: ' + reason,
      })
  }
  return true
}

/**
 * A send that was cut off halfway. The Outbox row says how far it got: gone,
 * so nothing was submitted and it's safe to send; sent; or unclear, which a
 * person has to settle, since sending again could deliver it twice.
 */
async function settleCutOff(env: Settings, db: Store, row: Row) {
  const [message] = await db.all<{ folder: string }>(
    'SELECT folder FROM messages WHERE id=?',
    row.draft_id,
  )
  if (!message) return false
  if (message.folder === 'outbox')
    await db.run(
      "UPDATE messages SET delivery='unconfirmed' WHERE id=? AND folder='outbox' AND delivery='submitting'",
      row.draft_id,
    )
  await deleteDraft(env, db, row.owner, row.draft_id)
  return true
}

/** Who the message is from, checked again: people and keys lose access. */
async function senderOf(env: Settings, db: Store, row: Row) {
  const member = await currentMember(row.owner, env)
  if (!member)
    throw new Problem(
      403,
      `${row.owner} no longer has access to this workspace.`,
    )
  if (!row.key_id) return { actor: member, member }
  const apiKey = await activeApiKey(db, row.key_id)
  if (!apiKey)
    throw new Problem(403, 'The API key that scheduled this was revoked.')
  return { actor: keyActor(apiKey, member), apiKey, member }
}
