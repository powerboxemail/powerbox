import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { storeAsD1 } from '@powerbox/storage'
import { sqliteStore } from '@powerbox/storage/sqlite'
import selfHosted from '../src/self-hosted'
import type { Settings } from '../src/server/access'
import { api } from '../src/server/api'
import {
  assertApiKeyRecipients,
  createApiKey,
  type ApiKeyMode,
  type ApiKeyRecord,
} from '../src/server/api-keys'
import type { Actor } from '../src/server/edition'
import { signOutDevices } from '../src/server/sign-out'
// Also stands in for HTMLRewriter, which Node doesn't have.
import { memoryBucket } from './apps-harness'

/**
 * What a credential may do, checked through the API as a client sees it:
 * API keys stay inside their recipients, addresses and mode, stop with the
 * person who made them, and only admins see a relay's secret.
 */

const ORIGIN = 'https://mail.acme.dev'
const OWNER = 'founder@acme.dev'
const HELLO = 'hello@acme.dev'
const CEO = 'ceo@acme.dev'

type Sent = { to: string | string[]; cc?: string[]; bcc?: string[] }

async function workspace() {
  const file = new DatabaseSync(':memory:')
  for (const name of readdirSync('migrations').sort())
    file.exec(readFileSync('migrations/' + name, 'utf8'))
  const store = sqliteStore(file)
  // Plain objects, as D1 returns them, so they compare equal.
  const db: typeof store = {
    ...store,
    all: async <T>(...args: Parameters<typeof store.all>) =>
      (await store.all<object>(...args)).map((row) => ({ ...row })) as T[],
  }
  const sent: Sent[] = []
  const env = {
    DB: storeAsD1(db),
    MAIL: memoryBucket(),
    EMAIL: {
      send: async (message: Sent) => {
        sent.push(message)
        return { messageId: `<${crypto.randomUUID()}@acme.dev>` }
      },
    },
    BETTER_AUTH_URL: ORIGIN,
    BETTER_AUTH_SECRET: crypto.randomUUID(),
    OWNER_EMAIL: OWNER,
  } as unknown as Settings
  await db.run(
    "INSERT INTO domains(name,zone_id,zone_name,created_at) VALUES ('acme.dev','local','acme.dev',1), ('other.dev','local','other.dev',1)",
  )
  for (const address of [CEO, HELLO])
    await db.run(
      "INSERT INTO addresses(address,created_by,created_at,source,active) VALUES (?,?,1,'manual',1)",
      address,
      OWNER,
    )
  await db.run(
    `INSERT INTO messages(id,address,folder,sender,recipient,subject,body,created_at,thread_id)
     VALUES ('m-hello',?,'inbox','customer@example.net',?,'Order','Where is my order?',1,'t-hello'),
            ('m-ceo',?,'inbox','board@example.net',?,'Term sheet','SECRET NUMBERS',2,'t-ceo'),
            ('m-both-1',?,'inbox','x@example.net',?,'Both','one',3,'t-both'),
            ('m-both-2',?,'inbox','x@example.net',?,'Both','two',4,'t-both')`,
    ...[HELLO, HELLO, CEO, CEO, HELLO, HELLO, CEO, CEO],
  )
  const ctx = {
    waitUntil: (work: Promise<unknown>) => void work.catch(() => {}),
    passThroughOnException() {},
    props: {},
  } as unknown as ExecutionContext
  const call = async (path: string, body?: unknown, token?: string) => {
    const response = await api(
      new Request(ORIGIN + '/api/' + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          origin: ORIGIN,
          'Content-Type': 'application/json',
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      env,
      ctx,
    )
    return {
      status: response.status,
      data: (await response.json()) as any,
    }
  }
  const key = async (
    mode: ApiKeyMode,
    limits: { addresses?: string[]; recipientAllowlist?: string[] } = {},
    createdBy = OWNER,
  ) =>
    (
      await createApiKey(
        db,
        { email: createdBy, admin: true, send: true },
        { name: 'test', mode, ...limits },
      )
    ).secret
  /** Calls one MCP tool; `error` is set when it was refused. */
  const tool = async (token: string, name: string, args: object) => {
    const { data } = await call(
      'v1/mcp',
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      },
      token,
    )
    return {
      error: data.result.isError
        ? (data.result.content[0].text as string)
        : null,
      output: data.result.structuredContent,
    }
  }
  return { db, env, sent, call, key, tool }
}

