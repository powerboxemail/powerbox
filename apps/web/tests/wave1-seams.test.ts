import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { sqliteStore } from '@powerbox/storage/sqlite'
import { Problem, type Settings } from '../src/server/access'
import type { Account } from '../src/server/accounts'
import { saveDraft, sendStoredDraft } from '../src/server/drafts'
import {
  enforceCatchAll,
  enforceSendLimits,
  enforceStorage,
  storageUsed,
} from '../src/server/limits'
import { NotSent, type MailTransport, type OutgoingMessage } from '../src/server/transport'
import selfHosted from '../src/self-hosted'
import {
  mergeEnvText,
  parseInitArgs,
  renderWranglerConfig,
} from '../scripts/init.mjs'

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

test('catch-all, storage, recipient and daily send limits enforce plan caps cleanly', async () => {
  const db = store()
  const limits = {
    catchAll: false,
    storageBytes: 1000,
    sendsPerDay: 2,
    maxRecipientsPerMessage: 3,
    hint: 'Upgrade to Solo.',
  }

  // Catch-all disabled on Free.
  assert.throws(
    () => enforceCatchAll(limits),
    (e) =>
      e instanceof Problem &&
      e.status === 403 &&
      /Catch-all/.test(e.message) &&
      /Upgrade to Solo\./.test(e.message),
  )
  assert.doesNotThrow(() => enforceCatchAll({ catchAll: true }))
  assert.doesNotThrow(() => enforceCatchAll(undefined))

  // Storage cap sums messages.raw_bytes and uploads.size.
  await db.run(
    "INSERT INTO domains(name, created_at) VALUES ('example.com', 1)",
  )
  await db.run(
    "INSERT INTO addresses(address, created_by, created_at, source, active) VALUES ('hi@example.com', 'x', 1, 'manual', 1)",
  )
  await db.run(
    `INSERT INTO messages(id, address, folder, sender, recipient, subject, body, created_at, thread_id, raw_bytes)
     VALUES ('m1', 'hi@example.com', 'inbox', 'a@b.test', 'hi@example.com', 's', 'b', 1, 'm1', 700)`,
  )
  assert.equal(await storageUsed(db), 700)
  await enforceStorage(limits, db, 300)
  await assert.rejects(
    enforceStorage(limits, db, 301),
    (e) => e instanceof Problem && e.status === 413 && /storage limit/.test(e.message),
  )

  // Recipient cap + daily send counter with release on NotSent.
  await assert.rejects(
    enforceSendLimits(limits, db, 4),
    (e) => e instanceof Problem && e.status === 403 && /at most 3 recipients/.test(e.message),
  )
  const release1 = await enforceSendLimits(limits, db, 2)
  await enforceSendLimits(limits, db, 1)
  await assert.rejects(
    enforceSendLimits(limits, db, 1),
    (e) => e instanceof Problem && e.status === 429 && /2 sent messages today/.test(e.message),
  )
  // Releasing one slot allows another send.
  await release1()
  await enforceSendLimits(limits, db, 1)
})

