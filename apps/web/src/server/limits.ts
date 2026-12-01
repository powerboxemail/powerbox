import edition from '#edition'
import type { Store } from '@powerbox/storage'
import { Problem, type Settings } from './access'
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
