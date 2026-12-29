import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { storeAsD1 } from '@powerbox/storage'
import { sqliteStore } from '@powerbox/storage/sqlite'
import selfHosted from '../src/self-hosted'
import type { Settings } from '../src/server/access'
import { HOME } from '../src/server/accounts'
import { api } from '../src/server/api'
import type { Actor } from '../src/server/edition'
import { ingest } from '../src/server/mail'
import { notifyWebPush, signVapidJwt } from '../src/server/push'
import { sendDue } from '../src/server/schedule'
import { memoryBucket } from './apps-harness'

const ORIGIN = 'https://mail.acme.dev'
const ADMIN: Actor = { email: 'admin@acme.dev', admin: true, send: true }
const ALICE: Actor = { email: 'alice@acme.dev', admin: false, send: true }
const BOB: Actor = { email: 'bob@acme.dev', admin: false, send: true }
const CAROL: Actor = { email: 'carol@acme.dev', admin: false, send: true }

const ADDR_ALICE = 'alice@acme.dev'
const ADDR_BOB = 'bob@acme.dev'
const ADDR_CAROL = 'carol@acme.dev'
const ADDR_SUPPORT = 'support@acme.dev'
const ADDR_CEO = 'ceo@acme.dev'

type Sent = {
  from: string | { email: string; name: string }
  to: string | string[]
  cc?: string[]
  bcc?: string[]
  subject: string
  text: string
}

async function setupTeamWorkspace() {
  const file = new DatabaseSync(':memory:')
  for (const name of readdirSync('migrations').sort())
    file.exec(readFileSync('migrations/' + name, 'utf8'))
  const store = sqliteStore(file)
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
    OWNER_EMAIL: ADMIN.email,
  } as unknown as Settings

  await db.run(
    "INSERT INTO domains(name,zone_id,zone_name,account_id,created_at) VALUES ('acme.dev','local','acme.dev',?,1)",
    HOME,
  )
  for (const [addr, kind] of [
    [ADDR_ALICE, 'personal'],
    [ADDR_BOB, 'personal'],
    [ADDR_CAROL, 'personal'],
    [ADDR_SUPPORT, 'shared'],
    [ADDR_CEO, 'personal'],
  ] as const) {
    await db.run(
      "INSERT INTO addresses(address,created_by,created_at,source,active,kind) VALUES (?,?,1,'manual',1,?)",
      addr,
      ADMIN.email,
      kind,
    )
  }

  const ctx = {
    waitUntil: (work: Promise<unknown>) => void work.catch(() => {}),
    passThroughOnException() {},
    props: {},
  } as unknown as ExecutionContext

  const call = async (path: string, body?: unknown) => {
    const response = await api(
      new Request(ORIGIN + '/api/' + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          origin: ORIGIN,
          'Content-Type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      env,
      ctx,
    )
    const contentType = response.headers.get('content-type') || ''
    const data = contentType.includes('application/json')
      ? ((await response.json()) as any)
      : await response.text()
    return { status: response.status, data }
  }

  const deliver = async (to: string, rawText: string, from = 'ext@client.net') => {
    const raw = new TextEncoder().encode(rawText)
    const res = await ingest(env as unknown as Env, { from, to, raw }, HOME, undefined, db)
    assert.equal(res.reject, undefined)
  }

  return { file, db, env, sent, call, deliver }
}

async function withTeam(
  members: Map<string, Actor>,
  signedIn: () => Actor,
  work: () => Promise<void>,
) {
  const { member, identity } = selfHosted
  try {
    selfHosted.member = async (email) => members.get(email.toLowerCase()) ?? null
    selfHosted.identity = async () => signedIn()
    await work()
  } finally {
    selfHosted.member = member
    selfHosted.identity = identity
  }
}

