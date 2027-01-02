import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ingest } from '../src/server/mail'
import { deleteDraft } from '../src/server/drafts'
import { beforeSend, composeCards, runCommand, runJob } from '../src/server/apps/dispatch'
import { parseManifest } from '../src/server/apps/store'
import { undoActivity } from '../src/server/apps/effects'
import { searchMessages } from '../src/server/search'
import { ownPart } from '../src/own-part'
import type { AppPlaces, Writing } from '../src/apps-model'
import { blank, isCard, promisesFile } from '@powerbox/powerapps/apps/send-check'
import { firstName } from '@powerbox/powerapps/apps/saved-replies'
import { clean } from '@powerbox/powerapps/apps/writing-helper'
import { call, fakeAi, rawMail, seedMailbox, setup } from './apps-harness'

type H = ReturnType<typeof setup>
const ME = 'owner@example.com'
const install = (h: H, template: string, granted: string[], settings = {}) => call(h.rt, 'app/install', { template, granted, settings, mode: 'autopilot' })
const custom = (h: H, code: string, granted: string[] = []) => call(h.rt, 'app/install', { code, granted, mode: 'autopilot' })
const drain = async (h: H) => {
  while (h.jobs.length) await runJob(h.rt, h.jobs.shift()!)
}
const deliver = async (h: H, options: Parameters<typeof rawMail>[0]) => {
  await ingest(h.env, { from: options.from ?? 'hanna@lindmail.example', to: 'hello@example.com', raw: rawMail({ from: 'hanna@lindmail.example', fromName: 'Hanna Lind', ...options }), createdAt: Date.now() - 60_000 }, 'home', h.rt)
  await drain(h)
  const [m] = await h.db.all<{ id: string; thread_id: string }>('SELECT id,thread_id FROM messages ORDER BY rowid DESC LIMIT 1')
  return m
}
const chips = async (h: H, query = '') => (await searchMessages(h.db, { query, folder: 'inbox', page: 0, scope: '' })).items.map((c) => c.chips.map((x) => x.text))
const writing = (over: Partial<Writing> = {}): Writing => ({ id: crypto.randomUUID(), from: 'hello@example.com', to: '', cc: '', bcc: '', subject: '', written: '', selection: '', attachments: [], parent: null, ...over })
const app = (manifest: object, body: string) => `export const manifest = ${JSON.stringify({ name: 'X', description: '', version: '1.0.0', permissions: [], ...manifest })}\nexport default { manifest, ${body} }`

test('an app has one label on a message: the last one, until it’s taken away, undone or runs out', async () => {
  const h = setup()
  try {
    await seedMailbox(h.db)
    await custom(h, app({ id: 'tagger', events: ['command'], chips: true, commands: [{ id: 'say', label: 'Say', context: 'message' }] }, 'onCommand: ({ args }, pb) => pb.chip(args.say, { tone: args.tone, ttl: args.ttl })'))
    const { id } = await deliver(h, { subject: 'Hello' })
    const say = (args: Record<string, string | number>) => runCommand(h.rt, 'tagger', 'say', id, args)
    await say({ say: 'First' })
    assert.equal((await say({ say: 'Second', tone: 'warning' })).outcomes[0].status, 'applied')
    assert.deepEqual(await chips(h), [['Second']])
    assert.deepEqual((await say({ say: 'Second', tone: 'warning' })).outcomes, [], 'saying the same again isn’t logged')

    const [last] = await h.db.all<{ id: number }>('SELECT max(id) id FROM app_activity')
    await undoActivity(h.rt, last.id)
    assert.deepEqual(await chips(h), [['First']], 'undo brings back what it said before')
    await say({ say: '' })
    assert.deepEqual(await chips(h), [[]])
    await say({ say: 'Soon gone', ttl: 60 })
    assert.deepEqual(await chips(h), [['Soon gone']])
    await h.db.run('UPDATE message_chips SET expires_at=1')
    assert.deepEqual(await chips(h), [[]])

    await say({ say: 'Again' })
    await h.db.run('DELETE FROM messages WHERE id=?', id)
    assert.equal((await h.db.all('SELECT 1 FROM message_chips')).length, 0, 'goes with its message')
  } finally {
    h.file.close()
  }
})

