import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { sqliteStore } from '@powerbox/storage/sqlite'
import { sendDraft } from '../src/server/mail'

test('SQLite submission claims survive retries, concurrency and ambiguous provider failures', async () => {
  const file = new DatabaseSync(':memory:')
  try {
    for (const name of readdirSync('migrations').sort())
      file.exec(readFileSync('migrations/' + name, 'utf8'))
    const db = sqliteStore(file)
    const from = 'me@example.com'
    await db.run(
      'INSERT INTO addresses(address,created_by,created_at) VALUES (?,?,?)',
      from,
      'owner',
      1,
    )
    let deliveries = 0
    const transport = {
      async send() {
        deliveries++
        return { messageId: '<test@example.com>' }
      },
    }
    const draft = {
      id: crypto.randomUUID(),
      from,
      to: 'recipient@example.net',
      subject: 'Receipt',
      body: 'Thank you',
    }
    await Promise.allSettled([
      sendDraft(db, transport, draft),
      sendDraft(db, transport, draft),
    ])
    await sendDraft(db, transport, draft)
    assert.equal(deliveries, 1)
    assert.deepEqual(
      (await db.all<{ folder: string }>('SELECT folder FROM messages')).map(
        (r) => r.folder,
      ),
      ['sent'],
    )
    await assert.rejects(
      sendDraft(db, transport, {
        ...draft,
        id: crypto.randomUUID(),
        from: 'bad@example.net',
      }),
      /sender/,
    )
    const uncertain = { ...draft, id: crypto.randomUUID() }
    await assert.rejects(
      sendDraft(
        db,
        {
          async send() {
            throw new Error('timeout')
          },
        },
        uncertain,
      ),
      /confirmed/,
    )
    await assert.rejects(sendDraft(db, transport, uncertain), /outbox record/)
    assert.equal(deliveries, 1)
  } finally {
    file.close()
  }
})
