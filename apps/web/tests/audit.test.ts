import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setup } from './apps-harness'
import {
  auditActors,
  auditCsv,
  auditedSignIn,
  csvField,
  listAudit,
  pruneAudit,
  recordAudit,
  recordSignIn,
  withOrigin,
  type AuditEntry,
} from '../src/server/audit'

const web = (actor: string) => ({ actor, via: 'web' as const })
const DAY = 86_400_000

test('audit entries page, filter and search, newest first', async () => {
  const { db } = setup()
  for (let i = 0; i < 7; i++)
    await recordAudit(
      db,
      web(i % 2 ? 'ana@acme.example' : 'Ben@acme.example'),
      {
        category: i < 3 ? 'domains' : 'team',
        action: i < 3 ? 'domain.connect' : 'member.invite',
        target: `item_${i}`,
        status: i === 6 ? 'denied' : 'ok',
      },
      1000 + i,
    )
  const first = await listAudit(db, { limit: 3 })
  assert.deepEqual(
    first.items.map((e) => e.target),
    ['item_6', 'item_5', 'item_4'],
  )
  const second = await listAudit(db, { limit: 3, before: first.next! })
  assert.deepEqual(
    second.items.map((e) => e.target),
    ['item_3', 'item_2', 'item_1'],
  )
  const last = await listAudit(db, { limit: 3, before: second.next! })
  assert.equal(last.items.length, 1)
  assert.equal(last.next, null)
  const count = async (query: Parameters<typeof listAudit>[1]) =>
    (await listAudit(db, query)).items.length
  assert.equal(await count({ category: 'domains' }), 3)
  assert.equal(await count({ status: 'denied' }), 1)
  assert.equal(await count({ actor: 'BEN@acme.example' }), 4)
  assert.equal(await count({ from: 1002, to: 1004 }), 2)
  assert.equal(await count({ q: 'ANA invite' }), 2)
  // % and _ are ordinary characters in a search.
  assert.equal(await count({ q: '%' }), 0)
  assert.equal(await count({ q: 'item_3' }), 1)
  assert.deepEqual(await auditActors(db), [
    'ana@acme.example',
    'Ben@acme.example',
  ])
})

test('entries keep where they came from, and drop control characters', async () => {
  const { db } = setup()
  const request = new Request('https://powerbox.example/api/x', {
    headers: { 'cf-connecting-ip': '203.0.113.7', 'user-agent': 'Browser/1' },
  })
  await withOrigin(request, () =>
    recordAudit(db, web('ana@acme.example'), {
      category: 'mail',
      action: 'mail.send',
      target: 'a@b.example\r\nforged,line\u001b[31m',
    }),
  )
  const [entry] = (await listAudit(db, {})).items
  assert.equal(entry.ip, '203.0.113.7')
  assert.equal(entry.agent, 'Browser/1')
  assert.equal(entry.target, 'a@b.example forged,line [31m')
})

test('the log can’t be edited, and only entries past a year can go', async () => {
  const { db } = setup()
  const now = Date.now()
  const entry: AuditEntry = { category: 'data', action: 'mail.export' }
  await recordAudit(db, web('old@acme.example'), entry, now - 400 * DAY)
  await recordAudit(db, web('new@acme.example'), entry, now - 300 * DAY)
  await assert.rejects(() => db.run("UPDATE audit_events SET actor='x'"))
  await assert.rejects(() => db.run('DELETE FROM audit_events'))
  await pruneAudit(db, now)
  assert.deepEqual(
    (await listAudit(db, {})).items.map((e) => e.actor),
    ['new@acme.example'],
  )
})

test('an audit entry that can’t be written doesn’t fail the request', async () => {
  const broken = {
    all: async () => {
      throw new Error('down')
    },
    run: async () => {
      throw new Error('down')
    },
  }
  await recordAudit(broken, web('a@b.example'), {
    category: 'data',
    action: 'mail.export',
  })
  await recordSignIn(broken, 'a@b.example', {
    category: 'sign-in',
    action: 'sign-in',
    status: 'denied',
  })
})

test('sign-ins are recorded with who tried, and failures are capped', async () => {
  const { db } = setup()
  const post = (path: string, body: object) =>
    new Request('https://powerbox.example' + path, {
      method: 'POST',
      headers: { 'cf-connecting-ip': '203.0.113.9' },
      body: JSON.stringify(body),
    })
  const attempt = (path: string, body: object, status: number, who = '') => {
    const request = post(path, body)
    return withOrigin(request, () =>
      auditedSignIn(
        request,
        async () => who || null,
        async () => new Response(null, { status }),
        (actor, entry) => recordSignIn(db, actor, entry),
      ),
    )
  }
  await attempt(
    '/api/auth/sign-in/email',
    { email: 'Ana@Acme.example', password: 'hunter2hunter2' },
    200,
  )
  await attempt('/api/auth/sign-out', {}, 200, 'ana@acme.example')
  // No session: nobody signed out.
  await attempt('/api/auth/sign-out', {}, 200)
  await attempt('/api/auth/get-session', {}, 200)
  for (let i = 0; i < 40; i++)
    await attempt(
      '/api/auth/sign-in/email',
      { email: 'x@y.example', password: 'guess' },
      401,
    )
  const { items } = await listAudit(db, { limit: 100 })
  assert.equal(items.filter((e) => e.status === 'denied').length, 20)
  assert.deepEqual(
    items.filter((e) => e.status === 'ok').map((e) => [e.action, e.actor]),
    [
      ['sign-out', 'ana@acme.example'],
      ['sign-in', 'ana@acme.example'],
    ],
  )
  assert.ok(!JSON.stringify(items).includes('hunter2'))
  // Made-up addresses don't fill the list of people.
  assert.deepEqual(await auditActors(db), ['ana@acme.example'])
})

test('the CSV has every matching entry and no live formulas', async () => {
  const { db } = setup()
  for (let i = 0; i < 1203; i++)
    await recordAudit(db, web('ana@acme.example'), {
      category: 'data',
      action: 'mail.export',
      target: i === 0 ? '=HYPERLINK("https://evil.example")' : 'n' + i,
    })
  const csv = await new Response(auditCsv(db, {})).text()
  const lines = csv.trim().split('\r\n')
  assert.equal(lines.length, 1204)
  assert.match(lines[0], /time,person,via/)
  assert.ok(csv.includes(`"'=HYPERLINK(""https://evil.example"")"`))
  assert.equal(csvField('a,b'), '"a,b"')
  assert.equal(csvField('-1'), "'-1")
  assert.equal(csvField(null), '')
})
