import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ingest } from '../src/server/mail'
import { homeCards, panelCards, runCommand, runJob } from '../src/server/apps/dispatch'
import type { AppPlaces, PanelGroup, ReplayItem } from '../src/apps-model'
import { byUrgency, isQuiet } from '../src/ui/app-panel'
import { call, fakeAi, rawMail, seedMailbox, setup } from './apps-harness'

type H = ReturnType<typeof setup>
let clock = 0
const deliver = async (h: H, raw: Uint8Array, from = 'customer@client.example') => {
  await ingest(h.env, { from, to: 'hello@example.com', raw, createdAt: Date.now() - 60_000 + ++clock }, 'home', h.rt)
  while (h.jobs.length) await runJob(h.rt, h.jobs.shift()!)
}
const idOf = async (h: H, subject: string) => (await h.db.all<{ id: string }>('SELECT id FROM messages WHERE subject=?', subject))[0].id
const app = (id: string, events: string[], body: string, extra = '') =>
  `export const manifest = { id: '${id}', name: '${id}', version: '1.0.0', events: ${JSON.stringify(events)}, permissions: ['storage'], ${extra} }
export default { manifest, ${body} }`

test('each person arranges their own apps; nothing is in the sidebar until it’s put there', async () => {
  const h = setup()
  try {
    await seedMailbox(h.db)
    const both = app('both', ['panel', 'home'], `onPanel: (m, pb) => pb.card({ title: 'Hi' }), onHome: (pb) => pb.card({ title: 'Page' })`)
    await call(h.rt, 'app/install', { code: both, granted: [], mode: 'autopilot' })
    await call(h.rt, 'app/install', { template: 'people', granted: ['mail.search'], mode: 'autopilot' })
    const start = await call<AppPlaces>(h.rt, 'app/places')
    assert.deepEqual(start.sidebar, [])
    assert.deepEqual(start.side.map((a) => a.id + a.hidden).sort(), ['bothfalse', 'peoplefalse'])

    await call(h.rt, 'app/places', { id: 'both', place: 'sidebar', shown: true })
    // People has no page of its own, so there is nothing to put there.
    await call(h.rt, 'app/places', { id: 'people', place: 'sidebar', shown: true })
    await call(h.rt, 'app/places', { id: 'both', place: 'side', shown: false })
    const mine = await call<AppPlaces>(h.rt, 'app/places')
    assert.deepEqual(mine.sidebar.map((a) => a.id), ['both'])
    assert.equal(mine.side.find((a) => a.id === 'both')?.hidden, true)
    const theirs = await call<AppPlaces>(h.rt, 'app/places', undefined, 'colleague@example.com')
    assert.deepEqual(theirs.sidebar, [])
    assert.ok(theirs.side.every((a) => !a.hidden), 'one person’s choice doesn’t change another’s')

    await deliver(h, rawMail({ subject: 'Hello' }))
    const id = await idOf(h, 'Hello')
    assert.ok(!(await panelCards(h.rt, id, 'owner@example.com')).some((g) => g.app === 'both'))
    assert.ok((await panelCards(h.rt, id, 'Colleague@example.com')).some((g) => g.app === 'both'))

    await call(h.rt, 'app/update', { id: 'both', mode: 'off' })
    assert.deepEqual((await call<AppPlaces>(h.rt, 'app/places')).sidebar, [], 'an app that’s off isn’t shown')
    await call(h.rt, 'app/remove', { id: 'both' })
    assert.equal((await h.db.all("SELECT 1 FROM app_places WHERE app_id='both'")).length, 0)
    await assert.rejects(call(h.rt, 'app/places', { id: 'both', place: 'sidebar', shown: true }), { status: 404 })
  } finally {
    h.file.close()
  }
})

test('Receipts counts what’s to pay in the sidebar, and marks it paid from beside the message', async () => {
  const h = setup({
    ai: fakeAi(() => ({ buyer: 'reader', kind: 'invoice', vendor: 'Fjord Print AS', amount: 1240.5, currency: 'EUR', date: '2020-01-01', due: '2020-01-20', number: 'INV-204', paid: false, description: 'Paper' })),
  })
  try {
    await seedMailbox(h.db)
    await call(h.rt, 'app/install', { template: 'receipts', mode: 'autopilot', granted: ['mail.read', 'mail.organize', 'mail.post', 'ai', 'storage', 'notify'] })
    await call(h.rt, 'app/places', { id: 'receipts', place: 'sidebar', shown: true })
    await deliver(h, rawMail({ subject: 'Invoice INV-204', text: 'Total: 1.240,50 EUR' }))
    const badge = async () => (({ badge, tone }) => ({ badge, tone }))((await call<AppPlaces>(h.rt, 'app/places')).sidebar[0])
    assert.deepEqual(await badge(), { badge: 1, tone: 'danger' }, 'overdue')
    const id = await idOf(h, 'Invoice INV-204')
    const [group] = await panelCards(h.rt, id)
    assert.match(group.cards[0].title, /overdue/)
    const [pay] = group.cards[0].actions!
    await runCommand(h.rt, 'receipts', pay.command, id, pay.args)
    assert.deepEqual(await badge(), { badge: 0, tone: null })
    const [after] = await panelCards(h.rt, id)
    assert.match(after.cards[0].title, /paid/, 'not the card from before, which was kept for ten minutes')
    assert.equal(after.cards[0].actions, undefined)
  } finally {
    h.file.close()
  }
})