test('members see only their assigned mailboxes (multi-address, fail-closed, read-only, and admin workspace config)', async () => {
  const w = await setupTeamWorkspace()
  const members = new Map<string, Actor>([
    [ADMIN.email, ADMIN],
    [ALICE.email, ALICE],
    [BOB.email, BOB],
  ])
  let current: Actor = ADMIN

  try {
    await w.deliver(
      ADDR_ALICE,
      `From: Partner <p@ext.net>\r\nTo: ${ADDR_ALICE}\r\nSubject: Alice secret\r\nMessage-ID: <a1@ext.net>\r\n\r\nFor Alice only`,
    )
    await w.deliver(
      ADDR_BOB,
      `From: Vendor <v@ext.net>\r\nTo: ${ADDR_BOB}\r\nSubject: Bob secret\r\nMessage-ID: <b1@ext.net>\r\n\r\nFor Bob only`,
    )
    await w.deliver(
      ADDR_SUPPORT,
      `From: Customer <c@ext.net>\r\nTo: ${ADDR_SUPPORT}\r\nSubject: Help ticket\r\nMessage-ID: <s1@ext.net>\r\n\r\nNeed support`,
    )
    await w.deliver(
      ADDR_CEO,
      `From: Board <board@ext.net>\r\nTo: ${ADDR_CEO}\r\nSubject: Board deck\r\nMessage-ID: <c0@ext.net>\r\n\r\nTop secret`,
    )

    const [bobMsg] = await w.db.all<{ id: string; thread_id: string }>(
      'SELECT id, thread_id FROM messages WHERE address=?',
      ADDR_BOB,
    )
    const [supportMsg] = await w.db.all<{ id: string; thread_id: string }>(
      'SELECT id, thread_id FROM messages WHERE address=?',
      ADDR_SUPPORT,
    )

    await withTeam(members, () => current, async () => {
      // 1. Unassigned member fails closed: sees 0 addresses, 0 messages, 0 counts, 404 on threads/messages.
      current = ALICE
      const emptySession = await w.call('session')
      assert.deepEqual(emptySession.data.addresses, [])
      const emptyList = await w.call('messages?folder=inbox')
      assert.deepEqual(emptyList.data.items, [])
      const emptyCounts = await w.call('counts')
      assert.equal(emptyCounts.data.inbox, 0)
      assert.equal((await w.call('thread?id=' + encodeURIComponent(bobMsg.thread_id))).status, 404)
      assert.equal((await w.call('message?id=' + encodeURIComponent(bobMsg.id))).status, 404)
      assert.equal((await w.call('original?id=' + encodeURIComponent(bobMsg.id))).status, 404)

      // 2. Admin assigns multiple emails to Alice: alice@ (full, primary) + support@ (read_only), and bob@ to Bob.
      current = ADMIN
      assert.equal(
        (await w.call('address/members', {
          address: ADDR_ALICE,
          userEmail: ALICE.email,
          access: 'full',
          isPrimary: true,
        })).status,
        200,
      )
      assert.equal(
        (await w.call('address/members', {
          address: ADDR_SUPPORT,
          userEmail: ALICE.email,
          access: 'read_only',
        })).status,
        200,
      )
      assert.equal(
        (await w.call('address/members', {
          address: ADDR_BOB,
          userEmail: BOB.email,
          access: 'full',
          isPrimary: true,
        })).status,
        200,
      )

      // 3. Alice sees ONLY alice@ and support@, never bob@ or ceo@ — even when requesting ?scope=bob@acme.dev.
      current = ALICE
      const aliceSession = await w.call('session')
      assert.deepEqual(aliceSession.data.addresses, [ADDR_ALICE, ADDR_SUPPORT])
      assert.equal(aliceSession.data.primaryAddress, ADDR_ALICE)
      const aliceList = await w.call('messages?folder=inbox')
      assert.deepEqual(
        aliceList.data.items.map((m: { address: string }) => m.address).sort(),
        [ADDR_ALICE, ADDR_SUPPORT],
      )
      // Trying to widen scope to Bob's mailbox returns nothing.
      const widened = await w.call(`messages?folder=inbox&scope=${ADDR_BOB}`)
      assert.deepEqual(widened.data.items, [])
      // Direct thread, message, raw, export, v1, and sync access to Bob's mail are all blocked.
      assert.equal((await w.call('thread?id=' + encodeURIComponent(bobMsg.thread_id))).status, 404)
      assert.equal((await w.call('message?id=' + encodeURIComponent(bobMsg.id))).status, 404)
      assert.equal((await w.call('original?id=' + encodeURIComponent(bobMsg.id))).status, 404)
      assert.equal((await w.call(`export.mbox?address=${ADDR_BOB}`)).status, 403)
      const aliceExport = await w.call('export.mbox')
      assert.equal(aliceExport.status, 200)
      assert.match(aliceExport.data, /For Alice only/)
      assert.match(aliceExport.data, /Need support/)
      assert.doesNotMatch(aliceExport.data, /For Bob only|Top secret/)

      // v1/messages, v1/threads, and v1/sync are strictly scoped to Alice's addresses.
      const v1Msgs = await w.call('v1/messages')
      assert.deepEqual(
        v1Msgs.data.items.map((m: { address: string }) => m.address).sort(),
        [ADDR_ALICE, ADDR_SUPPORT],
      )
      assert.equal(
        (await w.call('v1/threads/' + encodeURIComponent(bobMsg.thread_id))).status,
        404,
      )
      const v1Sync = await w.call('v1/sync?cursor=0')
      assert.ok(
        v1Sync.data.changes.every(
          (c: { id: string }) => !c.id.startsWith(ADDR_BOB) && !c.id.startsWith(ADDR_CEO),
        ),
      )

      // 4. Read-only access on support@: Alice can read it, but cannot archive or send from support@.
      assert.equal(
        (await w.call('thread?id=' + encodeURIComponent(supportMsg.thread_id))).status,
        200,
      )
      assert.equal(
        (await w.call('act', { action: 'archive', threads: [supportMsg.thread_id] })).status,
        403,
      )
      assert.equal(
        (await w.call('draft/new', { from: ADDR_SUPPORT, to: 'c@ext.net' })).status,
        403,
      )
      // Default new draft uses Alice's primary address (alice@), not support@ or bob@.
      const newD = await w.call('draft/new', { to: 'p@ext.net', subject: 'Hey' })
      assert.equal(newD.status, 200)
      assert.equal(newD.data.from, ADDR_ALICE)

      // 5. Workspace setting: adminMailboxAccess = 'all' vs 'assigned_only'.
      current = ADMIN
      const allAdminList = await w.call('messages?folder=inbox')
      assert.equal(allAdminList.data.items.length, 4)

      assert.equal(
        (await w.call('workspace/settings', { adminMailboxAccess: 'assigned_only' })).status,
        200,
      )
      // Admin now sees 0 emails until assigned explicitly!
      assert.deepEqual((await w.call('messages?folder=inbox')).data.items, [])
      // Assign CEO mailbox to Admin -> Admin now sees ONLY CEO's mail, not Alice's or Bob's.
      await w.call('address/members', { address: ADDR_CEO, userEmail: ADMIN.email })
      const strictAdminList = await w.call('messages?folder=inbox')
      assert.deepEqual(
        strictAdminList.data.items.map((m: { address: string }) => m.address),
        [ADDR_CEO],
      )
    })
  } finally {
    w.file.close()
  }
})

