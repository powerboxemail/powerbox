import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ingest } from '../src/server/mail'
import { runCommand, runJob, widgetCards } from '../src/server/apps/dispatch'
import { parseManifest } from '../src/server/apps/store'
import type { AppPlaces } from '../src/apps-model'
import { parseFloats, placeAt, stack } from '../src/ui/float-store'
import { perMonth } from '@powerbox/powerapps/apps/receipts'
import { call, rawMail, seedMailbox, setup } from './apps-harness'

type H = ReturnType<typeof setup>
const install = (h: H, template: string, granted: string[]) => call(h.rt, 'app/install', { template, granted, mode: 'autopilot' })
const items = async (h: H, app: string, widget: string) => (await widgetCards(h.rt, app, widget)).cards[0].list!.items

test('Home holds the widgets each person puts there, in their order and size', async () => {
  const h = setup()
  try {
    await seedMailbox(h.db)
    await install(h, 'to-do', ['storage'])
    await install(h, 'receipts', ['storage'])
    const start = await call<AppPlaces>(h.rt, 'app/places')
    assert.deepEqual(start.home, [], 'nothing is on Home until it’s put there')
    assert.deepEqual(start.widgets.map((w) => w.app + '/' + w.id).sort(), ['receipts/due', 'receipts/spent', 'to-do/list'])

    await call(h.rt, 'app/on-home', { id: 'receipts', widget: 'due', shown: true })
    await call(h.rt, 'app/on-home', { id: 'to-do', widget: 'list', shown: true })
    await call(h.rt, 'app/on-home', { id: 'to-do', widget: 'list', shown: true })
    const both = await call<AppPlaces>(h.rt, 'app/places')
    assert.deepEqual(both.home.map((w) => w.app), ['receipts', 'to-do'], 'adding twice changes nothing')
    assert.deepEqual((await call<AppPlaces>(h.rt, 'app/places', undefined, 'colleague@example.com')).home, [])

    // One that isn't there isn't added by arranging: another tab may have removed it.
    const arranged = await call<AppPlaces>(h.rt, 'app/arrange', {
      items: [
        { app: 'to-do', widget: 'list', size: 'wide' },
        { app: 'receipts', widget: 'spent', size: 'small' },
        { app: 'receipts', widget: 'due', size: 'small' },
      ],
    })
    assert.deepEqual(arranged.home, [
      { app: 'to-do', widget: 'list', size: 'wide' },
      { app: 'receipts', widget: 'due', size: 'small' },
    ])

    await call(h.rt, 'app/update', { id: 'to-do', mode: 'off' })
    assert.deepEqual((await call<AppPlaces>(h.rt, 'app/places')).home.map((w) => w.app), ['receipts'])
    await assert.rejects(widgetCards(h.rt, 'to-do', 'list'), { status: 409 })
    await call(h.rt, 'app/update', { id: 'to-do', mode: 'autopilot' })
    assert.deepEqual((await call<AppPlaces>(h.rt, 'app/places')).home.map((w) => w.app), ['to-do', 'receipts'], 'back where it was')

    await call(h.rt, 'app/on-home', { id: 'receipts', widget: 'due', shown: false })
    await call(h.rt, 'app/remove', { id: 'to-do' })
    assert.equal((await h.db.all('SELECT 1 FROM app_widgets')).length, 0)
    await assert.rejects(call(h.rt, 'app/on-home', { id: 'receipts', widget: 'nope', shown: true }), { status: 404 })
    await assert.rejects(widgetCards(h.rt, 'receipts', 'nope'), { status: 404 })
  } finally {
    h.file.close()
  }
})

test('To-do: add by typing or from a message, tick, untick, remove and clear', async () => {
  const h = setup()
  try {
    await seedMailbox(h.db)
    await install(h, 'to-do', ['storage'])
    const run = (command: string, args = {}, message: string | null = null) => runCommand(h.rt, 'to-do', command, message, args)
    const badge = async () => (await h.db.all<{ badge: number }>("SELECT badge FROM apps WHERE id='to-do'"))[0].badge
    await run('add', { text: '  Pack the Lisbon order ' })
    await run('add', { text: '   ' })
    assert.deepEqual((await items(h, 'to-do', 'list')).map((i) => i.title), ['Pack the Lisbon order'])

    await ingest(h.env, { from: 'jonas@client.example', to: 'hello@example.com', raw: rawMail({ subject: 'Re: Proof for the bags', from: 'jonas@client.example', fromName: 'Jonas Berg' }), createdAt: Date.now() - 60_000 }, 'home', h.rt)
    while (h.jobs.length) await runJob(h.rt, h.jobs.shift()!)
    const [{ id }] = await h.db.all<{ id: string }>('SELECT id FROM messages')
    assert.equal((await run('add-message', {}, id)).cards[0].tone, 'success')
    assert.match((await run('add-message', {}, id)).cards[0].title, /already/)
    const two = await widgetCards(h.rt, 'to-do', 'list')
    const [first, mail] = two.cards[0].list!.items
    assert.deepEqual([mail.title, mail.detail], ['Proof for the bags', 'Jonas Berg'])
    assert.ok(two.links[id], 'the line leads to its message')
    assert.equal(await badge(), 2)

    await run(first.check!.command, first.check!.args)
    assert.equal(await badge(), 1)
    const ticked = (await items(h, 'to-do', 'list')).find((i) => i.title.startsWith('Pack'))!
    assert.equal(ticked.check!.done, true)
    await run(ticked.check!.command, ticked.check!.args)
    assert.equal(await badge(), 2, 'unticked again')
    await run(first.check!.command, first.check!.args)
    await run('clear')
    assert.deepEqual((await items(h, 'to-do', 'list')).map((i) => i.title), ['Proof for the bags'])
    await run('remove', { id: mail.check!.args!.id })
    assert.deepEqual(await items(h, 'to-do', 'list'), [])
    assert.equal(await badge(), 0)
  } finally {
    h.file.close()
  }
})