test('labels need chips: true, and leave with the app', async () => {
  const h = setup()
  try {
    await seedMailbox(h.db)
    const code = (chips: boolean, id: string) => app({ id, events: ['mail.received'], chips }, 'onMail: (mail, pb) => pb.chip("Hi")')
    await custom(h, code(false, 'quiet-app'))
    await custom(h, code(true, 'loud-app'))
    await deliver(h, { subject: 'Hello' })
    assert.deepEqual((await searchMessages(h.db, { query: '', folder: 'inbox', page: 0, scope: '' })).items[0].chips, [{ app: 'loud-app', text: 'Hi', tone: null }])
    const [blocked] = await h.db.all<{ status: string }>("SELECT status FROM app_activity WHERE app_id='quiet-app'")
    assert.equal(blocked.status, 'blocked')
    await call(h.rt, 'app/remove', { id: 'loud-app' })
    assert.deepEqual(await chips(h), [[]])
  } finally {
    h.file.close()
  }
})

test('“Draft ready” is there while the draft is', async () => {
  const h = setup()
  try {
    await seedMailbox(h.db)
    await custom(h, app({ id: 'drafter', events: ['mail.received'], chips: true, permissions: ['drafts.create'] }, 'onMail: (mail, pb) => pb.draft("Hi there")'), ['drafts.create'])
    await deliver(h, { subject: 'Do you ship?' })
    assert.deepEqual(await chips(h), [['Draft ready']])
    const [draft] = await h.db.all<{ draft_id: string }>('SELECT draft_id FROM app_drafts')
    await deleteDraft(h.env, h.db, ME, draft.draft_id)
    assert.deepEqual(await chips(h), [[]])
  } finally {
    h.file.close()
  }
})

test('Receipts says what’s still to pay in the list, and nothing once it’s paid', async () => {
  const h = setup({ ai: fakeAi(() => ({ buyer: 'reader', kind: 'invoice', purchase: true, receipt: true, vendor: 'Nordpapir', total: 5125, amount: 5125, currency: 'DKK', date: '2026-12-01', due: '2020-01-08', paid: false, number: '88213', description: 'Paper' })) })
  try {
    await seedMailbox(h.db)
    await install(h, 'receipts', ['mail.read', 'mail.organize', 'ai', 'storage'])
    const { id } = await deliver(h, { subject: 'Invoice 88213', text: 'Invoice 88213\nTotal: 5,125.00 DKK\nDue 2020-01-08' })
    const [[said]] = await chips(h)
    assert.match(said ?? '', /^5,125\.00 DKK · overdue since 2020-01-08$/)
    await runCommand(h.rt, 'receipts', 'paid', null, { id })
    assert.deepEqual(await chips(h), [[]])
  } finally {
    h.file.close()
  }
})

test('To-do marks its message in the list until it’s done', async () => {
  const h = setup()
  try {
    await seedMailbox(h.db)
    await install(h, 'to-do', ['storage'])
    const { id } = await deliver(h, { subject: 'Proof' })
    await runCommand(h.rt, 'to-do', 'add-message', id)
    assert.deepEqual(await chips(h), [['To do']])
    const [{ key }] = await h.db.all<{ key: string }>("SELECT key FROM app_storage WHERE app_id='to-do'")
    await runCommand(h.rt, 'to-do', 'check', null, { id: key.slice(2), done: true })
    assert.deepEqual(await chips(h), [[]])
    await runCommand(h.rt, 'to-do', 'check', null, { id: key.slice(2), done: false })
    assert.deepEqual(await chips(h), [['To do']])
    await runCommand(h.rt, 'to-do', 'remove', null, { id: key.slice(2) })
    assert.deepEqual(await chips(h), [[]])
  } finally {
    h.file.close()
  }
})

