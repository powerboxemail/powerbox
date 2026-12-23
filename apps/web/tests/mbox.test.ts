import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { sqliteStore } from '@powerbox/storage/sqlite'
import type { Settings } from '../src/server/access'
import {
  buildSentEml,
  escapeMboxrd,
  exportMbox,
  importMail,
  splitMbox,
  unescapeMboxrd,
} from '../src/server/mbox'
import { parse } from '../src/server/mail'

function store() {
  const file = new DatabaseSync(':memory:')
  for (const name of readdirSync('migrations').sort())
    file.exec(readFileSync('migrations/' + name, 'utf8'))
  return sqliteStore(file)
}

function fakeR2() {
  const map = new Map<string, Uint8Array>()
  return {
    async put(key: string, value: string | ArrayBuffer | Uint8Array) {
      const bytes =
        typeof value === 'string'
          ? new TextEncoder().encode(value)
          : value instanceof Uint8Array
            ? value
            : new Uint8Array(value)
      map.set(key, bytes)
    },
    async get(key: string) {
      const bytes = map.get(key)
      if (!bytes) return null
      return {
        arrayBuffer: async () => bytes.slice().buffer,
        json: async () => JSON.parse(new TextDecoder().decode(bytes)),
      }
    },
    async delete(keys: string | string[]) {
      for (const k of Array.isArray(keys) ? keys : [keys]) map.delete(k)
    },
  } as unknown as R2Bucket
}

async function readStream(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    size += value.byteLength
  }
  const out = new Uint8Array(size)
  let offset = 0
  for (const c of chunks) {
    out.set(c, offset)
    offset += c.byteLength
  }
  return out
}

test('mboxrd escaping and splitting preserve From lines losslessly', () => {
  const body = 'Hello\nFrom the desk of Alice\n>From earlier\nBye'
  const escaped = escapeMboxrd(body)
  assert.equal(escaped, 'Hello\n>From the desk of Alice\n>>From earlier\nBye')
  assert.equal(unescapeMboxrd(escaped), body)

  const archive = [
    'From a@example.net Mon Jan  2 15:04:05 2025',
    'From: a@example.net',
    'To: me@example.com',
    'Subject: One',
    '',
    'First body',
    '>From the desk',
    '',
    'From b@example.net Tue Jan  3 10:00:00 2025',
    'From: b@example.net',
    'To: me@example.com',
    'Subject: Two',
    '',
    'Second body',
    '',
  ].join('\n')

  const parts = splitMbox(new TextEncoder().encode(archive))
  assert.equal(parts.length, 2)
  assert.match(new TextDecoder().decode(parts[0]), /\r\nFrom the desk/)
  assert.match(new TextDecoder().decode(parts[1]), /Subject: Two/)
})

test('sent messages synthesize valid RFC 5322 .eml with HTML and attachments', async () => {
  const r2 = fakeR2()
  const env = { MAIL: r2 } as unknown as Settings
  await r2.put('sent/s1/0', new TextEncoder().encode('hello-file'))
  await r2.put(
    'sent/s1.json',
    JSON.stringify({
      v: 1,
      html: '<p>Hi <b>there</b></p>',
      text: 'Hi there',
      to: ['bob@example.net'],
      cc: ['carol@example.net'],
      bcc: [],
      attachments: [
        { name: 'note.txt', type: 'text/plain', size: 10, key: 'sent/s1/0' },
      ],
    }),
  )
  const eml = await buildSentEml(env, {
    id: 's1',
    address: 'me@example.com',
    folder: 'sent',
    sender: 'me@example.com',
    sender_name: 'Founder',
    recipient: 'bob@example.net',
    subject: 'Invoice — Q1',
    body: 'Hi there',
    created_at: Date.UTC(2026, 0, 15, 12, 0, 0),
    raw_key: null,
    content_key: 'sent/s1.json',
    internet_id: '<sent-1@example.com>',
    reply_id: null,
  })
  const parsed = await parse(eml.slice().buffer)
  assert.equal(parsed.subject, 'Invoice — Q1')
  assert.equal(parsed.text?.trim(), 'Hi there')
  assert.match(parsed.html ?? '', /<b>there<\/b>/)
  assert.equal(parsed.attachments.length, 1)
  assert.equal(parsed.attachments[0].filename, 'note.txt')
})

test('importMail and exportMbox round-trip messages, preserve dates and deduplicate repeats', async () => {
  const db = store()
  const env = { MAIL: fakeR2() } as unknown as Settings
  await db.run(
    "INSERT INTO domains(name, created_at, account_id) VALUES ('example.com', 1, 'home')",
  )
  await db.run(
    "INSERT INTO addresses(address, created_by, created_at, source, active) VALUES ('me@example.com', 'x', 1, 'manual', 1)",
  )

  const mbox = new TextEncoder().encode(
    [
      'From alice@example.net Wed, 15 Jan 2025 09:30:00 +0000',
      'From: Alice <alice@example.net>',
      'To: me@example.com',
      'Date: Wed, 15 Jan 2025 09:30:00 +0000',
      'Subject: First import',
      'Message-ID: <imp1@example.net>',
      '',
      'Hello from backup',
      '',
      'From bob@example.net Thu, 16 Jan 2025 11:00:00 +0000',
      'From: Bob <bob@example.net>',
      'To: me@example.com',
      'Date: Thu, 16 Jan 2025 11:00:00 +0000',
      'Subject: Second import',
      'Message-ID: <imp2@example.net>',
      '',
      'Second backup message',
      '',
    ].join('\n'),
  )

  const first = await importMail(env, db, {
    bytes: mbox,
    format: 'mbox',
    folder: 'archive',
  })
  assert.equal(first.imported, 2)
  assert.equal(first.skipped, 0)

  // Original MIME Date headers are preserved and imported mail starts read.
  const rows = await db.all<{
    subject: string
    folder: string
    unread: number
    created_at: number
    raw_bytes: number
  }>('SELECT subject, folder, unread, created_at, raw_bytes FROM messages ORDER BY created_at')
  assert.equal(rows.length, 2)
  assert.equal(rows[0].subject, 'First import')
  assert.equal(rows[0].folder, 'archive')
  assert.equal(rows[0].unread, 0)
  assert.equal(rows[0].created_at, Date.UTC(2025, 0, 15, 9, 30, 0))
  assert.ok(rows[0].raw_bytes > 0)

  // Re-importing the exact same mbox skips duplicates.
  const repeat = await importMail(env, db, {
    bytes: mbox,
    format: 'mbox',
    folder: 'archive',
  })
  assert.equal(repeat.imported, 0)
  assert.equal(repeat.skipped, 2)

  // Export to .mbox and import into a fresh workspace.
  const exported = await readStream(await exportMbox(env, db))
  const freshDb = store()
  const freshEnv = { MAIL: fakeR2() } as unknown as Settings
  await freshDb.run(
    "INSERT INTO domains(name, created_at, account_id) VALUES ('example.com', 1, 'home')",
  )
  await freshDb.run(
    "INSERT INTO addresses(address, created_by, created_at, source, active) VALUES ('me@example.com', 'x', 1, 'manual', 1)",
  )
  const reimported = await importMail(freshEnv, freshDb, {
    bytes: exported,
    format: 'mbox',
    folder: 'inbox',
  })
  assert.equal(reimported.imported, 2)
  const freshRows = await freshDb.all<{ subject: string }>(
    'SELECT subject FROM messages ORDER BY created_at',
  )
  assert.deepEqual(
    freshRows.map((r) => r.subject),
    ['First import', 'Second import'],
  )
})
