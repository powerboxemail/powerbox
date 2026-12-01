import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { sqliteStore } from '@powerbox/storage/sqlite'
import { enforce } from '../src/server/limits'
import { Problem } from '../src/server/access'

function store() {
  const file = new DatabaseSync(':memory:')
  for (const name of readdirSync('migrations').sort()) file.exec(readFileSync('migrations/' + name, 'utf8'))
  return sqliteStore(file)
}

const refused = (pattern: RegExp) => (e: unknown) => e instanceof Problem && e.status === 403 && pattern.test(e.message)

test('without limits, a workspace can add as much as it likes', async () => {
  const db = store()
  for (const kind of ['domains', 'addresses', 'apps'] as const) {
    await enforce(undefined, db, kind)
    await enforce({}, db, kind)
  }
})

test('a workspace at its limit can’t add more, and the message says how many', async () => {
  const db = store()
  const limits = { domains: 1, addresses: 2, apps: 0, hint: 'Upgrade to add more.' }
  await enforce(limits, db, 'domains')
  await db.run("INSERT INTO domains(name, created_at) VALUES ('example.com', 1)")
  await assert.rejects(enforce(limits, db, 'domains'), refused(/^This workspace can have up to 1 domain\. Upgrade to add more\.$/))

  // Catch-all addresses don't count; ones people add do.
  for (const [address, source] of [
    ['a@example.com', 'manual'],
    ['b@example.com', 'catch-all'],
    ['c@example.com', 'catch-all'],
  ])
    await db.run("INSERT INTO addresses(address, created_by, created_at, source, active) VALUES (?, 'x', 1, ?, 1)", address, source)
  await enforce(limits, db, 'addresses')
  await db.run("INSERT INTO addresses(address, created_by, created_at, source, active) VALUES ('d@example.com', 'x', 1, 'manual', 1)")
  await assert.rejects(enforce(limits, db, 'addresses'), refused(/up to 2 addresses\./))

  await assert.rejects(enforce(limits, db, 'apps'), refused(/up to 0 apps\./))
})
