import edition from '#edition'
import type { Store } from '@powerbox/storage'

const CORE = {
  provider: '',
  /** Writes replies, classifies and summarizes. */
  'model.text': '@cf/openai/gpt-oss-120b',
  /**
   * Writes app code in the builder. It needs the Workers Paid plan, as apps
   * do. Its limit of 20 requests a minute is plenty for building, but not for
   * reading mail, so `model.text` is another one.
   */
  'model.code': '@cf/deepseek-ai/deepseek-v4.1-flash-1214',
  /** Turns knowledge and questions into vectors. */
  'model.embedding': '@cf/baai/bge-m3',
  timezone: 'UTC',
  /** Days quarantined mail is kept before it's deleted. */
  'quarantine.days': '30',
  /** "1" stops every app at once. */
  paused: '0',
}
export type ConfigKey = keyof typeof CORE

/**
 * Core's defaults, with the edition's models in place of its own. Read when
 * called, since an edition may load this module before it's defined.
 */
export const defaults = (): Record<ConfigKey, string> => ({
  ...CORE,
  'model.text': edition.apps?.models?.text ?? CORE['model.text'],
  'model.code': edition.apps?.models?.code ?? CORE['model.code'],
})

export async function config(db: Store) {
  const rows = await db.all<{ key: string; value: string }>('SELECT key,value FROM app_config')
  const out = defaults()
  for (const r of rows) if (Object.hasOwn(out, r.key)) out[r.key as ConfigKey] = r.value
  return out
}

/** Saves settings. One set to its default follows the default from then on. */
export async function setConfig(db: Store, values: Partial<Record<ConfigKey, string>>) {
  const fallback = defaults()
  for (const [key, value] of Object.entries(values)) {
    if (!(key in fallback) || value === undefined) continue
    if (value === fallback[key as ConfigKey]) await db.run('DELETE FROM app_config WHERE key=?', key)
    else
      await db.run(
        'INSERT INTO app_config(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
        key,
        value,
      )
  }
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
