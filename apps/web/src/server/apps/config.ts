import type { Store } from '@powerbox/storage'

export const DEFAULTS = {
  /** Writes replies, classifies and summarizes. */
  'model.text': '@cf/zai-org/glm-5.3-flash',
  /** Writes app code in the builder. */
  'model.code': '@cf/moonshotai/kimi-k2.7-code',
  /** Turns knowledge and questions into vectors. */
  'model.embedding': '@cf/baai/bge-m3',
  timezone: 'UTC',
  /** Days quarantined mail is kept before it's deleted. */
  'quarantine.days': '30',
  /** "1" stops every app at once. */
  paused: '0',
}
export type ConfigKey = keyof typeof DEFAULTS

export async function config(db: Store) {
  const rows = await db.all<{ key: string; value: string }>('SELECT key,value FROM app_config')
  const out = { ...DEFAULTS }
  for (const r of rows) if (r.key in out) out[r.key as ConfigKey] = r.value
  return out
}

export async function setConfig(db: Store, values: Partial<Record<ConfigKey, string>>) {
  for (const [key, value] of Object.entries(values))
    if (key in DEFAULTS && value !== undefined)
      await db.run(
        'INSERT INTO app_config(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
        key,
        value,
      )
}

export const today = (now = Date.now()) => new Date(now).toISOString().slice(0, 10)

export async function countUsage(
  db: Store,
  app: string,
  fields: { events?: number; ai_calls?: number; tokens?: number },
) {
  await db.run(
    `INSERT INTO app_usage(app_id,day,events,ai_calls,tokens) VALUES (?,?,?,?,?)
    ON CONFLICT(app_id,day) DO UPDATE SET events=events+excluded.events, ai_calls=ai_calls+excluded.ai_calls, tokens=tokens+excluded.tokens`,
    app,
    today(),
    fields.events ?? 0,
    fields.ai_calls ?? 0,
    fields.tokens ?? 0,
  )
}
