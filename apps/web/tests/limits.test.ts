import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { sqliteStore } from '@powerbox/storage/sqlite'
import { enforce, spendAi } from '../src/server/limits'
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

  // Active-apps cap (Cloud Free: 5 active apps; paused 'off' apps do not consume a slot).
  const freeApps = { apps: 5, hint: 'Upgrade to Cloud Solo for unlimited apps.' }
  for (let i = 1; i <= 5; i++) {
    await enforce(freeApps, db, 'apps')
    await db.run(
      `INSERT INTO apps(id,name,description,manifest,code_hash,mode,granted,addresses,network,forward_to,settings,created_at,updated_at)
       VALUES (?,'App','desc','{}','h','autopilot','[]','["*"]','[]','[]','{}',1,1)`,
      `app-${i}`,
    )
  }
  await assert.rejects(enforce(freeApps, db, 'apps'), refused(/up to 5 apps\. Upgrade to Cloud Solo/))
  // Pausing one app frees a slot cleanly.
  await db.run("UPDATE apps SET mode='off' WHERE id='app-1'")
  await enforce(freeApps, db, 'apps')
})

test('AI calls count against the app’s limit and the workspace’s daily limit, and refused ones don’t count', async () => {
  const db = store()
  const used = async () => (await db.all<{ app_id: string; ai_calls: number }>('SELECT app_id, ai_calls FROM app_usage ORDER BY app_id')).map((r) => [r.app_id, r.ai_calls])
  const tooMany = (pattern: RegExp) => (e: unknown) => e instanceof Problem && e.status === 429 && pattern.test(e.message)

  // No workspace limit: only the app's own.
  for (let i = 0; i < 3; i++) await spendAi(undefined, db, 'a', 3)
  await assert.rejects(spendAi(undefined, db, 'a', 3), tooMany(/^This app reached its limit of 3 AI calls today\.$/))
  assert.deepEqual(await used(), [['a', 3]])

  // The workspace limit counts every app and the builder together.
  const limits = { aiCallsPerDay: 5, hint: 'Upgrade for more.' }
  await spendAi(limits, db, 'builder')
  await spendAi(limits, db, 'b', 10)
  await assert.rejects(spendAi(limits, db, 'b', 10), tooMany(/^This workspace reached its limit of 5 AI calls today\. Upgrade for more\.$/))
  await assert.rejects(spendAi(limits, db, 'builder'), tooMany(/workspace reached its limit/))
  assert.deepEqual(await used(), [['a', 3], ['b', 1], ['builder', 1]])

  // Tomorrow starts again.
  await db.run("UPDATE app_usage SET day='2000-01-01'")
  await spendAi(limits, db, 'b', 10)
  assert.deepEqual((await used()).filter(([app]) => app === 'b'), [['b', 1], ['b', 1]])
})