test('same-domain To/CC/BCC direct internal delivery isolates copies, preserves BCC privacy, and fixes Reply All & cross-mailbox forwarding', async () => {
  const w = await setupTeamWorkspace()
  const members = new Map<string, Actor>([
    [ADMIN.email, ADMIN],
    [ALICE.email, ALICE],
    [BOB.email, BOB],
    [CAROL.email, CAROL],
  ])
  let current: Actor = ADMIN

  try {
    await withTeam(members, () => current, async () => {
      await w.call('address/members', { address: ADDR_ALICE, userEmail: ALICE.email })
      await w.call('address/members', { address: ADDR_SUPPORT, userEmail: ALICE.email })
      await w.call('address/members', { address: ADDR_BOB, userEmail: BOB.email })
      await w.call('address/members', { address: ADDR_CAROL, userEmail: CAROL.email })
      await w.call('address/members', { address: ADDR_SUPPORT, userEmail: CAROL.email })

      // 1. Purely internal email: Alice -> To: bob@, Cc: support@, Bcc: carol@.
      current = ALICE
      const res = await w.call('v1/send', {
        from: ADDR_ALICE,
        to: ADDR_BOB,
        cc: ADDR_SUPPORT,
        bcc: ADDR_CAROL,
        subject: 'Q4 roadmap',
        text: 'Internal plan attached in spirit.',
      })
      assert.equal(res.status, 200)
      // Direct internal delivery skipped external SMTP completely!
      assert.equal(w.sent.length, 0)

      // Bob, Support, and Carol each received their own independent inbox row & thread.
      const bobRows = await w.db.all<{ id: string; thread_id: string; folder: string }>(
        "SELECT id, thread_id, folder FROM messages WHERE address=? AND folder='inbox'",
        ADDR_BOB,
      )
      const supportRows = await w.db.all<{ id: string; thread_id: string; folder: string }>(
        "SELECT id, thread_id, folder FROM messages WHERE address=? AND folder='inbox'",
        ADDR_SUPPORT,
      )
      const carolRows = await w.db.all<{ id: string; thread_id: string; folder: string }>(
        "SELECT id, thread_id, folder FROM messages WHERE address=? AND folder='inbox'",
        ADDR_CAROL,
      )
      assert.equal(bobRows.length, 1)
      assert.equal(supportRows.length, 1)
      assert.equal(carolRows.length, 1)
      assert.notEqual(bobRows[0].thread_id, carolRows[0].thread_id)
      assert.notEqual(bobRows[0].thread_id, supportRows[0].thread_id)

      // BCC privacy: Bob's raw MIME must NOT mention Carol anywhere!
      current = BOB
      const bobRaw = await w.call('original?id=' + encodeURIComponent(bobRows[0].id) + '&view=1')
      assert.equal(bobRaw.status, 200)
      assert.doesNotMatch(bobRaw.data, /carol@acme\.dev/i)
      assert.match(bobRaw.data, /support@acme\.dev/i)

      // Bob archiving his copy does NOT archive Carol's or Support's copy.
      await w.call('act', { action: 'archive', threads: [bobRows[0].thread_id] })
      const [carolAfter] = await w.db.all<{ folder: string }>(
        'SELECT folder FROM messages WHERE id=?',
        carolRows[0].id,
      )
      assert.equal(carolAfter.folder, 'inbox')

      // 2. Reply All in team mode keeps teammates on the same domain (does NOT strip support@!).
      const replyAll = await w.call('draft/new', {
        parent: bobRows[0].id,
        mode: 'replyAll',
      })
      assert.equal(replyAll.status, 200)
      assert.equal(replyAll.data.from, ADDR_BOB)
      assert.equal(replyAll.data.to, ADDR_ALICE)
      assert.equal(replyAll.data.cc, ADDR_SUPPORT)

      // 3. Mixed internal BCC + external To: external SMTP never sees internal BCC, Carol still receives it directly!
      current = ALICE
      const mixed = await w.call('v1/send', {
        from: ADDR_ALICE,
        to: 'outside@client.net',
        bcc: ADDR_CAROL,
        subject: 'External quote',
        text: 'Hello client!',
      })
      assert.equal(mixed.status, 200)
      assert.equal(w.sent.length, 1)
      assert.equal(w.sent[0].to, 'outside@client.net')
      assert.equal(w.sent[0].bcc, undefined)
      const carolExternal = await w.db.all<{ subject: string }>(
        "SELECT subject FROM messages WHERE address=? AND subject='External quote'",
        ADDR_CAROL,
      )
      assert.equal(carolExternal.length, 1)

      // 4. Cross-mailbox forwarding creates a NEW thread under alice@ and never leaks into support@'s thread!
      const fwd = await w.call('draft/new', {
        parent: supportRows[0].id,
        mode: 'forward',
      })
      assert.equal(fwd.status, 200)
      // Alice switches sender from support@ to her personal alice@ before sending.
      await w.call('draft', {
        id: fwd.data.id,
        from: ADDR_ALICE,
        to: ADDR_BOB,
        cc: '',
        bcc: '',
        subject: fwd.data.subject,
        html: fwd.data.html + '<p>Private note for Bob</p>',
        forward: supportRows[0].id,
        version: fwd.data.version,
      })
      assert.equal((await w.call('send', { id: fwd.data.id })).status, 200)
      const [fwdSent] = await w.db.all<{ thread_id: string; address: string }>(
        'SELECT thread_id, address FROM messages WHERE id=?',
        fwd.data.id,
      )
      assert.equal(fwdSent.address, ADDR_ALICE)
      assert.notEqual(
        fwdSent.thread_id,
        supportRows[0].thread_id,
        'cross-mailbox forward must not join the source mailbox thread',
      )
    })
  } finally {
    w.file.close()
  }
})

