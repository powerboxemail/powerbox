import edition from '#edition'
import type { Store } from '@powerbox/storage'
import { Problem, type Settings } from './access'
import { countUsage, today } from './apps/config'
import type { Limited, Limits } from './edition'

const NOUNS: Record<Limited, [string, string]> = {
  domains: ['domain', 'domains'],
  addresses: ['address', 'addresses'],
  apps: ['app', 'apps'],
}

const COUNTS: Record<Limited, string> = {
  domains: 'SELECT count(*) AS n FROM domains',
  // Addresses created by catch-all mail don't count: only ones people add.
  addresses: "SELECT count(*) AS n FROM addresses WHERE source='manual'",
  // Only active apps count toward the workspace's active-apps limit; paused ('off') apps do not.
  apps: "SELECT count(*) AS n FROM apps WHERE mode <> 'off'",
}

/**
 * Refuses to add one more domain, address or app when the workspace already
 * has as many as its edition allows. The self-hosted edition sets no limits.
 */
export async function checkLimit(env: Settings, db: Store, kind: Limited) {
  await enforce(await edition.limits?.(env), db, kind)
}

/** Refuses one more of `kind` when the workspace is at its limit. */
export async function enforce(
  limits: Limits | undefined,
  db: Store,
  kind: Limited,
) {
  const max = limits?.[kind]
  if (max === undefined) return
  const [{ n }] = await db.all<{ n: number }>(COUNTS[kind])
  if (n < max) return
  const [one, many] = NOUNS[kind]
  throw new Problem(
    403,
    `This workspace can have up to ${max} ${max === 1 ? one : many}.` +
      (limits?.hint ? ' ' + limits.hint : ''),
  )
}

/**
 * Counts one AI chat call by `app` today. Past the app's own limit or the
 * workspace's daily limit, it takes the count back and refuses the call.
 */
export async function countAiCall(
  env: Settings,
  db: Store,
  app: string,
  appLimit = Infinity,
) {
  await spendAi(await edition.limits?.(env), db, app, appLimit)
}

export async function spendAi(
  limits: Limits | undefined,
  db: Store,
  app: string,
  appLimit = Infinity,
) {
  // Counted before the call, so parallel calls can't all pass.
  await countUsage(db, app, { ai_calls: 1 })
  const [used] = await db.all<{ app: number; all: number }>(
    'SELECT coalesce(sum(CASE WHEN app_id=? THEN ai_calls END),0) AS app, coalesce(sum(ai_calls),0) AS "all" FROM app_usage WHERE day=?',
    app,
    today(),
  )
  const max = limits?.aiCallsPerDay
  const refusal =
    used.app > appLimit
      ? `This app reached its limit of ${appLimit} AI calls today.`
      : max !== undefined && used.all > max
        ? `This workspace reached its limit of ${max} AI ${max === 1 ? 'call' : 'calls'} today.` +
          (limits?.hint ? ' ' + limits.hint : '')
        : null
  if (!refusal) return
  await countUsage(db, app, { ai_calls: -1 })
  throw new Problem(429, refusal)
}

const withHint = (message: string, limits?: Limits) =>
  message + (limits?.hint ? ' ' + limits.hint : '')

/** Refuses enabling catch-all when the workspace's plan disables it. */
export async function checkCatchAll(env: Settings) {
  enforceCatchAll(await edition.limits?.(env))
}

export function enforceCatchAll(limits: Limits | undefined) {
  if (limits?.catchAll === false)
    throw new Problem(
      403,
      withHint('Catch-all addresses are not included on this plan.', limits),
    )
}

/** Total stored bytes across messages and draft uploads in this workspace. */
export async function storageUsed(db: Store): Promise<number> {
  const [row] = await db.all<{ bytes: number }>(
    'SELECT coalesce((SELECT sum(raw_bytes) FROM messages), 0) + coalesce((SELECT sum(size) FROM uploads), 0) AS bytes',
  )
  return row?.bytes ?? 0
}

/** Refuses adding `additionalBytes` when the workspace would exceed its storage cap. */
export async function checkStorage(
  env: Settings,
  db: Store,
  additionalBytes = 0,
) {
  await enforceStorage(await edition.limits?.(env), db, additionalBytes)
}

export async function enforceStorage(
  limits: Limits | undefined,
  db: Store,
  additionalBytes = 0,
) {
  const max = limits?.storageBytes
  if (max === undefined) return
  const used = await storageUsed(db)
  if (used + Math.max(0, additionalBytes) <= max) return
  throw new Problem(
    413,
    withHint('This workspace has reached its storage limit.', limits),
  )
}

/**
 * Checks per-message recipient count and atomically claims one daily outbound
 * send slot. Returns a release callback to undo the count if sending is refused
 * before submission (`NotSent`).
 */
export async function checkSendLimits(
  env: Settings,
  db: Store,
  recipientCount: number,
): Promise<() => Promise<void>> {
  return enforceSendLimits(await edition.limits?.(env), db, recipientCount)
}

export async function enforceSendLimits(
  limits: Limits | undefined,
  db: Store,
  recipientCount: number,
): Promise<() => Promise<void>> {
  const maxRecipients = limits?.maxRecipientsPerMessage
  if (maxRecipients !== undefined && recipientCount > maxRecipients)
    throw new Problem(
      403,
      withHint(
        `This workspace can send to at most ${maxRecipients} ${maxRecipients === 1 ? 'recipient' : 'recipients'} per message.`,
        limits,
      ),
    )
  const maxPerDay = limits?.sendsPerDay
  if (maxPerDay === undefined) return async () => {}
  const day = today()
  await db.run(
    `INSERT INTO send_usage(day, count) VALUES (?, 1)
     ON CONFLICT(day) DO UPDATE SET count = count + 1`,
    day,
  )
  const [row] = await db.all<{ count: number }>(
    'SELECT count FROM send_usage WHERE day=?',
    day,
  )
  if ((row?.count ?? 0) > maxPerDay) {
    await db.run(
      'UPDATE send_usage SET count = max(0, count - 1) WHERE day=?',
      day,
    )
    throw new Problem(
      429,
      withHint(
        `This workspace reached its limit of ${maxPerDay} sent ${maxPerDay === 1 ? 'message' : 'messages'} today.`,
        limits,
      ),
    )
  }
  return async () => {
    await db.run(
      'UPDATE send_usage SET count = max(0, count - 1) WHERE day=?',
      day,
    )
  }
}