/** Runs `work` as if the edition had these members, as powerbox cloud does. */
async function withMembers(
  members: Map<string, Actor>,
  signedIn: () => Actor,
  work: () => Promise<void>,
) {
  const { member, identity } = selfHosted
  try {
    selfHosted.member = async (email) => members.get(email) ?? null
    selfHosted.identity = async () => signedIn()
    await work()
  } finally {
    selfHosted.member = member
    selfHosted.identity = identity
  }
}

const SEPARATORS = [' ', '; ', ';', '\n', '\t', '> <', '"', ', ']

test('a recipient allowlist covers every address a message would go to, however they are separated', async () => {
  const w = await workspace()
  const token = await w.key('send-guarded', {
    recipientAllowlist: ['@company.com', 'ops@partner.co'],
  })
  const message = { from: HELLO, subject: 'Hi', text: 'Hello' }
  for (const separator of SEPARATORS) {
    const to = 'outsider@evil.example' + separator + 'x@company.com'
    const why = JSON.stringify(to)
    assert.equal(
      (await w.call('v1/send', { ...message, to }, token)).status,
      403,
      why,
    )
    for (const field of ['cc', 'bcc'])
      assert.equal(
        (
          await w.call(
            'v1/send',
            { ...message, to: 'x@company.com', [field]: to },
            token,
          )
        ).status,
        403,
        field + ' ' + why,
      )
    const mail = { from: HELLO, to, subject: 'Hi', body: 'Hello' }
    for (const name of ['send_email', 'create_draft'])
      assert.match(
        (await w.tool(token, name, mail)).error ?? '',
        /not permitted/,
        name + ' ' + why,
      )
    // Drafts: neither a new one nor any field of a saved one.
    assert.equal(
      (await w.call('v1/drafts', { op: 'new', from: HELLO, to }, token)).status,
      403,
      why,
    )
    for (const field of ['to', 'cc', 'bcc'])
      assert.equal(
        (
          await w.call(
            'v1/drafts',
            {
              op: 'save',
              id: crypto.randomUUID(),
              from: HELLO,
              to: 'x@company.com',
              subject: 'Hi',
              html: 'Hello',
              version: null,
              [field]: to,
            },
            token,
          )
        ).status,
        403,
        field + ' ' + why,
      )
  }
  assert.deepEqual(w.sent, [], 'nothing left')

  // Allowed recipients still work, in every form people write them.
  for (const to of [
    'x@company.com',
    'x@company.com, ops@partner.co',
    'Xavier <X@Company.com>; ops@partner.co',
    ['x@company.com', 'ops@partner.co'],
  ])
    assert.equal(
      (await w.call('v1/send', { ...message, to }, token)).status,
      200,
      JSON.stringify(to),
    )
  assert.equal(w.sent.length, 4)
})

test('an allowlist is checked again on the stored draft when it is sent', async () => {
  const w = await workspace()
  const token = await w.key('send-guarded', {
    recipientAllowlist: ['@company.com'],
  })
  // Written in the app by the same person, so the key never saw it being saved.
  const id = crypto.randomUUID()
  await w.db.run(
    'INSERT INTO drafts(id,owner,content,version,updated_at) VALUES (?,?,?,1,1)',
    id,
    OWNER,
    JSON.stringify({
      from: HELLO,
      to: 'x@company.com',
      cc: '',
      bcc: 'outsider@evil.example x@company.com',
      subject: 'Hi',
      html: 'Hello',
    }),
  )
  assert.equal((await w.call('v1/send', { id }, token)).status, 403)
  assert.deepEqual(w.sent, [])
})

test('an allowlist entry matches one whole address, never the end of some longer text', () => {
  const key = {
    name: 'k',
    recipientAllowlist: ['@company.com'],
  } as ApiKeyRecord
  assert.doesNotThrow(() => assertApiKeyRecipients(key, ['x@company.com']))
  for (const text of [
    'outsider@evil.example x@company.com',
    'outsider@evil.example;x@company.com',
    'outsider@evil.example@company.com',
    'x@notcompany.com',
    '@company.com',
    '',
  ])
    assert.throws(() => assertApiKeyRecipients(key, [text]), undefined, text)
})

