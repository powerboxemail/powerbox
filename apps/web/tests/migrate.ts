import { readFile, readdir } from 'node:fs/promises'

/** Splits a migration into statements, keeping trigger bodies whole. */
export function statements(sql: string) {
  const out: string[] = []
  let buffer = ''
  // Comments go first: they may contain semicolons. (No migration has "--"
  // inside a string literal.)
  for (const part of sql.replace(/--.*$/gm, '').split(';')) {
    buffer += part
    const code = buffer.trim()
    if (/^CREATE\s+TRIGGER\b/i.test(code) && !/\bEND$/i.test(code)) {
      buffer += ';'
      continue
    }
    if (code) out.push(buffer.trim())
    buffer = ''
  }
  return out
}

/** Applies every migration in order, as `wrangler d1 migrations apply` does. */
export async function migrate(db: D1Database) {
  for (const file of (await readdir('migrations')).sort()) {
    const sql = await readFile('migrations/' + file, 'utf8')
    await db.batch(statements(sql).map((s) => db.prepare(s)))
  }
}