test('thread assignment enforces mailbox membership, revocation cleans up assignments & scheduled sends, and blocks/push stay scoped', async () => {
  const w = await setupTeamWorkspace()
  const members = new Map<string, Actor>([
    [ADMIN.email, ADMIN],
    [ALICE.email, ALICE],
    [BOB.email, BOB],
    [CAROL.email, CAROL],
  ])
  let current: Actor = ADMIN

  try {
    await w.deliver(
      ADDR_SUPPORT,
      `From: Customer <c@ext.net>\r\nTo: ${ADDR_SUPPORT}\r\nSubject: Ticket 1\r\nMessage-ID: <t1@ext.net>\r\n\r\nHelp`,
    )
    const [ticket] = await w.db.all<{ id: string; thread_id: string }>(
      'SELECT id, thread_id FROM messages WHERE address=?',
      ADDR_SUPPORT,
    )

    await withTeam(members, () => current, async () => {
      // Assign support@ to Alice and Carol; Bob only has bob@.
      await w.call('address/members', { address: ADDR_SUPPORT, userEmail: ALICE.email })
      await w.call('address/members', { address: ADDR_SUPPORT, userEmail: CAROL.email })
      await w.call('address/members', { address: ADDR_ALICE, userEmail: ALICE.email })
      await w.call('address/members', { address: ADDR_BOB, userEmail: BOB.email })

      // 1. Thread assignment: Alice can assign support@ thread to Carol (has access), NOT to Bob (no access) or outsider.
      current = ALICE
      assert.equal(
        (await w.call('act', { action: 'assign', threads: [ticket.thread_id], assignee: CAROL.email })).status,
        200,
      )
      assert.equal(
        (await w.call('act', { action: 'assign', threads: [ticket.thread_id], assignee: BOB.email })).status,
        403,
      )
      assert.equal(
        (await w.call('act', { action: 'assign', threads: [ticket.thread_id], assignee: 'stranger@elsewhere.net' })).status,
        400,
      )

      // 2. Carol schedules a send from support@, then Admin revokes Carol from support@.
      current = CAROL
      const d = await w.call('draft/new', { from: ADDR_SUPPORT, to: 'c@ext.net', subject: 'Later' })
      await w.call('draft', {
        id: d.data.id,
        from: ADDR_SUPPORT,
        to: 'c@ext.net',
        cc: '',
        bcc: '',
        subject: 'Later',
        html: '<p>Follow-up</p>',
        version: d.data.version,
      })
      const sendAt = Date.now() + 60_000
      assert.equal((await w.call('schedule', { id: d.data.id, at: sendAt })).status, 200)

      // Admin removes Carol from support@: her thread assignment is unassigned immediately.
      current = ADMIN
      const removed = await w.call('address/members/remove', {
        address: ADDR_SUPPORT,
        userEmail: CAROL.email,
      })
      assert.equal(removed.status, 200)
      assert.equal(removed.data.removed, true)
      assert.equal(removed.data.unassignedThreads, 1)

      // When the scheduled send becomes due, it MUST fail because Carol lost access to support@!
      await sendDue(w.env, w.db, () => sendAt + 1000)
      assert.equal(w.sent.length, 0)
      const [schedRow] = await w.db.all<{ state: string; error: string }>(
        'SELECT state, error FROM scheduled_sends WHERE draft_id=?',
        d.data.id,
      )
      assert.equal(schedRow.state, 'failed')
      assert.match(schedRow.error, /access/i)

      // 3. Scoped sender blocking: Alice blocking spam@vendor.net only affects alice@, NOT bob@.
      current = ALICE
      assert.equal(
        (await w.call('act', { action: 'block', pattern: 'spam@vendor.net' })).status,
        200,
      )
      await w.deliver(
        ADDR_ALICE,
        `From: Spam <spam@vendor.net>\r\nTo: ${ADDR_ALICE}\r\nSubject: Deal\r\nMessage-ID: <sp1@vendor.net>\r\n\r\nBuy now`,
        'spam@vendor.net',
      )
      await w.deliver(
        ADDR_BOB,
        `From: Spam <spam@vendor.net>\r\nTo: ${ADDR_BOB}\r\nSubject: Deal\r\nMessage-ID: <sp2@vendor.net>\r\n\r\nBuy now`,
        'spam@vendor.net',
      )
      const [aliceSpam] = await w.db.all<{ folder: string }>(
        "SELECT folder FROM messages WHERE address=? AND sender='spam@vendor.net'",
        ADDR_ALICE,
      )
      const [bobSpam] = await w.db.all<{ folder: string }>(
        "SELECT folder FROM messages WHERE address=? AND sender='spam@vendor.net'",
        ADDR_BOB,
      )
      assert.equal(aliceSpam.folder, 'trash')
      assert.equal(bobSpam.folder, 'inbox')

      // 4. Scoped Web Push: mail to alice@ only wakes Alice's push subscription, NOT Bob's!
      const pair = await crypto.subtle.generateKey(
        { name: 'ECDSA', namedCurve: 'P-256' },
        true,
        ['sign', 'verify'],
      )
      const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey)
      const rawPub = new Uint8Array(
        await crypto.subtle.exportKey('raw', pair.publicKey),
      )
      const toB64u = (b: Uint8Array) =>
        btoa(String.fromCharCode(...b))
          .replace(/\+/g, '-')
          .replace(/\//g, '_')
          .replace(/=+$/, '')
      w.env.VAPID_PUBLIC_KEY = toB64u(rawPub)
      w.env.VAPID_PRIVATE_KEY = jwk.d!
      assert.ok(signVapidJwt)
      await w.db.run(
        `INSERT INTO push_subscriptions(id, actor, platform, endpoint, created_at)
         VALUES ('p-alice', ?, 'web', 'https://push.example/alice', 1),
                ('p-bob', ?, 'web', 'https://push.example/bob', 1)`,
        ALICE.email,
        BOB.email,
      )
      const pushed: string[] = []
      const pushRes = await notifyWebPush(
        w.env,
        w.db,
        ADDR_ALICE,
        (async (url: string | URL) => {
          pushed.push(String(url))
          return new Response('', { status: 201 })
        }) as typeof fetch,
      )
      assert.equal(pushRes.sent, 1)
      assert.deepEqual(pushed, ['https://push.example/alice'])

      // 5. Migration helper: migrates existing workspace members across all existing addresses cleanly.
      current = ADMIN
      const mig = await w.call('address/members/migrate', {
        members: [CAROL.email],
        mode: 'existing_addresses',
      })
      assert.equal(mig.status, 200)
      assert.ok(mig.data.granted >= 4)
      current = CAROL
      assert.equal((await w.call('session')).data.addresses.length, 5)
    })
  } finally {
    w.file.close()
  }
})
