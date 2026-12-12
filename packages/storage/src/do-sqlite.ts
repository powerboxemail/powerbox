import type { Store, Value } from './index'

/** Minimal subset of Cloudflare Durable Object `SqlStorage` used by powerbox. */
export interface DurableSqlStorage {
  exec<T extends Record<string, unknown> = Record<string, unknown>>(
    query: string,
    ...bindings: unknown[]
  ): {
    toArray(): T[]
    rowsWritten: number
  }
}

/**
 * Adapts a Cloudflare Durable Object SQLite database (`ctx.storage.sql`) to
 * the `Store` interface so each Cloud workspace gets a physically isolated
 * SQLite + FTS5 database with zero changes to core SQL.
 */
export function doSqliteStore(sql: DurableSqlStorage): Store {
  return {
    async all<T>(query: string, ...values: Value[]) {
      return sql.exec(query, ...values).toArray() as T[]
    },
    async run(query: string, ...values: Value[]) {
      return sql.exec(query, ...values).rowsWritten
    },
  }
}

/**
 * Wraps any `Store` (such as a Durable Object SQLite RPC proxy or Node SQLite
 * store in tests) as a D1Database-compatible binding for `Settings.DB`.
 */
export function storeAsD1(store: Store): D1Database {
  const prepare = (sql: string) => {
    let bindings: Value[] = []
    const stmt = {
      bind(...values: unknown[]) {
        bindings = values as Value[]
        return stmt
      },
      async all<T>() {
        const results = await store.all<T>(sql, ...bindings)
        return {
          results,
          success: true,
          meta: {
            changed_db: false,
            changes: 0,
            duration: 0,
            last_row_id: 0,
            rows_read: results.length,
            rows_written: 0,
            size_after: 0,
          },
        }
      },
      async first<T>(col?: string) {
        const rows = await store.all<Record<string, unknown>>(sql, ...bindings)
        const row = rows[0]
        if (!row) return null
        return (col ? row[col] : row) as T
      },
      async run() {
        const changes = await store.run(sql, ...bindings)
        return {
          results: [],
          success: true,
          meta: {
            changed_db: changes > 0,
            changes,
            duration: 0,
            last_row_id: 0,
            rows_read: 0,
            rows_written: changes,
            size_after: 0,
          },
        }
      },
      async raw<T>() {
        const rows = await store.all<Record<string, unknown>>(sql, ...bindings)
        return rows.map((r) => Object.values(r)) as T[]
      },
    }
    return stmt
  }

  return {
    prepare,
    async batch(statements: { all?: () => Promise<unknown>; run?: () => Promise<unknown> }[]) {
      const out = []
      for (const s of statements) {
        out.push(s.all ? await s.all() : await s.run?.())
      }
      return out
    },
    async exec(sql: string) {
      await store.run(sql)
      return { count: 1, duration: 0 }
    },
  } as unknown as D1Database
}
