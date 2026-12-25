import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import type { Store, Value } from '@powerbox/storage'
import { act } from '../src/server/actions'
import { PAGE_SIZE, searchMessages } from '../src/server/search'
import { latestSeq, syncDelta } from '../src/server/sync'

/** A workspace database that counts the queries it's asked. */
function open() {
  const file = new DatabaseSync(':memory:')
  for (const name of readdirSync('migrations').sort())
    file.exec(readFileSync('migrations/' + name, 'utf8'))
  const counter = { queries: 0 }
  const db: Store = {
    async all<T>(sql: string, ...values: Value[]) {
      counter.queries++
      return file.prepare(sql).all(...values) as T[]
    },
    async run(sql, ...values) {
      counter.queries++
      return Number(file.prepare(sql).run(...values).changes)
    },
  }
  return { file, db, counter }
}

const ME = 'me@acme.example'
const TEAM = 'team@other.example'
const NOW = 1_790_000_000_000

/** The same numbers every run. */
function random(seed: number) {
  return (n: number) => {
    seed = (seed * 1_103_515_245 + 12_345) & 0x7fffffff
    return (seed >> 8) % n
  }
}

type Message = {
  id: string
  address: string
  folder: string
  created_at: number
  unread: number
  starred: number
  thread_id: string
  woke_at: number | null
}

function fill(file: DatabaseSync, count: number, threads: number) {
  const pick = random(count)
  file.exec(
    `INSERT INTO addresses(address,created_by,created_at) VALUES ('${ME}','x',1),('${TEAM}','x',1)`,
  )
  const insert = file.prepare(
    `INSERT INTO messages(id,address,folder,sender,recipient,subject,body,created_at,unread,starred,raw_key,thread_id,woke_at)
     VALUES (?,?,?,'ana@friends.example',?,'Hello','Text',?,?,?,'raw',?,?)`,
  )
  const all: Message[] = []
  file.exec('BEGIN')
  for (let i = 0; i < count; i++) {
    const m: Message = {
      id: 'm' + pick(1_000_000) + '-' + i,
      address: pick(4) ? ME : TEAM,
      folder: ['inbox', 'inbox', 'inbox', 'archive', 'sent', 'trash'][pick(6)],
      // Coarse times, so many messages share one.
      created_at: NOW - pick(count) * 60_000,
      unread: pick(5) ? 0 : 1,
      starred: pick(12) ? 0 : 1,
      thread_id: 't' + pick(threads),
      woke_at: pick(40) ? null : NOW - pick(count) * 60_000,
    }
    insert.run(
      m.id,
      m.address,
      m.folder,
      m.address,
      m.created_at,
      m.unread,
      m.starred,
      m.thread_id,
      m.woke_at,
    )
    all.push(m)
  }
  file.exec('COMMIT')
  return all
}

/** The list as its rules say, worked out from every message. */
function expected(all: Message[], keep: (m: Message) => boolean) {
  const threads = new Map<string, { newest: Message; listed: number }>()
  for (const m of all.filter(keep)) {
    const t = threads.get(m.thread_id)
    const listed = m.woke_at ?? m.created_at
    if (!t) threads.set(m.thread_id, { newest: m, listed })
    else {
      t.listed = Math.max(t.listed, listed)
      if (
        m.created_at > t.newest.created_at ||
        (m.created_at === t.newest.created_at && m.id > t.newest.id)
      )
        t.newest = m
    }
  }
  return [...threads.values()]
    .sort((a, b) => b.listed - a.listed || (b.newest.id > a.newest.id ? 1 : -1))
    .map((t) => t.newest.id)
}