test('people choose where labels and writing tools show, and only for themselves', async () => {
  const h = setup()
  try {
    await seedMailbox(h.db)
    for (const id of ['receipts', 'saved-replies', 'writing-helper', 'scam-shield']) await install(h, id, ['storage'])
    const start = await call<AppPlaces>(h.rt, 'app/places')
    assert.deepEqual(start.inbox.map((a) => [a.id, a.hidden]), [['receipts', false]])
    assert.deepEqual(start.compose.map((a) => [a.id, a.cards, a.commands.length]), [['saved-replies', true, 0], ['writing-helper', false, 7]])
    await call(h.rt, 'app/places', { id: 'receipts', place: 'inbox', shown: false })
    const mine = await call<AppPlaces>(h.rt, 'app/places', { id: 'saved-replies', place: 'compose', shown: false })
    assert.deepEqual([mine.inbox[0].hidden, mine.compose[0].hidden], [true, true])
    const theirs = await call<AppPlaces>(h.rt, 'app/places', undefined, 'colleague@example.com')
    assert.deepEqual([theirs.inbox[0].hidden, theirs.compose[0].hidden], [false, false])
    assert.equal((await composeCards(h.rt, writing(), ME)).length, 0, 'hidden, it doesn’t run')
    assert.equal((await composeCards(h.rt, writing(), 'colleague@example.com')).length, 1)
  } finally {
    h.file.close()
  }
})

test('a command run on a draft writes only there, within its permissions and addresses', async () => {
  const h = setup()
  try {
    await seedMailbox(h.db)
    const code = app(
      { id: 'writer', events: ['command'], permissions: ['mail.read', 'drafts.create'], commands: [{ id: 'go', label: 'Go', context: 'compose' }, { id: 'msg', label: 'On a message', context: 'message' }] },
      'onCommand: ({ draft }, pb) => [pb.write(JSON.stringify(draft ? [draft.written, draft.selection, draft.to] : null), { replace: "message" }), pb.subject("One\\nline")]',
    )
    await custom(h, code, ['mail.read', 'drafts.create'])
    const draft = writing({ to: 'Ana <ana@portomail.example>, half-typed', written: '<div>Hi Ana,</div><div><br></div><div>Yes.</div><div data-signature="">-- <br>Me</div><div class="gmail_quote">Old</div>', selection: '<div>Yes.</div>' })
    const r = await runCommand(h.rt, 'writer', 'go', null, {}, draft)
    assert.deepEqual(JSON.parse(r.writes!.text!), ['Hi Ana,\n\nYes.', 'Yes.', ['ana@portomail.example']])
    assert.deepEqual([r.writes!.subject, r.writes!.replace], ['One line', 'message'])
    const logged = await h.db.all<{ effect: string }>('SELECT effect FROM app_activity')
    assert.ok(logged.length === 2 && logged.every((l) => !/Yes|Ana/.test(l.effect)), 'the log doesn’t keep what the message says')

    await assert.rejects(runCommand(h.rt, 'writer', 'go', null), { status: 400 })
    const { id } = await deliver(h, { subject: 'Hello' })
    const onMail = await runCommand(h.rt, 'writer', 'msg', id)
    assert.equal(onMail.writes, null)
    assert.ok(onMail.outcomes.every((o) => o.status === 'blocked'))

    await call(h.rt, 'app/update', { id: 'writer', granted: ['drafts.create'] })
    assert.deepEqual(JSON.parse((await runCommand(h.rt, 'writer', 'go', null, {}, draft)).writes!.text!).slice(0, 2), ['', ''], 'the text needs mail.read')
    await call(h.rt, 'app/update', { id: 'writer', granted: ['mail.read'] })
    assert.equal((await runCommand(h.rt, 'writer', 'go', null, {}, draft)).writes, null, 'writing needs drafts.create')
    await call(h.rt, 'app/update', { id: 'writer', addresses: ['other@example.com'] })
    await assert.rejects(runCommand(h.rt, 'writer', 'go', null, {}, draft), { status: 403 })
  } finally {
    h.file.close()
  }
})

