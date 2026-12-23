export { doSqliteStore, storeAsD1, type DurableSqlStorage } from './do-sqlite'
export { prefixedR2, scopeR2Key } from './prefixed-r2'

export type Value = string | number | null
export interface Store {
  all<T>(sql: string, ...values: Value[]): Promise<T[]>
  run(sql: string, ...values: Value[]): Promise<number>
}

export function d1Store(db: D1Database): Store {
  return {
    async all<T>(sql: string, ...values: Value[]) {
      return (
        await db
          .prepare(sql)
          .bind(...values)
          .all<T>()
      ).results
    },
    async run(sql, ...values) {
      return (
        await db
          .prepare(sql)
          .bind(...values)
          .run()
      ).meta.changes
    },
  }
}