test('a folder lists each conversation once, newest first, on every page', async () => {
  for (const [count, threads] of [
    [3000, 1200],
    // Few, very long conversations: the newest messages don't fill a page.
    [3000, 60],
    [40, 30],
  ]) {
    const { file, db } = open()
    try {
      const all = fill(file, count, threads)
      const cases: [
        Parameters<typeof searchMessages>[1]['folder'],
        string,
        string,
        (m: Message) => boolean,
      ][] = [
        ['inbox', '', '', (m) => m.folder === 'inbox'],
        ['trash', '', '', (m) => m.folder === 'trash'],
        ['all', '', '', (m) => m.folder !== 'trash'],
        ['starred', '', '', (m) => !!m.starred && m.folder !== 'trash'],
        ['inbox', '', TEAM, (m) => m.folder === 'inbox' && m.address === TEAM],
        [
          'inbox',
          '',
          '@other.example',
          (m) => m.folder === 'inbox' && m.address === TEAM,
        ],
        ['inbox', '', ME + ',@other.example', (m) => m.folder === 'inbox'],
        [
          'all',
          '',
          TEAM + ',@nobody.example',
          (m) => m.folder !== 'trash' && m.address === TEAM,
        ],
        [
          'inbox',
          'is:unread in:inbox',
          ME,
          (m) => m.folder === 'inbox' && !!m.unread && m.address === ME,
        ],
        ['outbox', '', '', () => false],
      ]
      for (const [folder, query, scope, keep] of cases) {
        const want = expected(all, keep)
        for (const page of [0, 1, 7, 30]) {
          const got = await searchMessages(db, { folder, query, scope, page })
          const start = page * PAGE_SIZE
          assert.deepEqual(
            got.items.map((m) => m.id),
            want.slice(start, start + PAGE_SIZE),
            `${folder} "${query}" ${scope} page ${page} of ${count}/${threads}`,
          )
          assert.equal(got.more, want.length > start + PAGE_SIZE)
        }
      }
    } finally {
      file.close()
    }
  }
})

test('opening a folder reads its newest mail from the index, not the whole folder', async () => {
  const { file, db } = open()
  try {
    fill(file, 3000, 1200)
    let list = ''
    const watched: Store = {
      ...db,
      all: (sql, ...values) => {
        list ||= sql
        return db.all(sql, ...values)
      },
    }
    const page = { folder: 'inbox' as const, query: '', page: 0 }
    for (const scope of ['', ME, '@other.example', ME + ',@other.example']) {
      list = ''
      await searchMessages(watched, { ...page, scope })
      const values = [
        'inbox',
        ...(scope.includes(',')
          ? [JSON.stringify([ME]), JSON.stringify(['@other.example'])]
          : scope.startsWith('@')
            ? [scope, scope]
            : scope
              ? [scope]
              : []),
      ]
      const plan = file
        .prepare('EXPLAIN QUERY PLAN ' + list)
        .all(...values, 204, 51, 0, 51)
        .map((r) => (r as { detail: string }).detail)
      assert.ok(
        plan.some((d) =>
          /SEARCH m USING COVERING INDEX messages_listed \(folder=\?\)/.test(d),
        ),
        `scope "${scope}":\n${plan.join('\n')}`,
      )
    }
  } finally {
    file.close()
  }
})

test('acting on many conversations takes a few writes, not one for each', async () => {
  const { file, db, counter } = open()
  try {
    const all = fill(file, 400, 200)
    const threads = [
      ...new Set(
        all.filter((m) => m.folder === 'inbox').map((m) => m.thread_id),
      ),
    ].slice(0, 80)
    const inbox = all
      .filter((m) => m.folder === 'inbox' && threads.includes(m.thread_id))
      .map((m) => m.id)
    const env = {} as Parameters<typeof act>[0]
    const run = async (input: Parameters<typeof act>[2]) => {
      const cursor = await latestSeq(db)
      counter.queries = 0
      const result = await act(env, db, input, NOW, ME)
      const queries = counter.queries
      const { changes } = await syncDelta(db, cursor, 1000)
      return { result, queries, changes }
    }

    const archived = await run({ action: 'archive', threads })
    assert.equal(archived.result.changed, inbox.length)
    assert.ok(archived.queries <= 5, `archive took ${archived.queries}`)
    // Native apps still hear about each message, once.
    assert.deepEqual(
      archived.changes.map((c) => c.id).sort(),
      [...inbox].sort(),
    )
    assert.ok(
      archived.changes.every(
        (c) =>
          c.entity === 'message' &&
          c.op === 'upsert' &&
          c.payload?.folder === 'archive',
      ),
    )

    const muted = await run({ action: 'mute', threads })
    assert.equal(muted.result.changed, threads.length)
    assert.ok(muted.queries <= 5, `mute took ${muted.queries}`)
    assert.deepEqual(muted.changes.map((c) => c.id).sort(), [...threads].sort())

    const assigned = await run({ action: 'assign', threads, assignee: ME })
    assert.equal(assigned.result.changed, threads.length)
    assert.ok(assigned.queries <= 5, `assign took ${assigned.queries}`)
    // Assigning them again changes nothing.
    const again = await run({ action: 'assign', threads, assignee: ME })
    assert.equal(again.result.changed, 0)
    assert.deepEqual(again.changes, [])
  } finally {
    file.close()
  }
})