test('Writing Helper works on the selection when there is one, and says when there’s nothing to change', async () => {
  let answer = 'Thanks a lot!'
  const ai = fakeAi(() => answer)
  const h = setup({ ai })
  try {
    await seedMailbox(h.db)
    await install(h, 'writing-helper', ['mail.read', 'drafts.create', 'ai'])
    const go = (id: string, over: Partial<Writing>) => runCommand(h.rt, 'writing-helper', id, null, {}, writing(over))
    assert.deepEqual((await go('fix', { written: '<div>Thnaks a lot!</div>' })).writes, { text: 'Thanks a lot!', replace: 'message' })
    const part = await go('shorter', { written: '<div>Hello. Many many thanks to you.</div>', selection: 'Many many thanks to you.' })
    assert.equal(part.writes!.replace, 'selection')
    assert.ok(!ai.calls.at(-1)!.prompt.includes('Hello.'), 'only the selection goes to the model')
    const same = await go('fix', { written: '<div>Thanks a lot!</div>' })
    assert.equal(same.writes, null)
    assert.equal(same.cards[0].title, 'Nothing to fix')
    const calls = ai.calls.length
    assert.deepEqual((await go('fix', {})).outcomes, [])
    assert.equal(ai.calls.length, calls, 'an empty message costs nothing')

    const { id } = await deliver(h, { subject: 'Frames', text: 'Do the prints come framed?' })
    answer = '```\nHi Hanna,\n\nNo, they don’t.\n```'
    const reply = await go('reply', { parent: id, written: 'no' })
    assert.equal(reply.writes!.text, 'Hi Hanna,\n\nNo, they don’t.')
    assert.match(ai.calls.at(-1)!.prompt, /Do the prints come framed\?/)
  } finally {
    h.file.close()
  }
  assert.equal(clean('“Hello there”'), 'Hello there')
  assert.equal(clean('"Yes" and "no"'), '"Yes" and "no"')
})

test('Saved Replies: save what’s written, insert it with their name, change it, remove it', async () => {
  const h = setup()
  try {
    await seedMailbox(h.db)
    await install(h, 'saved-replies', ['mail.read', 'drafts.create', 'storage'])
    const { id } = await deliver(h, { subject: 'Shipping' })
    const run = (command: string, args = {}, over: Partial<Writing> = {}) => runCommand(h.rt, 'saved-replies', command, null, args, writing(over))
    const cards = async (over: Partial<Writing> = {}) => (await composeCards(h.rt, writing(over), ME))[0].cards[0]
    assert.equal((await cards()).ask, undefined, 'nothing to save yet')
    assert.ok((await cards({ written: 'Hi' })).ask)
    await run('save', { text: 'Shipping abroad' }, { written: '<div>Hi {name},</div><div>We ship.</div>' })
    const [item] = (await cards()).list!.items
    const { command, args } = item.actions![0]
    assert.equal((await run(command, args, { parent: id, to: 'hanna@lindmail.example' })).writes!.text, 'Hi Hanna,\nWe ship.')
    assert.equal((await run(command, args, { parent: id, to: 'someone@else.example' })).writes!.text, 'Hi,\nWe ship.', 'someone else isn’t called Hanna')
    await run('save', { text: 'shipping ABROAD' }, { written: 'New text' })
    assert.deepEqual((await cards()).list!.items.map((i) => i.detail), ['New text'])
    await run('remove', args)
    assert.deepEqual((await cards()).list!.items, [])
  } finally {
    h.file.close()
  }
  const from = (name: string | null) => firstName({ to: [], parent: { outgoing: false, from: { name, address: 'a@b.example' } } } as never)
  assert.deepEqual(['Ana Costa', 'Jean-Luc Moreau', 'Nordpapir', 'Lind, Hanna', 'Farbwerk GmbH', 'billing team', null].map(from), ['Ana', 'Jean-Luc', '', '', '', '', ''])
})

test('Follow-up: what you tick while writing decides, without asking a model', async () => {
  const ai = fakeAi(() => ({ expects: true }))
  const h = setup({ ai })
  try {
    await seedMailbox(h.db)
    await install(h, 'follow-up', ['mail.read', 'mail.organize', 'mail.annotate', 'drafts.create', 'ai', 'storage', 'notify'])
    const sent = async (n: number, draftId: string) => {
      const id = 'hello@example.com/sent-' + n
      await h.db.run(
        `INSERT INTO messages(id,address,folder,sender,recipient,subject,body,created_at,thread_id,attachments,delivery) VALUES (?,'hello@example.com','sent','hello@example.com','jonas@client.example','Proof','Here it is.',?,?,'[]','sent')`,
        id,
        Date.now(),
        id,
      )
      await runJob(h.rt, { type: 'mail.sent', messageId: id, draftId })
      return (await h.db.all('SELECT 1 FROM app_storage WHERE key=?', 'wait:' + id)).length === 1
    }
    const tick = async (draft: Writing) => {
      const [group] = await composeCards(h.rt, draft, ME)
      const { check } = group.cards[0].list!.items[0]
      await runCommand(h.rt, 'follow-up', check!.command, null, check!.args, draft)
      return check!.done
    }
    const yes = writing()
    assert.equal(await tick(yes), false)
    assert.equal(await sent(1, yes.id), true)
    assert.equal(ai.calls.length, 0)
    const [chip] = await h.db.all<{ text: string }>('SELECT text FROM message_chips')
    assert.equal(chip.text, 'Waiting for a reply')
    const no = writing()
    await tick(no)
    assert.equal(await tick(no), true, 'ticked, then unticked')
    assert.equal(await sent(2, no.id), false)
    assert.equal(await sent(3, crypto.randomUUID()), true, 'the rest is up to its settings')
    assert.equal(ai.calls.length, 1)
    assert.equal((await h.db.all("SELECT 1 FROM app_storage WHERE key LIKE 'pick:%'")).length, 0)
  } finally {
    h.file.close()
  }
})