test('edition transport, beforeSend and actor.send hooks control sendStoredDraft', async () => {
  const db = store()
  const env = { MAIL: fakeR2() } as unknown as Settings
  await db.run("INSERT INTO domains(name, created_at) VALUES ('example.com', 1)")
  await db.run(
    "INSERT INTO addresses(address, created_by, created_at, source, active) VALUES ('me@example.com', 'x', 1, 'manual', 1)",
  )
  const account = {
    id: 'home',
    label: 'Main',
    home: true,
    token: null,
    cloudflareAccount: null,
    worker: 'powerbox',
    secret: null,
    previous: null,
    relay: null,
    row: {} as never,
  } satisfies Account

  const defaultSent: OutgoingMessage[] = []
  const cloudSent: OutgoingMessage[] = []
  const defaultTransport: MailTransport = {
    async send(msg) {
      defaultSent.push(msg)
      return { messageId: '<default@example.com>' }
    },
  }
  const cloudTransport: MailTransport = {
    async send(msg) {
      cloudSent.push(msg)
      return { messageId: '<cloud@example.com>' }
    },
  }

  const prevTransport = selfHosted.transport
  const prevBefore = selfHosted.beforeSend
  const prevLimits = selfHosted.limits
  const prevRewriter = (globalThis as { HTMLRewriter?: unknown }).HTMLRewriter
  if (!prevRewriter) {
    ;(globalThis as { HTMLRewriter?: unknown }).HTMLRewriter = class {
      on() {
        return this
      }
      onDocument() {
        return this
      }
      transform(res: Response) {
        return res
      }
    }
  }
  try {
    const id1 = crypto.randomUUID()
    await saveDraft(
      db,
      'member@example.com',
      {
        id: id1,
        from: 'me@example.com',
        to: 'to@example.net',
        cc: '',
        bcc: '',
        subject: 'Denied',
        html: '<p>Hello</p>',
      },
      null,
    )
    // actor.send = false blocks sending.
    await assert.rejects(
      sendStoredDraft(env, db, 'member@example.com', id1, defaultTransport, undefined, {
        actor: { email: 'member@example.com', admin: false, send: false },
        account,
      }),
      (e) => e instanceof Problem && e.status === 403,
    )

    // edition.beforeSend can block sending (e.g. circuit breaker).
    selfHosted.beforeSend = async () => {
      throw new Problem(403, 'Outbound mail is paused due to bounce rate.')
    }
    await assert.rejects(
      sendStoredDraft(env, db, 'member@example.com', id1, defaultTransport, undefined, {
        actor: { email: 'member@example.com', admin: false, send: true },
        account,
      }),
      (e) => e instanceof Problem && e.status === 403 && /paused/.test(e.message),
    )

    // edition.transport routes through custom pool and records sent_by + raw_bytes.
    selfHosted.beforeSend = undefined
    selfHosted.limits = async () => ({ sendsPerDay: 1 })
    selfHosted.transport = async () => ({
      async send() {
        throw new NotSent('pool refused')
      },
    })
    await assert.rejects(
      sendStoredDraft(env, db, 'member@example.com', id1, defaultTransport, undefined, {
        actor: { email: 'member@example.com', admin: false, send: true },
        account,
      }),
      /Not sent/,
    )
    // NotSent released the daily send slot, so a retry succeeds on the pool!
    selfHosted.transport = async () => cloudTransport
    await sendStoredDraft(env, db, 'member@example.com', id1, defaultTransport, undefined, {
      actor: { email: 'member@example.com', admin: false, send: true },
      account,
    })
    assert.equal(defaultSent.length, 0)
    assert.equal(cloudSent.length, 1)
    const [row] = await db.all<{ sent_by: string | null; raw_bytes: number }>(
      'SELECT sent_by, raw_bytes FROM messages WHERE id=?',
      id1,
    )
    assert.equal(row.sent_by, 'member@example.com')
    assert.ok(row.raw_bytes > 0)
  } finally {
    selfHosted.transport = prevTransport
    selfHosted.beforeSend = prevBefore
    selfHosted.limits = prevLimits
    if (!prevRewriter)
      delete (globalThis as { HTMLRewriter?: unknown }).HTMLRewriter
  }
})

test('self-host init CLI helpers preserve secrets and keep APPS off by default', () => {
  const opts = parseInitArgs([
    '--dry-run',
    '--owner',
    'me@acme.dev',
    '--worker',
    'acme-mail',
    '--url',
    'https://mail.acme.dev',
  ])
  assert.equal(opts.dryRun, true)
  assert.equal(opts.withApps, false)
  assert.equal(opts.owner, 'me@acme.dev')
  assert.equal(opts.worker, 'acme-mail')

  const merged = mergeEnvText('BETTER_AUTH_SECRET=keep-me\nOLD=1\n', {
    SETUP_KEY: 'new-key',
  })
  assert.match(merged, /BETTER_AUTH_SECRET=keep-me/)
  assert.match(merged, /SETUP_KEY=new-key/)

  const freeConfig = JSON.parse(
    renderWranglerConfig({
      workerName: 'powerbox',
      databaseName: 'powerbox',
      databaseId: 'db-123',
      bucketName: 'powerbox-mail',
      authUrl: 'https://mail.acme.dev',
      ownerEmail: 'me@acme.dev',
      accountId: 'acc-1',
    }),
  )
  assert.equal(freeConfig.worker_loaders, undefined)
  assert.equal(freeConfig.vars.APPS, undefined)
  assert.equal(freeConfig.d1_databases[0].database_id, 'db-123')

  const appsConfig = JSON.parse(
    renderWranglerConfig({
      workerName: 'powerbox',
      databaseName: 'powerbox',
      databaseId: 'db-123',
      bucketName: 'powerbox-mail',
      authUrl: 'https://mail.acme.dev',
      ownerEmail: 'me@acme.dev',
      accountId: 'acc-1',
      withApps: true,
    }),
  )
  assert.equal(appsConfig.worker_loaders[0].binding, 'LOADER')
  assert.equal(appsConfig.vars.APPS, 'on')
})
