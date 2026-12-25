import assert from 'node:assert/strict'
import { test } from 'node:test'
import { storeAsD1 } from '@powerbox/storage'
import selfHosted from '../src/self-hosted'
import { api } from '../src/server/api'
import type { ThreadPage } from '../src/ui/data'
import { seedMailbox, setup } from './apps-harness'

const OWNER = 'owner@example.com'
const ME = 'hello@example.com'

test('a long conversation comes with its first message and how many it has', async () => {
  const { db, env } = setup()
  const ctx = { waitUntil() {} } as unknown as ExecutionContext
  await seedMailbox(db, ME)
  const add = (thread: string, n: number, folder = 'inbox') =>
    db.run(
      `INSERT INTO messages(id,address,folder,sender,recipient,subject,body,created_at,thread_id)
       VALUES (?,?,?,'ana@acme.example',?,'Van','Hello',?,?)`,
      `${thread}-${n}`,
      ME,
      folder,
      ME,
      n,
      thread,
    )
  for (let n = 1; n <= 12; n++) await add('long', n)
  await add('long', 0, 'trash')
  for (let n = 1; n <= 5; n++) await add('short', n)

  const { identity } = selfHosted
  selfHosted.identity = async () => ({ email: OWNER, admin: true, send: true })
  try {
    const page = async (id: string, n: number) => {
      const r = await api(
        new Request(`https://mail.example.com/api/thread?id=${id}&page=${n}`),
        { ...env, DB: storeAsD1(db) } as typeof env,
        ctx,
      )
      assert.equal(r.status, 200)
      const { items, start, total, more } = (await r.json()) as ThreadPage
      return { ids: items.map((m) => m.id), start: start?.id, total, more }
    }
    assert.deepEqual(await page('long', 0), {
      ids: ['long-12', 'long-11', 'long-10', 'long-9', 'long-8'],
      // Not the older one in Trash, which isn't shown or counted either.
      start: 'long-1',
      total: 12,
      more: true,
    })
    assert.deepEqual(await page('long', 1), {
      ids: ['long-7', 'long-6', 'long-5', 'long-4', 'long-3'],
      start: undefined,
      total: 12,
      more: true,
    })
    assert.deepEqual(await page('long', 2), {
      ids: ['long-2', 'long-1'],
      start: undefined,
      total: 12,
      more: false,
    })
    assert.deepEqual(await page('short', 0), {
      ids: ['short-5', 'short-4', 'short-3', 'short-2', 'short-1'],
      start: undefined,
      total: 5,
      more: false,
    })
  } finally {
    selfHosted.identity = identity
  }
})
