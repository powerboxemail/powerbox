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
  apps: 'SELECT count(*) AS n FROM apps',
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
