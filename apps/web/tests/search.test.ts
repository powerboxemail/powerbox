import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { sqliteStore } from '@powerbox/storage/sqlite'
import { parseQuery, searchMessages } from '../src/server/search'

const DAY = 86_400_000

test('query parser turns operators into filters and quotes every user term', () => {
  const q = parseQuery(
    'from:ana subject:"march invoice" -spam has:attachment is:unread after:2026-01-31 in:all',
  )
  assert.equal(
    q.match,
    '{sender sender_name} : "ana"* AND subject : "march invoice"',
  )
  assert.equal(q.exclude, '"spam"')
  assert.deepEqual(q.where, [
    "m.attachments<>'[]'",
    'm.unread=1',
    'm.created_at>=?',
  ])
  assert.deepEqual(q.args, [Date.UTC(2026, 0, 31)])
  assert.equal(q.folder, 'all')

  // FTS syntax in user input is data, never syntax.
  const hostile = parseQuery('a" OR b NEAR( * ^c} {x')
  assert.equal(
    hostile.match,
    '"a"""* AND "OR"* AND "b"* AND "NEAR("* AND "^c}"* AND "{x"*',
  )
  assert.equal(parseQuery('*** -- ()').match, '')
  // Unknown operators are just words; local midnight follows the browser.
  assert.equal(parseQuery('foo:bar').match, '"foo:bar"*')
  assert.deepEqual(parseQuery('before:2026-02-01', -60).args, [
    Date.UTC(2026, 1, 1) - 3_600_000,
  ])
  assert.deepEqual(parseQuery('newer_than:2w', 0, 100 * DAY).args, [86 * DAY])
})

test('full-text search finds mail by prefix, phrase, field and filters, and stays in step with writes', async () => {
  const file = new DatabaseSync(':memory:')
  try {
    for (const name of readdirSync('migrations').sort())
      file.exec(readFileSync('migrations/' + name, 'utf8'))
    const db = sqliteStore(file)
    await db.run(
      'INSERT INTO addresses(address,created_by,created_at) VALUES (?,?,?)',
      'me@example.com',
      'owner',
      1,
    )
    await db.run(
      'INSERT INTO addresses(address,created_by,created_at) VALUES (?,?,?)',
      'ops@other.example',
      'owner',
      1,
    )
    const now = Date.now()
    const add = (
      id: string,
      fields: Partial<{
        folder: string
        sender: string
        sender_name: string
        subject: string
        body: string
        unread: number
        starred: number
        attachments: string
        address: string
        created_at: number
      }>,
    ) =>
      db.run(
        `INSERT INTO messages(id,address,folder,sender,sender_name,recipient,subject,body,created_at,unread,starred,thread_id,attachments)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        id,
        fields.address ?? 'me@example.com',
        fields.folder ?? 'inbox',
        fields.sender ?? 'someone@example.net',
        fields.sender_name ?? null,
        fields.address ?? 'me@example.com',
        fields.subject ?? 'Hello',
        fields.body ?? '',
        fields.created_at ?? now,
        fields.unread ?? 0,
        fields.starred ?? 0,
        id,
        fields.attachments ?? '[]',
      )
    await add('invoice', {
      sender: 'billing@acme.example',
      sender_name: 'Acme Billing',
      subject: 'Your March invoice',
      body: 'The invoice for March is attached. Total: 42 EUR.',
      attachments: '["invoice.pdf"]',
      unread: 1,
      created_at: now - 2 * DAY,
    })
    await add('café', {
      sender: 'ana@friends.example',
      sender_name: 'Ana Souza',
      subject: 'Café on Friday?',
      body: 'Want to grab a coffee at the new café downtown?',
      starred: 1,
      created_at: now - DAY,
    })
    await add('newsletter', {
      sender: 'news@shop.example',
      subject: 'Spring sale',
      body: 'Invoice-free shopping: 30% off everything, spam not included.',
      folder: 'archive',
      created_at: now - 40 * DAY,
    })
    await add('ops', {
      address: 'ops@other.example',
      sender: 'alerts@monitor.example',
      subject: 'Disk almost full',
      body: 'Server db-1 disk at 91%.',
    })
    const ids = async (query: string, folder = 'inbox' as const, scope = '') =>
      (await searchMessages(db, { folder, query, page: 0, scope })).items.map(
        (m) => m.id,
      )

    assert.deepEqual(
      await ids('inv'),
      ['invoice', 'newsletter'],
      'prefix while typing; the inbox also finds archived mail',
    )
    assert.deepEqual(await ids('inv in:inbox'), ['invoice'], 'in:inbox only')
    assert.deepEqual(
      await ids('inv', 'sent' as never),
      [],
      'other folders stay put',
    )
    assert.deepEqual(await ids('INVOICE march'), ['invoice'])
    assert.deepEqual(await ids('cafe'), ['café'], 'accents are folded')
    assert.deepEqual(await ids('"new café"'), ['café'], 'exact phrase')
    assert.deepEqual(await ids('"café new"'), [])
    assert.deepEqual(await ids('from:ana'), ['café'])
    assert.deepEqual(await ids('from:souza'), ['café'], 'display name')
    assert.deepEqual(await ids('from:acme.example'), ['invoice'])
    assert.deepEqual(await ids('subject:coffee'), [], 'field-limited')
    assert.deepEqual(await ids('has:attachment'), ['invoice'])
    assert.deepEqual(await ids('is:unread'), ['invoice'])
    assert.deepEqual(await ids('is:starred'), ['café'])
    assert.deepEqual(
      await ids('invoice', 'archive' as never),
      ['newsletter'],
      'current folder only',
    )
    assert.deepEqual(await ids('invoice in:all'), ['invoice', 'newsletter'])
    assert.deepEqual(await ids('invoice -spam in:all'), ['invoice'])
    assert.deepEqual(await ids('-invoice'), ['ops', 'café'], 'only exclusions')
    assert.deepEqual(await ids('newer_than:30d in:all'), [
      'ops',
      'café',
      'invoice',
    ])
    assert.deepEqual(await ids('older_than:30d in:all'), ['newsletter'])
    assert.deepEqual(await ids('disk', 'inbox', '@other.example'), ['ops'])
    assert.deepEqual(await ids('disk', 'inbox', 'me@example.com'), [])
    assert.deepEqual(await ids('a" OR b NEAR( * ^c} {x'), [], 'no FTS errors')

    // Results carry highlighted subject and body excerpts.
    const [hit] = (
      await searchMessages(db, {
        folder: 'inbox',
        query: 'march',
        page: 0,
        scope: '',
      })
    ).items
    assert.equal(hit.hit_subject, 'Your \u0002March\u0003 invoice')
    assert.match(hit.hit_body!, /\u0002March\u0003/)

    // Triggers keep the index in step with updates and deletes.
    await db.run(
      "UPDATE messages SET subject='Renamed thing' WHERE id='invoice'",
    )
    assert.deepEqual(await ids('subject:march'), [])
    assert.deepEqual(await ids('renamed'), ['invoice'])
    await db.run("DELETE FROM messages WHERE id='café'")
    assert.deepEqual(await ids('coffee'), [])
    // Flag changes don't touch the index but are seen by filters.
    await db.run("UPDATE messages SET unread=0 WHERE id='invoice'")
    assert.deepEqual(await ids('is:unread'), [])
  } finally {
    file.close()
  }
})