test('only admins see the settings file that holds a relay’s secret', async () => {
  const w = await workspace()
  const admin: Actor = { email: OWNER, admin: true, send: true }
  const maya: Actor = { email: 'maya@acme.dev', admin: false, send: true }
  let signedIn = admin
  await withMembers(
    new Map(),
    () => signedIn,
    async () => {
      const added = await w.call('account', { label: 'Client' })
      assert.equal(added.status, 200, JSON.stringify(added.data))
      const secret = /^RELAY_SECRET=(.+)$/m.exec(added.data.setup.file)?.[1]
      assert.ok(secret)
      const path = 'account?id=' + added.data.id
      assert.ok((await w.call(path)).data.setup.file.includes(secret))

      signedIn = maya
      const seen = await w.call(path)
      assert.equal(seen.status, 200)
      assert.equal(seen.data.label, 'Client')
      assert.equal(seen.data.setup, null)
      for (const other of [path, 'session', 'domain'])
        assert.ok(
          !JSON.stringify((await w.call(other)).data).includes(secret),
          other,
        )
    },
  )
})

test('an API key stops working when the person who created it leaves the workspace', async () => {
  const w = await workspace()
  const maya: Actor = { email: 'maya@acme.dev', admin: true, send: true }
  const members = new Map([[maya.email, maya]])
  await withMembers(
    members,
    () => maya,
    async () => {
      const token = await w.key('send-guarded', {}, maya.email)
      const mail = {
        from: HELLO,
        to: 'a@example.net',
        subject: 'Hi',
        text: 'Hi',
      }
      assert.equal((await w.call('v1/messages', undefined, token)).status, 200)
      assert.equal((await w.call('v1/send', mail, token)).status, 200)
      assert.equal(w.sent.length, 1)

      members.delete(maya.email)
      for (const [path, body] of [
        ['v1/messages'],
        ['v1/sync?cursor=0'],
        ['v1/send', mail],
        ['v1/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }],
      ] as const)
        assert.equal((await w.call(path, body, token)).status, 403, path)
      assert.equal(w.sent.length, 1)

      // Someone who may no longer send can't do it through a key either.
      members.set(maya.email, { ...maya, send: false })
      assert.equal((await w.call('v1/messages', undefined, token)).status, 200)
      assert.equal((await w.call('v1/send', mail, token)).status, 403)
    },
  )
  // Self-hosted, there's only the owner.
  const stranger = await w.key('read-only', {}, 'former-owner@acme.dev')
  assert.equal((await w.call('v1/messages', undefined, stranger)).status, 403)
  const own = await w.key('read-only')
  assert.equal((await w.call('v1/messages', undefined, own)).status, 200)
})

test('an address-scoped key can’t reach other addresses’ mail through drafts, replies or MCP', async () => {
  const w = await workspace()
  const token = await w.key('send-guarded', { addresses: [HELLO] })
  const secretFree = (data: unknown) =>
    assert.doesNotMatch(JSON.stringify(data) ?? '', /SECRET NUMBERS|Term sheet/)

  for (const mode of ['reply', 'replyAll', 'forward']) {
    const res = await w.call(
      'v1/drafts',
      { op: 'new', from: HELLO, parent: 'm-ceo', mode },
      token,
    )
    assert.equal(res.status, 404, mode)
    secretFree(res.data)
  }
  const saved = {
    op: 'save',
    from: HELLO,
    to: 'a@example.net',
    subject: 'Hi',
    html: 'Hi',
  }
  for (const link of ['parent', 'forward'])
    assert.equal(
      (
        await w.call(
          'v1/drafts',
          { ...saved, id: crypto.randomUUID(), version: null, [link]: 'm-ceo' },
          token,
        )
      ).status,
      404,
      link,
    )
  assert.equal(
    (
      await w.call(
        'v1/send',
        {
          from: HELLO,
          to: 'a@example.net',
          subject: 'Hi',
          text: 'Hi',
          inReplyTo: 'm-ceo',
        },
        token,
      )
    ).status,
    404,
  )
  assert.ok(
    (
      await w.tool(token, 'create_draft', {
        from: HELLO,
        to: 'a@example.net',
        subject: 'Hi',
        body: 'Hi',
        replyToMessageId: 'm-ceo',
      })
    ).error,
  )
  // A conversation shared with another address isn't all the key's to move.
  assert.ok(
    (
      await w.tool(token, 'label_or_archive', {
        threadId: 't-both',
        action: 'archive',
      })
    ).error,
  )
  assert.deepEqual(
    await w.db.all(
      "SELECT DISTINCT folder FROM messages WHERE thread_id='t-both'",
    ),
    [{ folder: 'inbox' }],
  )
  assert.deepEqual(w.sent, [])
  assert.deepEqual(await w.db.all('SELECT id FROM drafts'), [])

  // Its own address works as before.
  const reply = await w.call(
    'v1/drafts',
    { op: 'new', from: HELLO, parent: 'm-hello', mode: 'reply' },
    token,
  )
  assert.equal(reply.status, 200)
  assert.match(reply.data.draft.html, /Where is my order\?/)
  assert.equal(
    (
      await w.tool(token, 'label_or_archive', {
        threadId: 't-hello',
        action: 'archive',
      })
    ).error,
    null,
  )
})

test('an address-scoped key sees and edits only its own drafts, addresses and settings', async () => {
  const w = await workspace()
  await w.db.run(
    "INSERT INTO muted_threads(thread_id,created_at) VALUES ('t-hello',1), ('t-ceo',1)",
  )
  await w.db.run(
    "UPDATE addresses SET signature='CEO SIGNATURE' WHERE address=?",
    CEO,
  )
  const full = await w.key('draft-only')
  const token = await w.key('draft-only', { addresses: [HELLO] })
  const draft = async (from: string) =>
    (await w.call('v1/drafts', { op: 'new', from }, full)).data.draft
  const theirs = await draft(CEO)
  const mine = await draft(HELLO)

  const listed = await w.call('v1/drafts', undefined, token)
  assert.deepEqual(
    listed.data.items.map((d: { id: string }) => d.id),
    [mine.id],
  )
  const save = (id: string) =>
    w.call(
      'v1/drafts',
      {
        op: 'save',
        id,
        from: HELLO,
        to: '',
        subject: 'x',
        html: 'x',
        version: 1,
      },
      token,
    )
  assert.equal((await save(theirs.id)).status, 403)
  assert.equal((await save(mine.id)).status, 200)

  // No sender given: the key's own address, not the workspace's first one.
  const blank = await w.call('v1/drafts', { op: 'new' }, token)
  assert.equal(blank.data.draft.from, HELLO)
  assert.doesNotMatch(blank.data.draft.html, /CEO SIGNATURE/)

  // Another address is refused alike whether or not it exists.
  for (const from of [CEO, 'nobody@acme.dev'])
    assert.equal(
      (await w.call('v1/drafts', { op: 'new', from }, token)).status,
      403,
      from,
    )

  const meta = (await w.call('v1/meta', undefined, token)).data
  assert.deepEqual(
    meta.addresses.map((a: { address: string }) => a.address),
    [HELLO],
  )
  assert.deepEqual(
    meta.domains.map((d: { name: string }) => d.name),
    ['acme.dev'],
  )
  assert.deepEqual(meta.mutedThreads, ['t-hello'])
  // Keys without an address scope still see the whole workspace.
  const all = (await w.call('v1/meta', undefined, full)).data
  assert.equal(all.addresses.length, 2)
  assert.equal(all.domains.length, 2)
  assert.equal(all.mutedThreads.length, 2)
  assert.equal(
    (await w.call('v1/drafts', undefined, full)).data.items.length,
    3,
  )
})

test('a draft-only key can move mail to Trash but never delete it for good', async () => {
  const w = await workspace()
  const count = async () =>
    (await w.db.all("SELECT id FROM messages WHERE id='m-hello'")).length
  const act = (token: string, action: string) =>
    w.call('v1/actions', { action, ids: ['m-hello'] }, token)
  const drafter = await w.key('draft-only')
  assert.equal((await act(drafter, 'trash')).status, 200)
  assert.equal((await act(drafter, 'delete')).status, 403)
  assert.equal((await act(await w.key('read-only'), 'delete')).status, 403)
  assert.equal(await count(), 1)
  assert.equal((await act(await w.key('send-guarded'), 'delete')).status, 200)
  assert.equal(await count(), 0)
})

test('signing out a person’s devices ends their tokens and unused codes, and no one else’s', async () => {
  const { db } = await workspace()
  for (const [id, email] of [
    ['a', 'Maya@acme.dev'],
    ['b', 'maya@acme.dev'],
    ['c', 'bob@acme.dev'],
  ]) {
    await db.run(
      `INSERT INTO device_tokens(id,user_email,client_id,name,token_hash,refresh_hash,scope,created_at,expires_at)
       VALUES (?,?,'c','n',?,?,'mail',1,99)`,
      ...[id, email, 't' + id, 'r' + id],
    )
    await db.run(
      `INSERT INTO device_codes(code_hash,user_email,client_id,device_name,redirect_uri,code_challenge,scope,expires_at)
       VALUES (?,?,'c','n','powerbox://callback','x','mail',99)`,
      ...[id, email],
    )
  }
  assert.equal(await signOutDevices(db, 'maya@acme.dev', 50), 2)
  assert.deepEqual(
    await db.all('SELECT id FROM device_tokens WHERE revoked_at IS NULL'),
    [{ id: 'c' }],
  )
  assert.deepEqual(
    await db.all(
      'SELECT code_hash AS id FROM device_codes WHERE used_at IS NULL',
    ),
    [{ id: 'c' }],
  )
})

test('contacts name who the workspace or member writes with, without leaking other mailboxes', async () => {
  const w = await workspace()
  await w.db.run(
    `INSERT INTO messages(id,address,folder,sender,sender_name,recipient,subject,body,created_at,thread_id)
     VALUES ('c-1',?,'sent',?,NULL,'Ada <ada@partner.dev>, ${CEO}','Hi','',9,'c-1'),
            ('c-2',?,'inbox','ada@partner.dev','Ada Lin',?,'Re: Hi','',10,'c-1'),
            ('c-3',?,'inbox','no-reply@shop.dev','Shop',?,'Receipt','',11,'c-3'),
            ('c-4',?,'trash','junk@spam.dev','Junk',?,'Junk','',12,'c-4')`,
    ...[HELLO, HELLO, HELLO, HELLO, HELLO, HELLO, HELLO, HELLO],
  )
  const maya: Actor = { email: 'maya@acme.dev', admin: false, send: true }
  let signedIn: Actor = { email: OWNER, admin: true, send: true }
  await withMembers(
    new Map([
      [OWNER, signedIn],
      [maya.email, maya],
    ]),
    () => signedIn,
    async () => {
      const { status, data } = await w.call('contacts')
      assert.equal(status, 200)
      // Admin (with default adminMailboxAccess='all') sees workspace contacts.
      assert.deepEqual(data.items, [
        { email: 'ada@partner.dev', name: 'Ada Lin' },
        { email: 'x@example.net', name: null },
        { email: 'board@example.net', name: null },
        { email: 'customer@example.net', name: null },
      ])

      // Unassigned member sees no private external contacts (only directory addresses).
      signedIn = maya
      const unassigned = (await w.call('contacts')).data
      assert.deepEqual(
        unassigned.items.map((c: { email: string }) => c.email),
        [CEO, HELLO],
      )

      // Once assigned HELLO, Maya sees HELLO's contacts + coworker CEO, never CEO's private board@ contact.
      signedIn = { email: OWNER, admin: true, send: true }
      assert.equal(
        (await w.call('address/members', { address: HELLO, userEmail: maya.email }))
          .status,
        200,
      )
      signedIn = maya
      const scoped = (await w.call('contacts')).data
      assert.deepEqual(scoped.items, [
        { email: 'ada@partner.dev', name: 'Ada Lin' },
        { email: CEO, name: null },
        { email: 'x@example.net', name: null },
        { email: 'customer@example.net', name: null },
      ])
    },
  )
})