test('a badge isn’t set in Test only, and a page can correct it', async () => {
  const h = setup()
  try {
    const code = app('counter', ['command', 'home'], `onCommand: (c, pb) => pb.badge(3, 'warning'), onHome: (pb) => [pb.badge(0), pb.card({ title: 'Seen' })]`, `commands: [{ id: 'go', label: 'Go', context: 'global' }]`)
    await call(h.rt, 'app/install', { code, granted: [], mode: 'dry-run' })
    await call(h.rt, 'app/places', { id: 'counter', place: 'sidebar', shown: true })
    const badge = async () => (await call<AppPlaces>(h.rt, 'app/places')).sidebar[0].badge
    await runCommand(h.rt, 'counter', 'go', null)
    assert.equal(await badge(), 0)
    await call(h.rt, 'app/update', { id: 'counter', mode: 'autopilot' })
    await runCommand(h.rt, 'counter', 'go', null)
    assert.equal(await badge(), 3)
    await homeCards(h.rt, 'counter')
    assert.equal(await badge(), 0)
  } finally {
    h.file.close()
  }
})

test('Follow-up: remind, put off and stop from beside the message', async () => {
  const h = setup()
  try {
    await seedMailbox(h.db)
    await call(h.rt, 'app/install', { template: 'follow-up', mode: 'autopilot', settings: { track: 'picked' }, granted: ['mail.read', 'mail.organize', 'mail.annotate', 'storage', 'notify'] })
    await h.db.run("INSERT INTO messages(id,address,folder,sender,recipient,subject,body,created_at,thread_id,internet_id) VALUES ('s1','hello@example.com','sent','hello@example.com','ana@client.example','Quote','Can you confirm?',?,'s1','<s1@example.com>')", Date.now())
    const card = async () => (await panelCards(h.rt, 's1'))[0]?.cards[0]
    const press = async (label: string) => {
      const a = (await card()).actions!.find((x) => x.label === label)!
      await runCommand(h.rt, 'follow-up', a.command, 's1', a.args)
    }
    assert.equal((await card()).quiet, true)
    await press('Remind me if nobody replies')
    assert.equal((await card()).title, 'Waiting for a reply')
    await h.db.run("UPDATE app_storage SET value=json_set(value,'$.reminded',json('true')) WHERE app_id='follow-up'")
    await h.db.run('DELETE FROM app_panel_cache')
    assert.equal((await card()).tone, 'warning')
    await press('Later')
    assert.equal((await card()).title, 'Waiting for a reply')
    await press('Stop waiting')
    assert.equal((await card()).quiet, true)
  } finally {
    h.file.close()
  }
})

test('People knows who you talk to, only for that exact address, and skips automatic mail', async () => {
  const h = setup()
  try {
    await seedMailbox(h.db)
    await call(h.rt, 'app/install', { template: 'people', mode: 'autopilot', granted: ['mail.search'] })
    await deliver(h, rawMail({ from: 'ana@client.example', fromName: 'Ana Costa', subject: 'First' }), 'ana@client.example')
    const people = async (subject: string) => (await panelCards(h.rt, await idOf(h, subject))).find((g) => g.app === 'people')
    assert.match((await people('First'))!.cards[0].body!, /haven’t been in touch/)
    await h.db.run('DELETE FROM app_panel_cache')
    await deliver(h, rawMail({ from: 'ana@client.example.org', fromName: 'Ana Costa', subject: 'Someone else' }), 'ana@client.example.org')
    await deliver(h, rawMail({ from: 'ana@client.example', fromName: 'Ana Costa', subject: 'Second' }), 'ana@client.example')
    const group = (await people('Second'))!
    const [card] = group.cards
    assert.equal(card.title, 'Ana Costa')
    assert.equal(card.fields!.find((f) => f.label === 'Messages')!.value, '2 from them, 0 from you')
    assert.deepEqual(card.table!.rows.map((r) => r.cells.subject), ['First'])
    assert.ok(group.links[card.table!.rows[0].messageId!], 'the row opens the conversation')
    await deliver(h, rawMail({ from: 'news@shop.example', subject: 'Sale', headers: { Precedence: 'bulk' } }), 'news@shop.example')
    assert.equal(await people('Sale'), undefined)
  } finally {
    h.file.close()
  }
})

test('an app can be tried on real mail before it’s installed', async () => {
  const h = setup()
  try {
    await seedMailbox(h.db)
    await deliver(h, rawMail({ subject: 'Your verification code', text: 'Your sign-in code is 482913.' }))
    const { items } = await call<{ items: ReplayItem[] }>(h.rt, 'app/replay', { template: 'sign-in-codes', limit: 10 })
    assert.ok(items[0].outcomes.some((o) => o.type === 'label' && o.status === 'dry-run'))
    const without = await call<{ items: ReplayItem[] }>(h.rt, 'app/replay', { template: 'sign-in-codes', granted: [], limit: 10 })
    assert.ok(without.items[0].outcomes.every((o) => o.status === 'blocked'), 'with the permissions being chosen')
    for (const table of ['apps', 'message_labels', 'app_activity', 'app_storage']) assert.equal((await h.db.all(`SELECT 1 FROM ${table}`)).length, 0, table)
    await assert.rejects(call(h.rt, 'app/replay', { template: 'nope' }), { status: 404 })
  } finally {
    h.file.close()
  }
})

test('beside a message, warnings come first and quiet cards last', () => {
  const group = (name: string, cards: PanelGroup['cards'], error: string | null = null): PanelGroup => ({ app: name, name, icon: null, gate: false, cards, error })
  const order = byUrgency([
    group('Quiet', [{ title: 'Fine', tone: 'success', quiet: true }]),
    group('People', [{ title: 'Ana' }]),
    group('Broken', [], 'It stopped'),
    group('Shield', [{ title: 'Fine', quiet: true }, { title: 'Scam', tone: 'danger' }]),
  ])
  assert.deepEqual(order.map((g) => g.name), ['Shield', 'Broken', 'People', 'Quiet'])
  assert.deepEqual(order.map(isQuiet), [false, false, false, true])
})
