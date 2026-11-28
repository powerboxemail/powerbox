import { DatabaseSync } from 'node:sqlite'
import type { Store, Value } from './index'

export function sqliteStore(db: DatabaseSync): Store {
  db.exec('PRAGMA foreign_keys = ON')
  return {
    async all<T>(sql: string, ...values: Value[]) {
      return db.prepare(sql).all(...values) as T[]
    },
    async run(sql, ...values) {
      return Number(db.prepare(sql).run(...values).changes)
    },
  }
}