test('Money due lists what’s owed, soonest first, and Paid takes it off', async () => {
  const h = setup()
  try {
    await seedMailbox(h.db)
    await install(h, 'receipts', ['storage'])
    const invoice = (id: string, due: string | null) => ({ kind: 'invoice', vendor: id, amount: 100, currency: 'EUR', date: '2020-01-01', due, paid: false, description: '', messageId: id })
    for (const v of [invoice('later', '2099-01-01'), invoice('someday', null), invoice('late', '2020-01-20')])
      await h.db.run("INSERT INTO app_storage(app_id,key,value,updated_at) VALUES ('receipts',?,?,1)", 'r:' + v.messageId, JSON.stringify(v))
    const due = await items(h, 'receipts', 'due')
    assert.deepEqual(due.map((i) => [i.title, i.tag?.label]), [['late', 'Overdue'], ['later', undefined], ['someday', undefined]])
    const [paid] = due[0].actions!
    await runCommand(h.rt, 'receipts', paid.command, null, paid.args)
    assert.deepEqual((await items(h, 'receipts', 'due')).map((i) => i.title), ['later', 'someday'])
  } finally {
    h.file.close()
  }
})

test('Spent per month charts one currency, never below zero, and names the ones left out', () => {
  const pb = { local: () => ({ month: '2026-02' }) } as never
  const item = (date: string, amount: number, currency = 'EUR') => ({ date, amount, currency, vendor: 'x', description: '', messageId: date + amount })
  const card = perMonth([item('2026-02-03', 10), item('2026-02-04', 5.5), item('2025-12-01', -40), item('2025-09-30', 7), item('2025-08-31', 999), item('2026-01-01', 1000, 'USD')], pb)
  assert.deepEqual(card.bars!.map((b) => [b.label, b.value]), [['Sep', 7], ['Oct', 0], ['Nov', 0], ['Dec', 0], ['Jan', 0], ['Feb', 15.5]])
  assert.equal(card.bars![3].text, '-40.00 EUR')
  assert.equal(card.stats![0].hint, 'Not counting USD')
  assert.equal(perMonth([], pb).bars, undefined)
})

test('an app’s widgets and its widget event come together', () => {
  const base = { id: 'x-app', name: 'X', events: ['widget'], permissions: [] }
  assert.equal(parseManifest({ ...base, widgets: [{ id: 'one', title: 'One' }] }).widgets!.length, 1)
  assert.throws(() => parseManifest(base), /widget/)
  assert.throws(() => parseManifest({ ...base, events: ['home'], widgets: [{ id: 'one', title: 'One' }] }), /widget/)
  assert.throws(() => parseManifest({ ...base, widgets: [{ id: 'one', title: 'One' }, { id: 'one', title: 'Two' }] }), /same id/)
})

test('floating widgets on one edge make room for each other', () => {
  const area = { top: 100, bottom: 900 }
  const box = (key: string, y: number, height = 200, side: 'left' | 'right' = 'right') => ({ key, y, height, side })
  assert.deepEqual(stack([box('a', 1)], area), { a: 700 })
  assert.deepEqual(stack([box('a', 1), box('b', 1)], area), { a: 488, b: 700 }, 'the newest is at the bottom')
  assert.deepEqual(stack([box('a', 0), box('b', 0.5), box('c', 0, 200, 'left')], area), { a: 100, b: 400, c: 100 }, 'nothing moves without need')
  const full = stack([box('a', 0, 380), box('b', 0.5, 380), box('c', 1, 380)], area)
  assert.ok(Object.values(full).every((top) => top >= 100 && top <= 520), 'all stay on screen')
  assert.equal(placeAt(700, 200, area), 1)
  assert.equal(placeAt(-50, 200, area), 0)
  assert.equal(placeAt(300, 900, area), 0)
})

test('what the browser remembers about floating widgets is checked', () => {
  assert.deepEqual(parseFloats('nonsense'), [])
  assert.deepEqual(parseFloats('{"a":1}'), [])
  const ok = { app: 'to-do', widget: 'list', side: 'left', y: 4, min: 1 }
  assert.deepEqual(parseFloats(JSON.stringify([null, ok, { app: 'x' }])), [{ app: 'to-do', widget: 'list', side: 'left', y: 1, min: true }])
  assert.equal(parseFloats(JSON.stringify([ok, ok, ok, ok])).length, 3)
})