test('Send Check stops what looks like a mistake, and nothing else', async () => {
  const h = setup()
  try {
    await seedMailbox(h.db)
    await install(h, 'send-check', ['mail.read'])
    const check = async (html: string, over: object = {}) => {
      const id = crypto.randomUUID()
      await h.db.run('INSERT INTO drafts(id,owner,content,version,updated_at) VALUES (?,?,?,1,1)', id, ME, JSON.stringify({ id, from: 'hello@example.com', to: 'ana@portomail.example', cc: '', bcc: '', subject: 'Proof', html, ...over }))
      return (await beforeSend(h.rt, ME, id)).map((w) => w.message)
    }
    assert.deepEqual(await check('<div>Here’s the plan for Tuesday.</div>'), [])
    assert.match((await check('<div>I’ve attached the proof.</div>'))[0], /nothing is attached/)
    assert.deepEqual(await check('<div>Thanks!</div><div class="gmail_quote">I have attached the invoice. Meet on [date].</div>'), [], 'what’s quoted is theirs')
    const several = await check('<div>See you on [date].</div>', { to: 'tom@gmial.com', subject: '' })
    assert.equal(several.length, 3)
    assert.match(several[1], /tom@gmail\.com/)
    assert.match((await check('<div>Card: 4242 4242 4242 4242</div>'))[0], /card number/)
  } finally {
    h.file.close()
  }
  for (const yes of ['Please find attached the file.', 'Anbei die Rechnung.', 'Vedhæftet finder du faktura.', 'As per your request, I’ve attached it.']) assert.ok(promisesFile(yes), yes)
  for (const no of ['Your attachment didn’t open.', 'I got the file you attached.', 'It works without attachments.', 'See you soon.']) assert.ok(!promisesFile(no), no)
  assert.deepEqual(['at [time]', 'Hi {name}', 'costs XXX euro', 'see [1]', 'he said [sic]', 'size XXL', '[docs](https://x.example)'].map((t) => blank(t)), ['[time]', '{name}', 'XXX', null, null, null, null])
  assert.equal(blank('[support] Order', true), null)
  assert.ok(isCard('4242424242424242') && !isCard('4242424242424241') && !isCard('1234567890123'))
})

test('what the writer typed ends at the signature or the quote', () => {
  assert.equal(ownPart('<div>Hi</div>'), '<div>Hi</div>')
  assert.equal(ownPart('<div>Hi</div><div data-signature="">-- <br>Me</div>'), '<div>Hi</div>')
  assert.equal(ownPart('<div>Hi</div><div><br></div><div class="gmail_quote"><div class="gmail_attr">On</div></div>'), '<div>Hi</div><div><br></div>')
  assert.equal(ownPart('<div data-signature="">x</div>'), '')
  assert.equal(ownPart('<div>about data-signature</div>'), '<div>about data-signature</div>')
})

test('compose commands say what they need', () => {
  const base = { id: 'x-app', name: 'X', events: ['command'], permissions: [] }
  assert.equal(parseManifest({ ...base, commands: [{ id: 'a', label: 'A', context: 'compose', needs: 'text' }] }).commands![0].needs, 'text')
  assert.throws(() => parseManifest({ ...base, commands: [{ id: 'a', label: 'A', context: 'compose', needs: 'luck' }] }))
})
