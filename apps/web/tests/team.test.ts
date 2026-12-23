import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { sqliteStore } from '@powerbox/storage/sqlite'
import { act, assigneeOf } from '../src/server/actions'
import { searchMessages } from '../src/server/search'
import { syncDelta } from '../src/server/sync'
import { migrate } from './migrate'

function store() {
  const file = new DatabaseSync(':memory:')
  for (const name of readdirSync('migrations').sort())
    file.exec(readFileSync('migrations/' + name, 'utf8'))
  return sqliteStore(file)
}

test('thread assignment supports assign, reassign, unassign, undo, sync_log and assigned: search operators', async () => {
  const db = store()
  const env = {} as Env
  await db.run("INSERT INTO domains(name, created_at) VALUES ('acme.com', 1)")
  await db.run(
    "INSERT INTO addresses(address, created_by, created_at, source, active) VALUES ('support@acme.com', 'x', 1, 'manual', 1)",
  )
  await db.run(
    `INSERT INTO messages(id, address, folder, sender, recipient, subject, body, created_at, thread_id)
     VALUES ('m1', 'support@acme.com', 'inbox', 'cust1@ex.net', 'support@acme.com', 'Billing issue', 'help', 100, 't1'),
            ('m2', 'support@acme.com', 'inbox', 'cust2@ex.net', 'support@acme.com', 'Bug report', 'broken', 200, 't2')`,
  )

  // Assign t1 to maya@acme.com.
  const r1 = await act(
    env,
    db,
    { action: 'assign', threads: ['t1'], assignee: 'maya@acme.com' },
    1000,
    'alex@acme.com',
  )
  assert.equal(r1.changed, 1)
  assert.equal(await assigneeOf(db, 't1'), 'maya@acme.com')
  assert.equal(await assigneeOf(db, 't2'), null)

  // Search operators: assigned:me, assigned:unassigned, assigned:<email>.
  const mine = await searchMessages(db, {
    folder: 'inbox',
    query: 'assigned:me',
    page: 0,
    scope: '',
    actorEmail: 'maya@acme.com',
  })
  assert.deepEqual(
    mine.items.map((i) => [i.thread_id, i.assignee]),
    [['t1', 'maya@acme.com']],
  )

  const unassigned = await searchMessages(db, {
    folder: 'inbox',
    query: 'assigned:unassigned',
    page: 0,
    scope: '',
    actorEmail: 'maya@acme.com',
  })
  assert.deepEqual(
    unassigned.items.map((i) => [i.thread_id, i.assignee]),
    [['t2', null]],
  )

  // Reassign t1 -> sam@acme.com and undo back to maya@acme.com.
  const r2 = await act(
    env,
    db,
    { action: 'assign', threads: ['t1'], assignee: 'sam@acme.com' },
    2000,
    'alex@acme.com',
  )
  assert.equal(await assigneeOf(db, 't1'), 'sam@acme.com')
  for (const step of r2.undo) await act(env, db, step, 3000, 'alex@acme.com')
  assert.equal(await assigneeOf(db, 't1'), 'maya@acme.com')

  // Unassign t1 and verify sync_log recorded assignment upsert + delete events.
  const r3 = await act(env, db, { action: 'unassign', threads: ['t1'] }, 4000, 'alex@acme.com')
  assert.equal(r3.changed, 1)
  assert.equal(await assigneeOf(db, 't1'), null)
  const delta = await syncDelta(db, 0)
  assert.ok(delta.changes.some((c) => c.entity === 'assignment' && c.op === 'upsert'))
  assert.ok(delta.changes.some((c) => c.entity === 'assignment' && c.op === 'delete'))
})

test('LiveHub broadcasts active-reply collision presence across open sockets and clears on disconnect', async () => {
  const root = resolve('dist/server')
  const names = [
    'index.js',
    ...(await readdir(root + '/assets'))
      .filter((f) => f.endsWith('.js'))
      .map((f) => 'assets/' + f),
  ]
  const origin = 'https://powerbox.example'
  const owner = 'owner@example.com'
  const setup = crypto.randomUUID()
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modulesRoot: root,
      modules: await Promise.all(
        names.map(async (name) => ({
          type: 'ESModule' as const,
          path: resolve(root, name),
          contents: await readFile(resolve(root, name), 'utf8'),
        })),
      ),
      compatibilityDate: '2026-11-27',
      compatibilityFlags: ['nodejs_compat'],
      d1Databases: ['DB'],
      r2Buckets: ['MAIL'],
      durableObjects: { LIVE: { className: 'LiveHub', useSQLite: true } },
      bindings: {
        BETTER_AUTH_URL: origin,
        BETTER_AUTH_SECRET: crypto.randomUUID(),
        OWNER_EMAIL: owner,
        SETUP_KEY: setup,
        MAIL_DOMAINS: 'example.com=local',
      },
    }),
  )

  try {
    const db = await mf.getD1Database('DB')
    await migrate(db)
    const password = crypto.randomUUID()
    await mf.dispatchFetch(origin + '/api/auth/sign-up/email', {
      method: 'POST',
      headers: {
        origin,
        'Content-Type': 'application/json',
        'x-powerbox-setup': setup,
      },
      body: JSON.stringify({ email: owner, name: 'Owner', password }),
    })
    const login = await mf.dispatchFetch(origin + '/api/auth/sign-in/email', {
      method: 'POST',
      headers: { origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: owner, password }),
    })
    const cookie = login.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ')

    const openSocket = async () => {
      const res = await mf.dispatchFetch(origin + '/api/live', {
        headers: { Upgrade: 'websocket', origin, cookie },
      })
      assert.equal(res.status, 101)
      return res.webSocket!
    }

    const wsA = await openSocket()
    const wsB = await openSocket()
    const heardB: { kind: string; threadId?: string; actors?: { email: string; state: string }[] }[] = []
    let wake: (() => void) | null = null
    wsB.addEventListener('message', (e) => {
      if (e.data === 'pong') return
      heardB.push(JSON.parse(String(e.data)))
      wake?.()
    })
    wsA.accept()
    wsB.accept()

    const waitB = (n: number) =>
      new Promise<void>((done, fail) => {
        const t = setTimeout(() => fail(new Error('Heard: ' + JSON.stringify(heardB))), 5000)
        wake = () => heardB.length >= n && (clearTimeout(t), done())
        wake()
      })

    wsA.send(JSON.stringify({ type: 'presence', threadId: 'thread-42', state: 'replying' }))
    await waitB(1)
    assert.deepEqual(heardB[0], {
      kind: 'presence',
      threadId: 'thread-42',
      actors: [{ email: owner, state: 'replying' }],
    })

    // Closing wsA clears presence and notifies wsB.
    wsA.close(1000)
    await waitB(2)
    assert.deepEqual(heardB[1], {
      kind: 'presence',
      threadId: 'thread-42',
      actors: [],
    })
    wsB.close(1000)
  } finally {
    await mf.dispose()
  }
})
