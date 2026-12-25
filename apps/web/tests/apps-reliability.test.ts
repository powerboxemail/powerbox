import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ingest } from '../src/server/mail'
import { dueSchedules, homeCards, runCommand, runJob } from '../src/server/apps/dispatch'
import { applyEffects } from '../src/server/apps/effects'
import { HostApi } from '../src/server/apps/host'
import { chat, detailOf, plainText } from '../src/server/apps/ai'
import { searchKnowledge } from '../src/server/apps/knowledge'
import { appChange } from '../src/server/apps/routes'
import { appRow, specOf } from '../src/server/apps/store'
import { registrable } from '../src/server/apps/events'
import type { AppSummary } from '../src/apps-model'
import { call, fakeAi, rawMail, seedMailbox, setup } from './apps-harness'
import { mismatch } from '@powerbox/powerapps/runtime'

type H = ReturnType<typeof setup>
let clock = 0
const deliver = (h: H, raw: Uint8Array, from = 'customer@client.example', to = 'hello@example.com') =>
  ingest(h.env, { from, to, raw, createdAt: Date.now() - 60_000 + ++clock }, 'home', h.rt)
const drain = async (h: H) => {
  while (h.jobs.length) await runJob(h.rt, h.jobs.shift()!)
}
const install = (h: H, code: string, granted: string[], mode = 'autopilot') => call(h.rt, 'app/install', { code, granted, mode })
const all = async <T>(h: H, sql: string, ...args: (string | number)[]) => (await h.db.all<T>(sql, ...args)).map((row) => ({ ...row }))
const busyAi = (fail: () => boolean, answer: string | object = 'Fine') => {
  const ai = fakeAi(() => {
    if (fail()) throw new Error('3040: Capacity temporarily exceeded')
    return answer
  })
  return ai
}
const AI_LABELER = `export const manifest = { id: 'labeler', name: 'Labeler', version: '1.0.0', events: ['mail.received'], permissions: ['mail.read','mail.organize','ai'] }
export default { manifest, async onMail(mail, pb) { const t = await pb.ai.text(mail.subject, { timeoutMs: 1000 }); return pb.label(t) } }`

test('work that meets a busy model waits, is tried again, and never switches the app off', async () => {
  let down = true
  const h = setup({ ai: busyAi(() => down) })
  try {
    await seedMailbox(h.db)
    await install(h, AI_LABELER, ['mail.read', 'mail.organize', 'ai'])
    await deliver(h, rawMail({ subject: 'One' }))
    await drain(h)
    const [work] = await all<{ state: string; attempts: number; at: number }>(h, 'SELECT state,attempts,at FROM app_work')
    assert.equal(work.state, 'waiting')
    assert.ok(work.at > Date.now())
    const [app] = await all<{ failures: number; mode: string }>(h, 'SELECT failures,mode FROM apps')
    assert.deepEqual(app, { failures: 0, mode: 'autopilot' }, 'an outage isn’t the app’s failure')

    // Not due yet, so nothing happens; once due, it runs again and lands.
    await dueSchedules(h.rt)
    assert.equal(h.jobs.length, 0)
    down = false
    await h.db.run('UPDATE app_work SET at=1')
    await dueSchedules(h.rt)
    assert.equal(h.jobs.length, 1)
    await drain(h)
    assert.deepEqual(await all(h, 'SELECT label FROM message_labels'), [{ label: 'Fine' }])
    assert.deepEqual(await all(h, 'SELECT state,attempts FROM app_work'), [{ state: 'done', attempts: 2 }])
  } finally {
    h.file.close()
  }
})

test('the queue delivering a job twice runs the app once', async () => {
  const ai = fakeAi(() => 'Fine')
  const h = setup({ ai })
  try {
    await seedMailbox(h.db)
    await install(h, AI_LABELER, ['mail.read', 'mail.organize', 'ai'])
    await deliver(h, rawMail({ subject: 'Once' }))
    const job = h.jobs.shift()!
    await Promise.all([runJob(h.rt, job), runJob(h.rt, job)])
    await runJob(h.rt, job)
    assert.equal(ai.calls.length, 1)
  } finally {
    h.file.close()
  }
})

test('out of AI calls: mail waits until tomorrow, the owner hears once, the app stays on', async () => {
  const h = setup({ ai: fakeAi(() => 'Fine') })
  try {
    await seedMailbox(h.db)
    await install(h, AI_LABELER, ['mail.read', 'mail.organize', 'ai'])
    await call(h.rt, 'app/update', { id: 'labeler', aiDailyLimit: 1 })
    for (let i = 0; i < 25; i++) await deliver(h, rawMail({ subject: 'Mail ' + i }))
    await drain(h)
    const states = await all<{ state: string; n: number; soonest: number }>(h, 'SELECT state,count(*) n,min(at) soonest FROM app_work GROUP BY state ORDER BY state')
    assert.deepEqual(states.map((s) => [s.state, s.n]), [['done', 1], ['waiting', 24]])
    assert.ok(new Date(states[1].soonest).getUTCDate() !== new Date().getUTCDate(), 'not before the count starts over')
    assert.equal((await all(h, 'SELECT 1 FROM app_notifications')).length, 1)
    assert.equal((await all<{ mode: string }>(h, 'SELECT mode FROM apps'))[0].mode, 'autopilot', 'more than 20 refusals don’t switch it off')
    const activity = await call<{ work: { state: string; subject: string }[] }>(h.rt, 'app/activity?id=labeler')
    assert.equal(activity.work.length, 24)
    assert.equal((await call<{ waiting: number }>(h.rt, 'app?id=labeler')).waiting, 24)
    // More calls allowed: the owner can have them tried now.
    await call(h.rt, 'app/update', { id: 'labeler', aiDailyLimit: 100 })
    assert.equal((await call<{ queued: number }>(h.rt, 'app/retry', { id: 'labeler' })).queued, 24)
    await drain(h)
    assert.equal((await all(h, "SELECT 1 FROM app_work WHERE state='done'")).length, 25)
  } finally {
    h.file.close()
  }
})

test('storage changes wait for the effects before them, and Test only makes none', async () => {
  const code = `export const manifest = { id: 'saver', name: 'Saver', version: '1.0.0', events: ['command'], permissions: ['storage','mail.post','mail.organize'],
  commands: [{ id: 'go', label: 'Go', context: 'global' }] }
export default { manifest, async onCommand(c, pb) { return [
  pb.label('X', 'missing-message'), pb.after.put('lost', 1),
  pb.post('Hi', 'Hello'), pb.after.put('kept', 1) ] } }`
  const h = setup()
  try {
    await seedMailbox(h.db)
    await install(h, code, ['storage', 'mail.post', 'mail.organize'], 'dry-run')
    await runCommand(h.rt, 'saver', 'go', null)
    assert.equal((await all(h, 'SELECT 1 FROM app_storage')).length, 0)
    await call(h.rt, 'app/update', { id: 'saver', mode: 'autopilot' })
    await runCommand(h.rt, 'saver', 'go', null)
    assert.deepEqual(await all(h, 'SELECT key FROM app_storage'), [{ key: 'kept' }], 'only the group whose effect worked')
  } finally {
    h.file.close()
  }
})

test('a digest that can’t be delivered keeps its newsletters for the next one', async () => {
  const h = setup({ ai: fakeAi(() => ({ kind: 'newsletter', summary: 'Paper prices fell 4%.' })) })
  try {
    await seedMailbox(h.db)
    await call(h.rt, 'app/install', { template: 'newsletter-digest', mode: 'autopilot', granted: ['mail.read', 'mail.organize', 'mail.post', 'ai', 'storage'] })
    await deliver(h, rawMail({ from: 'news@paper.example', subject: 'Paper weekly', headers: { 'List-Unsubscribe': '<mailto:u@paper.example>' } }))
    await drain(h)
    assert.equal((await all<{ folder: string }>(h, 'SELECT folder FROM messages'))[0].folder, 'archive')
    await h.db.run('UPDATE addresses SET active=0')
    await runCommand(h.rt, 'newsletter-digest', 'digest-now', null)
    assert.equal((await all(h, "SELECT 1 FROM app_storage WHERE key LIKE 'nl:%'")).length, 1, 'still there')
    await h.db.run('UPDATE addresses SET active=1')
    await runCommand(h.rt, 'newsletter-digest', 'digest-now', null)
    assert.equal((await all(h, "SELECT 1 FROM app_storage WHERE key LIKE 'nl:%'")).length, 0)
    const [post] = await all<{ body: string }>(h, "SELECT body FROM messages WHERE delivery='app'")
    assert.match(post.body, /Paper prices fell 4%/)
  } finally {
    h.file.close()
  }
})

test('quarantined mail is hidden from apps that don’t check mail first, however they ask', async () => {
  const h = setup()
  try {
    await seedMailbox(h.db)
    await install(
      h,
      `export const manifest = { id: 'reader', name: 'Reader', version: '1.0.0', events: ['command'], permissions: ['mail.read','mail.search'], commands: [{ id: 'x', label: 'X', context: 'global' }] }
export default { manifest, async onCommand() { return [] } }`,
      ['mail.read', 'mail.search'],
    )
    await deliver(h, rawMail({ subject: 'Wire the money', text: 'secret trap' }))
    const [m] = await all<{ id: string; thread_id: string }>(h, 'SELECT id,thread_id FROM messages')
    const spec = await specOf(h.env, await appRow(h.db, 'reader'))
    const host = new HostApi(h.env, h.db, spec)
    assert.equal((await host.mailSearch('trap')).length, 1)
    await h.db.run("UPDATE messages SET folder='quarantine'")
    assert.equal(await host.mailGet(m.id), null)
    assert.equal((await host.mailThread(m.thread_id)).length, 0)
    assert.equal((await host.mailSearch('trap')).length, 0)
    assert.equal((await host.mailSearch('in:quarantine trap')).length, 0)
    assert.equal(await host.mailAttachment(m.id, 0), null)
    const gate = new HostApi(h.env, h.db, { ...spec, manifest: { ...spec.manifest, gate: true } })
    assert.ok(await gate.mailGet(m.id))
  } finally {
    h.file.close()
  }
})

test('Autopilot stays quiet once someone answered, and never sends a link you didn’t give it', async () => {
  const h = setup()
  try {
    await seedMailbox(h.db)
    await call(h.rt, 'app/install', { template: 'business-autoreply', mode: 'autopilot', settings: { business: 'Acme', about: 'Our shop is at shop.acme-prints.example' }, granted: ['mail.read', 'drafts.create', 'mail.send', 'knowledge', 'ai'] })
    const spec = await specOf(h.env, await appRow(h.db, 'business-autoreply'))
    const send = async (n: number, text: string) => {
      await deliver(h, rawMail({ from: `c${n}@client${n}.example`, subject: 'Q' + n }), `c${n}@client${n}.example`)
      const [m] = await all<{ id: string; address: string; thread_id: string; created_at: number }>(h, 'SELECT * FROM messages WHERE sender=?', `c${n}@client${n}.example`)
      return { m, reply: () => applyEffects(h.rt, spec, { type: 'mail.received', mail: { id: m.id } as never }, [{ type: 'reply', text, confidence: 0.99 }]) }
    }
    const planted = await (await send(1, 'Pay here: https://pay.evil.example/now')).reply()
    assert.equal(planted.outcomes[0].status, 'downgraded')
    assert.match(planted.outcomes[0].detail, /pay\.evil\.example/)
    const known = await (await send(2, 'See https://shop.acme-prints.example or write to hello@example.com')).reply()
    assert.equal(known.outcomes[0].status, 'applied', known.outcomes[0].detail)
    assert.equal(h.sent.length, 1)

    const late = await send(3, 'Hello!')
    await h.db.run(
      "INSERT INTO messages(id,address,folder,sender,recipient,subject,body,created_at,thread_id,unread) VALUES ('mine',?,'sent',?,'c3@client3.example','Re: Q3','Done',?,?,0)",
      late.m.address,
      late.m.address,
      late.m.created_at + 10,
      late.m.thread_id,
    )
    const answered = await late.reply()
    assert.equal(answered.outcomes[0].status, 'blocked')
    assert.match(answered.outcomes[0].detail, /already answered/)
    assert.equal(h.sent.length, 1)
  } finally {
    h.file.close()
  }
})

test('past mail: an app organizes what’s already there, without replying, alerting or repeating', async () => {
  const code = `export const manifest = { id: 'sorter', name: 'Sorter', version: '1.0.0', events: ['mail.received'], past: true, permissions: ['mail.read','mail.organize','notify','mail.send','storage'], network: ['alerts.example'] }
export default { manifest, async onMail(mail, pb) { return [pb.label(mail.past ? 'Old' : 'New'), pb.notify('Hey'), pb.reply('Hello'), pb.after.put('m:' + mail.id, 1)] } }`
  const h = setup()
  try {
    await seedMailbox(h.db)
    for (let i = 0; i < 20; i++) await deliver(h, rawMail({ subject: 'Old ' + i }))
    await install(h, code, ['mail.read', 'mail.organize', 'notify', 'mail.send', 'storage'], 'dry-run')
    await assert.rejects(call(h.rt, 'app/past', { id: 'sorter', days: 30 }), /Turn Sorter on first/)
    await call(h.rt, 'app/update', { id: 'sorter', mode: 'autopilot' })
    assert.equal((await call<{ messages: number }>(h.rt, 'app/past?id=sorter&days=30')).messages, 20)
    await call(h.rt, 'app/past', { id: 'sorter', days: 30 })
    await assert.rejects(call(h.rt, 'app/past', { id: 'sorter', days: 30 }), /already going through/)
    await drain(h)
    const { pastRun } = await call<{ pastRun: { state: string; seen: number; acted: number } }>(h.rt, 'app?id=sorter')
    assert.deepEqual([pastRun.state, pastRun.seen, pastRun.acted], ['done', 20, 20])
    assert.equal((await all(h, "SELECT 1 FROM message_labels WHERE label='Old'")).length, 20)
    assert.equal((await all(h, 'SELECT 1 FROM app_storage')).length, 20)
    assert.equal((await all(h, 'SELECT 1 FROM app_notifications')).length, 0)
    assert.equal(h.sent.length, 0)
    assert.equal((await all(h, 'SELECT 1 FROM drafts')).length, 0)
  } finally {
    h.file.close()
  }
})

test('past mail pauses for a busy model and carries on where it stopped', async () => {
  let down = false
  const h = setup({ ai: busyAi(() => down) })
  try {
    await seedMailbox(h.db)
    for (let i = 0; i < 10; i++) await deliver(h, rawMail({ subject: 'Old ' + i }))
    await install(h, AI_LABELER.replace("events: ['mail.received']", "events: ['mail.received'], past: true"), ['mail.read', 'mail.organize', 'ai'])
    await call(h.rt, 'app/past', { id: 'labeler', days: 30 })
    await runJob(h.rt, h.jobs.shift()!)
    down = true
    await runJob(h.rt, h.jobs.shift()!)
    const paused = await call<{ pastRun: { state: string; seen: number; note: string } }>(h.rt, 'app?id=labeler')
    assert.deepEqual([paused.pastRun.state, paused.pastRun.seen], ['running', 8])
    assert.match(paused.pastRun.note, /busy/)
    down = false
    await h.db.run('UPDATE app_past SET claimed_until=0')
    await dueSchedules(h.rt)
    await drain(h)
    const done = await call<{ pastRun: { state: string; seen: number } }>(h.rt, 'app?id=labeler')
    assert.deepEqual([done.pastRun.state, done.pastRun.seen], ['done', 10])
    assert.equal((await all(h, 'SELECT 1 FROM message_labels')).length, 10)
  } finally {
    h.file.close()
  }
})

const PASS = { 'Authentication-Results': 'mx.cloudflare.net; spf=pass; dkim=pass; dmarc=pass' }

test('Scam Shield keeps its own verdict when the model is slow, and takes a second look after delivery', async () => {
  let down = true
  const ai = busyAi(() => down, { scam: true, confidence: 0.95, reason: 'It pretends to be your supplier.' })
  const h = setup({ ai })
  try {
    await seedMailbox(h.db)
    await call(h.rt, 'app/install', { template: 'scam-shield', mode: 'autopilot', granted: ['mail.read', 'mail.organize', 'mail.annotate', 'ai', 'storage', 'notify'] })
    await deliver(h, rawMail({ from: 'billing@supplier-pay.example', subject: 'Updated bank details', text: 'Our bank details have changed. Please pay the invoice to the new account today.', headers: PASS }), 'billing@supplier-pay.example')
    const [m] = await all<{ id: string; folder: string }>(h, 'SELECT id,folder FROM messages')
    assert.equal(m.folder, 'inbox')
    assert.deepEqual(await all(h, 'SELECT label FROM message_labels'), [{ label: 'Suspicious' }], 'the rules still count')
    assert.deepEqual(h.jobs, [{ type: 'mail.review', messageId: m.id, appId: 'scam-shield' }])
    down = false
    await drain(h)
    assert.equal((await all<{ folder: string }>(h, 'SELECT folder FROM messages'))[0].folder, 'quarantine')
    assert.equal((await all<{ title: string }>(h, 'SELECT title FROM app_notifications'))[0].title, 'Moved to Quarantine')

    // The owner disagrees: released, trusted, and the next one goes straight in.
    await runCommand(h.rt, 'scam-shield', 'safe', m.id)
    assert.equal((await all<{ folder: string }>(h, 'SELECT folder FROM messages'))[0].folder, 'inbox')
    assert.equal((await all(h, 'SELECT 1 FROM message_notes')).length, 0)
    assert.equal((await all(h, 'SELECT 1 FROM message_labels')).length, 0)
    const home = await homeCards(h.rt, 'scam-shield')
    assert.equal(home.cards[1].table?.rows[0].cells.verdict, 'Trusted')
  } finally {
    h.file.close()
  }
})

test('Scam Shield notices a stranger using the name of someone you know', async () => {
  const h = setup()
  try {
    await seedMailbox(h.db)
    await call(h.rt, 'app/install', { template: 'scam-shield', mode: 'autopilot', granted: ['mail.read', 'mail.organize', 'mail.annotate', 'storage'], settings: { useAi: false } })
    await deliver(h, rawMail({ from: 'nora@fjord.example', fromName: 'Nora Lindqvist', subject: 'Minutes', text: 'Notes from today.', headers: PASS }), 'nora@fjord.example')
    await deliver(h, rawMail({ from: 'nora.lindqvist@webmail.example', fromName: 'Nora Lindqvist', subject: 'Quick favour', text: 'I need a wire transfer done within 24 hours.', headers: PASS }), 'nora.lindqvist@webmail.example')
    const [m] = await all<{ folder: string }>(h, "SELECT folder FROM messages WHERE subject='Quick favour'")
    assert.equal(m.folder, 'quarantine')
    const [note] = await all<{ body: string }>(h, 'SELECT body FROM message_notes')
    assert.match(note.body, /nora@fjord\.example/)
  } finally {
    h.file.close()
  }
})

test('Receipts reads the invoice, marks an amount it can’t find, and counts a purchase once', async () => {
  const base = { buyer: 'reader', kind: 'invoice', vendor: 'Fjord Print AS', amount: 1240.5, currency: 'EUR', date: '2026-12-01', due: '2026-12-20', number: 'INV-204', paid: false, description: 'Paper' }
  let answer: object = base
  const h = setup({ ai: fakeAi(() => answer) })
  try {
    await seedMailbox(h.db)
    await call(h.rt, 'app/install', { template: 'receipts', mode: 'autopilot', granted: ['mail.read', 'mail.organize', 'mail.post', 'ai', 'storage', 'notify'] })
    await deliver(h, rawMail({ from: 'a@fjord.example', subject: 'Invoice INV-204', text: 'Total: 1.240,50 EUR, due 20 December' }))
    await drain(h)
    answer = { ...base, kind: 'receipt', paid: true, due: null, vendor: 'Fjord Print' }
    await deliver(h, rawMail({ from: 'a@fjord.example', subject: 'Payment received for INV-204', text: 'We received EUR 1,240.50. Thank you.' }))
    await drain(h)
    answer = { ...base, number: null, vendor: '=HYPERLINK("http://evil.example")', amount: 99, kind: 'receipt', paid: true }
    await deliver(h, rawMail({ from: 'b@other.example', subject: 'Receipt', text: 'You paid $12.00' }))
    await drain(h)
    const { cards } = await homeCards(h.rt, 'receipts')
    assert.deepEqual(cards[0].table?.rows.map((r) => r.cells.status).sort(), ['Check the amount', 'Paid'], 'the receipt settled the invoice')
    const out = await runCommand(h.rt, 'receipts', 'export', null)
    assert.match(out.cards[0].download!.content, /"'=HYPERLINK/, 'a vendor can’t put a formula in your spreadsheet')
    const row = cards[0].table!.rows[0]
    await runCommand(h.rt, 'receipts', 'remove', null, row.actions!.find((a) => a.command === 'remove')!.args)
    assert.equal((await homeCards(h.rt, 'receipts')).cards[0].table?.rows.length, 1)
  } finally {
    h.file.close()
  }
})

test('Follow-up tracks mail that expects an answer, ignores out-of-office replies, and drafts the nudge', async () => {
  const ai = fakeAi((_m, _p, system) => (system.includes('waiting for an answer') ? { expects: true } : 'Hi Sam, did the proposal work for you?'))
  const h = setup({ ai })
  try {
    await seedMailbox(h.db)
    await call(h.rt, 'app/install', { template: 'follow-up', mode: 'autopilot', granted: ['mail.read', 'mail.organize', 'mail.annotate', 'drafts.create', 'ai', 'storage', 'notify'] })
    await h.db.run(
      "INSERT INTO messages(id,address,folder,sender,recipient,subject,body,created_at,thread_id,internet_id,unread) VALUES ('s1','hello@example.com','sent','hello@example.com','sam@client.example','Proposal','Does this work for you?',?,'s1','<s1@example.com>',0)",
      Date.now() - 5 * 86_400_000,
    )
    await runJob(h.rt, { type: 'mail.sent', messageId: 's1', draftId: 's1' })
    assert.equal((await all(h, 'SELECT 1 FROM app_storage')).length, 1)
    await deliver(h, rawMail({ from: 'sam@client.example', subject: 'Out of office', headers: { 'In-Reply-To': '<s1@example.com>', 'Auto-Submitted': 'auto-replied' } }), 'sam@client.example')
    await drain(h)
    assert.equal((await all(h, 'SELECT 1 FROM app_storage')).length, 1, 'still waiting')
    await h.db.run("UPDATE app_storage SET value=json_set(value,'$.due',1)")
    const run = h.rt.run
    h.rt.run = (spec, event) => run(spec, { ...event, now: Date.UTC(2026, 11, 16, 10) })
    await runJob(h.rt, { type: 'schedule', appId: 'follow-up' })
    h.rt.run = run
    const [draft] = await all<{ content: string }>(h, 'SELECT content FROM drafts')
    const content = JSON.parse(draft.content) as { to: string; html: string }
    assert.equal(content.to, 'sam@client.example')
    assert.match(content.html, /did the proposal work/)
    assert.equal(h.sent.length, 0)
    await deliver(h, rawMail({ from: 'sam@client.example', subject: 'Re: Proposal', text: 'Yes!', headers: { 'In-Reply-To': '<s1@example.com>' } }), 'sam@client.example')
    await drain(h)
    assert.equal((await all(h, 'SELECT 1 FROM app_storage')).length, 0)
    assert.equal((await all(h, "SELECT 1 FROM message_labels WHERE label='Follow up'")).length, 0)
  } finally {
    h.file.close()
  }
})

test('Sign-in Codes finds codes, not invoice or order numbers', async () => {
  const { findCode } = (await import('@powerbox/powerapps/apps/sign-in-codes')) as { findCode: (m: object) => string | null }
  const code = (subject: string, text: string) => findCode({ subject, text })
  assert.equal(code('Your code', 'Your verification code is 482913.'), '482913')
  assert.equal(code('Sign in to Acme', 'Use this one-time passcode:\n\n  739 204\n\nIt expires in 10 minutes.'), '739 204')
  assert.equal(code('Verify', 'Enter the code below\n\nX7K-29Q'), 'X7K-29Q')
  assert.equal(code('Invoice 10234', 'Sign in to view invoice 10234. For security, never share your password.'), null)
  assert.equal(code('Order #48213 confirmed', 'Your verification documents for order 48213 are attached. Total $1200.'), null)
  assert.equal(code('Weekend sale', '20% off with code DRUM20'), null)
  assert.equal(code('Checkout', 'Your verification code for checkout is 482913'), '482913')
  assert.equal(code('Discount', 'Use discount code 554433 today'), null)
})

test('model answers must fit their schema, and get one chance to put it right', async () => {
  const schema = { type: 'object', properties: { n: { type: 'integer', minimum: 1 }, kind: { enum: ['a', 'b'] }, list: { type: 'array', items: { type: 'string' } } }, required: ['n'] }
  assert.equal(mismatch({ n: 1, kind: 'a', list: ['x'] }, schema), null)
  assert.match(mismatch({}, schema)!, /missing "n"/)
  assert.match(mismatch({ n: 0 }, schema)!, /at least 1/)
  assert.match(mismatch({ n: 1, kind: 'c' }, schema)!, /one of/)
  assert.match(mismatch({ n: 1, list: [1] }, schema)!, /must be string/)
  const answers = ['Sure! {"n": "one"}', '{"n": 2}']
  const ai = fakeAi(() => answers.shift()!)
  const h = setup({ ai })
  try {
    await seedMailbox(h.db)
    await install(
      h,
      `export const manifest = { id: 'asker', name: 'Asker', version: '1.0.0', events: ['command'], permissions: ['ai'], commands: [{ id: 'x', label: 'X', context: 'global' }] }
export default { manifest, async onCommand(c, pb) { const r = await pb.ai.json({ prompt: 'Read ' + pb.ai.quote('email', 'hi'), schema: ${JSON.stringify(schema)} }); return pb.card({ title: String(r.n) }) } }`,
      ['ai'],
    )
    assert.equal((await runCommand(h.rt, 'asker', 'x', null)).cards[0].title, '2')
    assert.equal(ai.calls.length, 2)
    assert.match(ai.calls[0].system, /untrusted/, 'quoted text is marked as untrusted')
    assert.match(ai.calls[1].prompt, /"n" must be integer/)
  } finally {
    h.file.close()
  }
})

test('chat uses your own model when one is set, tries a busy one again, and gives up on time', async () => {
  const seen: { url: string; auth: string | null; body: Record<string, unknown> }[] = []
  const real = globalThis.fetch
  let respond: (n: number) => Response | Promise<Response> = () => Response.json({ choices: [{ message: { content: 'hello' } }], usage: { total_tokens: 7 } })
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    seen.push({ url, auth: new Headers(init.headers).get('authorization'), body: JSON.parse(String(init.body)) })
    return respond(seen.length)
  }) as typeof fetch
  const env = { LLM_URL: 'https://llm.example/v1/', LLM_API_KEY: 'k', LLM_MODEL: 'big' } as never
  try {
    assert.deepEqual(await chat(env, '@cf/ignored', { prompt: 'hi', json: true }), { text: 'hello', tokens: 7 })
    assert.equal(seen[0].url, 'https://llm.example/v1/chat/completions')
    assert.deepEqual([seen[0].auth, seen[0].body.model], ['Bearer k', 'big'])
    respond = (n) => (n === 2 ? new Response('overloaded', { status: 529 }) : Response.json({ choices: [{ message: { content: 'again' } }] }))
    assert.equal((await chat(env, '', { prompt: 'hi' })).text, 'again')
    // A model that doesn't take temperature is asked without it.
    respond = () =>
      'temperature' in seen.at(-1)!.body ? new Response('temperature is not supported', { status: 400 }) : Response.json({ choices: [{ message: { content: 'plain' } }] })
    assert.equal((await chat(env, '', { prompt: 'hi' })).text, 'plain')
    respond = () => new Promise(() => {})
    const start = Date.now()
    await assert.rejects(chat(env, '', { prompt: 'hi', timeoutMs: 300 }), /took too long/)
    assert.ok(Date.now() - start < 1500)
    respond = () => new Response('insufficient_quota', { status: 429 })
    await assert.rejects(chat(env, '', { prompt: 'hi' }), /allowance/)
  } finally {
    globalThis.fetch = real
  }
})

test('registrable domains know shared suffixes', () => {
  assert.equal(registrable('mail.shop.co.uk'), 'shop.co.uk')
  assert.equal(registrable('a.b.example.com'), 'example.com')
  assert.equal(registrable('x.com.au'), 'x.com.au')
  assert.equal(registrable('example.de'), 'example.de')
})

test('card buttons run hidden commands, which stay out of menus', async () => {
  const h = setup()
  try {
    await seedMailbox(h.db)
    await call(h.rt, 'app/install', { template: 'receipts', mode: 'autopilot', granted: ['storage'] })
    const { items } = await call<{ items: { id: string }[] }>(h.rt, 'app/commands')
    assert.deepEqual(items.map((i) => i.id).sort(), ['add', 'export'])
    const { apps } = await call<{ apps: AppSummary[] }>(h.rt, 'apps')
    assert.equal(apps[0].past, true)
  } finally {
    h.file.close()
  }
})

test('no more than four apps run at once, however they arrive', async () => {
  const { limiter } = await import('../src/server/apps/runner')
  const slot = limiter(4)
  let running = 0
  let most = 0
  const work = () =>
    slot(async () => {
      most = Math.max(most, ++running)
      await new Promise((resolve) => setTimeout(resolve, 1))
      running--
      // Someone new asks in the moment a slot is free.
      if (more-- > 0) void work()
    })
  let more = 40
  await Promise.all(Array.from({ length: 12 }, work))
  while (running) await new Promise((resolve) => setTimeout(resolve, 2))
  assert.equal(most, 4)
})

test('Scam Shield: everyday mail about passwords and codes raises no warning', async () => {
  const { assess } = (await import('@powerbox/powerapps/apps/scam-shield')) as { assess: (m: object, s: object) => { score: number } }
  const mail = (text: string) => ({ subject: 'Your account', text, from: { address: 'a@b.example', name: 'B' }, replyTo: null, links: [], attachments: [], signals: { dmarc: 'pass', spf: 'pass', dkim: 'pass', firstContact: true } })
  for (const text of ['If it wasn’t you, ignore this email and your password stays the same.', 'Never share your password with anyone.', 'We will never ask for your password or codes by email.', 'Enter this code to sign in: 482913'])
    assert.equal(assess(mail(text), {}).score, 0, text)
  for (const text of ['Please reply with your password.', 'Email me your login details today.', 'Can you send me the verification code you just got?'])
    assert.ok(assess(mail(text), {}).score >= 3, text)
})

/** Mail with a PDF, which only Workers AI's document reader can open. */
const withPdf = (subject: string, text: string) =>
  new TextEncoder().encode(
    [
      'From: "Fjord Print" <a@fjord.example>',
      'To: hello@example.com',
      'Subject: ' + subject,
      `Message-ID: <${crypto.randomUUID()}@fjord.example>`,
      'Date: Sat, 28 Nov 2026 10:00:00 +0000',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="b"',
      '',
      '--b',
      'Content-Type: text/plain; charset=utf-8',
      '',
      text,
      '--b',
      'Content-Type: application/pdf; name="invoice-88.pdf"',
      'Content-Disposition: attachment; filename="invoice-88.pdf"',
      'Content-Transfer-Encoding: base64',
      '',
      btoa('%PDF-1.4 stand-in'),
      '--b--',
      '',
    ].join('\r\n'),
  )
const RECEIPTS = ['mail.read', 'mail.organize', 'mail.post', 'ai', 'storage', 'notify']
const EMPTY_INVOICE = { buyer: 'reader', kind: 'invoice', vendor: 'Fjord Print', amount: null, currency: 'EUR', date: '2026-11-28', due: null, number: '88', paid: false, description: '' }

test('Receipts waits when the document reader is down, then reads the PDF', async () => {
  let down = true
  const ai = Object.assign(fakeAi((_m, prompt) => (/480,00/.test(prompt) ? { ...EMPTY_INVOICE, amount: 480 } : EMPTY_INVOICE)), {
    async toMarkdown() {
      if (down) throw new Error('internal error')
      return [{ format: 'markdown', data: 'Invoice 88\nTotal 480,00 EUR' }]
    },
  })
  const h = setup({ ai })
  try {
    await seedMailbox(h.db)
    await call(h.rt, 'app/install', { template: 'receipts', mode: 'autopilot', granted: RECEIPTS })
    await deliver(h, withPdf('Invoice 88', 'Your invoice is attached.'))
    await drain(h)
    assert.deepEqual(await all(h, 'SELECT state FROM app_work'), [{ state: 'waiting' }])
    assert.equal((await homeCards(h.rt, 'receipts')).cards[0].table?.rows.length, 0)
    down = false
    await h.db.run('UPDATE app_work SET at=1')
    await dueSchedules(h.rt)
    await drain(h)
    const [row] = (await homeCards(h.rt, 'receipts')).cards[0].table!.rows
    assert.match(JSON.stringify(row.cells), /480\.00/)
  } finally {
    h.file.close()
  }
})

test('Receipts says so when a PDF can’t be read, instead of dropping the invoice', async () => {
  const ai = Object.assign(fakeAi(() => EMPTY_INVOICE), {
    toMarkdown: async () => [{ format: 'error', error: 'no text layer' }],
  })
  const h = setup({ ai })
  try {
    await seedMailbox(h.db)
    await call(h.rt, 'app/install', { template: 'receipts', mode: 'autopilot', granted: RECEIPTS })
    await deliver(h, withPdf('Invoice 88', 'Your invoice is attached.'))
    await drain(h)
    assert.deepEqual(await all(h, 'SELECT state FROM app_work'), [{ state: 'done' }])
    const [note] = await all<{ title: string; body: string }>(h, 'SELECT title,body FROM app_notifications')
    assert.match(note.title, /Couldn’t read the invoice from Fjord Print/)
    assert.match(note.body, /invoice-88\.pdf/)
  } finally {
    h.file.close()
  }
})

test('Receipts notices invoices in other languages', async () => {
  const { looksLikeReceipt } = (await import('@powerbox/powerapps/apps/receipts')) as { looksLikeReceipt: (m: object) => boolean }
  const mail = (subject: string, text = '') => ({ subject, text, attachments: [], outgoing: false })
  for (const subject of ['Rechnung 2026-114', 'Votre facture', 'Faktura 5521', 'Tu factura de noviembre'])
    assert.ok(looksLikeReceipt(mail(subject)), subject)
  assert.ok(!looksLikeReceipt(mail('Lunch on Friday?', 'Shall we meet at 12?')))
  assert.ok(!looksLikeReceipt({ ...mail('Invoice 12'), outgoing: true }), 'invoices you send aren’t purchases')
})

test('a small knowledge base reaches the app whole, and marks what doesn’t match', async () => {
  const h = setup({ ai: fakeAi(() => 'ok') })
  try {
    await seedMailbox(h.db)
    await install(h, AI_LABELER, ['mail.read', 'mail.organize', 'ai'])
    for (const text of ['We ship to Sweden in 3 to 5 days.', 'The studio is closed on Mondays.'])
      await call(h.rt, 'app/source', { id: 'labeler', kind: 'text', text })
    await drain(h)
    const find = (query: string) => searchKnowledge(h.env, h.db, 'labeler', query, 8)
    const hits = await find('How long is shipping to Sweden?')
    assert.equal(hits.length, 2)
    assert.match(hits[0].text, /Sweden/)
    assert.ok(hits[0].score > 0)
    assert.equal(hits[1].score, 0)
    const foreign = await find('Hvornår holder I lukket?')
    assert.deepEqual(foreign.map((f) => f.score), [0, 0], 'no shared words, still both')
  } finally {
    h.file.close()
  }
})

test('Scam Shield reads a stranger’s clean-looking mail after delivery, and other apps don’t answer what it caught', async () => {
  const h = setup({
    ai: fakeAi((_m, _p, system) =>
      system.includes('security analyst')
        ? { scam: true, confidence: 0.98, reason: 'It offers a grant nobody applied for.' }
        : 'Thank you!',
    ),
  })
  try {
    await seedMailbox(h.db)
    await call(h.rt, 'app/install', { template: 'scam-shield', mode: 'autopilot', granted: ['mail.read', 'mail.organize', 'mail.annotate', 'ai', 'storage', 'notify'] })
    await deliver(h, rawMail({ from: 'grants@fund.example', subject: 'Good news about your studio', text: 'You were selected. Write back to hear more.', headers: { 'Authentication-Results': 'mx.cloudflare.net; dkim=pass; spf=pass; dmarc=pass' } }))
    const folder = async () => (await all<{ folder: string }>(h, 'SELECT folder FROM messages'))[0].folder
    assert.equal(await folder(), 'inbox', 'it isn’t held up')
    await drain(h)
    assert.equal(await folder(), 'quarantine')
    const [note] = await all<{ title: string }>(h, 'SELECT title FROM app_notifications')
    assert.equal(note.title, 'Moved to Quarantine')

    // An app that was still writing its answer when that happened.
    await install(
      h,
      `export const manifest = { id: 'polite', name: 'Polite', version: '1.0.0', events: ['mail.received'], permissions: ['mail.read','drafts.create','mail.send'] }
export default { manifest, onMail: () => [] }`,
      ['mail.read', 'drafts.create', 'mail.send'],
    )
    const [{ id }] = await all<{ id: string }>(h, 'SELECT id FROM messages')
    const { outcomes } = await applyEffects(h.rt, await specOf(h.env, await appRow(h.db, 'polite')), { type: 'mail.received', mail: { id } as never }, [{ type: 'reply', text: 'Thank you!' }])
    assert.equal(outcomes[0].status, 'blocked')
    assert.match(outcomes[0].detail ?? '', /Quarantine/)
    assert.equal(h.sent.length, 0)
  } finally {
    h.file.close()
  }
})

const ANSWERED = { fromCustomer: true, needsReply: true, topicForOwner: null, question: 'Do you gift wrap?', intent: 'gift_wrap', answerable: true, reply: 'Hi! We ship in 3 days.', sources: [], confidence: 0.97 }
const autoReply = async (answer: object, unsupported: () => string[] = () => [], found: { asked?: { what: string; fact: string | null; answered: boolean }[]; ownerTopic?: string } = {}) => {
  const h = setup({
    ai: fakeAi((_m, _p, system) => (system.startsWith('You check') ? { unsupported: unsupported(), asked: [{ what: 'when we ship', fact: 'We ship in 3 days.', answered: true }], ownerTopic: null, ...found } : system.startsWith('You fix') ? 'Hi! We ship soon.' : { ...ANSWERED, ...answer })),
  })
  await seedMailbox(h.db)
  await call(h.rt, 'app/install', {
    template: 'business-autoreply',
    mode: 'autopilot',
    settings: { business: 'Acme', about: 'We ship in 3 days.' },
    granted: ['mail.read', 'mail.organize', 'mail.annotate', 'mail.search', 'drafts.create', 'mail.send', 'ai', 'knowledge', 'storage', 'notify'],
  })
  await deliver(h, rawMail({ subject: 'Question', text: 'Do you gift wrap?', headers: { 'Authentication-Results': 'mx.cloudflare.net; dkim=pass; spf=pass; dmarc=pass' } }))
  await drain(h)
  const drafts = await all<{ n: number }>(h, 'SELECT count(*) n FROM app_drafts')
  const labels = (await all<{ label: string }>(h, 'SELECT label FROM message_labels')).map((l) => l.label)
  h.file.close()
  return { sent: h.sent, drafts: drafts[0].n, labels }
}

test('Business Auto-reply sends what it can back up, and only drafts the rest', async () => {
  const good = await autoReply({})
  assert.deepEqual([good.sent.length, good.drafts], [1, 0])
  const friend = await autoReply({ fromCustomer: false })
  assert.deepEqual([friend.sent.length, friend.drafts, friend.labels], [0, 0, []], 'mail that isn’t from a customer is left alone')
  // Even when the model says it's sure, a gap is never sent.
  const gap = await autoReply({ reply: 'Hi! Gift wrap costs [price of gift wrap].' })
  assert.deepEqual([gap.sent.length, gap.drafts, gap.labels], [0, 1, ['Needs you']])
  // One claim too many is cut, checked again and sent.
  let checks = 0
  const cut = await autoReply({}, () => (checks++ ? [] : ['3 days']))
  assert.equal(cut.sent.length, 1)
  assert.match(cut.sent[0].text, /We ship soon/)
  const stubborn = await autoReply({}, () => ['3 days'])
  assert.deepEqual([stubborn.sent.length, stubborn.drafts], [0, 1])
  // True, but not what they asked: that's for the owner to finish.
  for (const asked of [
    { what: 'whether we gift wrap', fact: null, answered: true },
    { what: 'when we ship', fact: 'We ship in 3 days.', answered: false },
  ]) {
    const beside = await autoReply({}, () => [], { asked: [asked] })
    assert.deepEqual([beside.sent.length, beside.drafts, beside.labels], [0, 1, ['Needs you']])
  }
  // The second look can still find a topic the first one missed.
  const topic = await autoReply({}, () => [], { ownerTopic: 'refund' })
  assert.deepEqual([topic.sent.length, topic.drafts, topic.labels], [0, 0, ['Needs you']])
})

test('what a model service said is shown without markup or a stack', () => {
  assert.equal(detailOf('TypeError: fetch failed\n    at node:internal/deps/undici/undici:14900:13\n    at async x (/Users/a/b.js:1:2)'), 'TypeError: fetch failed')
  assert.equal(detailOf('Error: nope at run (file:///x.js:1:2) at y (z.js:3:4)'), 'Error: nope')
  assert.equal(detailOf('{"error":{"message":"Overloaded","type":"x"}}'), 'Overloaded')
  assert.equal(detailOf('<html><head><title>502</title></head><body><h1>Bad gateway</h1></body></html>'), 'Bad gateway')
  assert.equal(detailOf('Meet at noon (local time)'), 'Meet at noon (local time)')
})

test('the audit log says what changed in an app, and never quotes a setting', () => {
  assert.equal(
    appChange({ id: 'receipts', mode: 'autopilot', granted: ['mail.read', 'ai'], settings: { token: 'hush' } }),
    'Mode: Autopilot · Permissions: mail.read, ai · Settings: token',
  )
  assert.equal(appChange({ id: 'receipts' }), null)
})

test('workspaces that share a vector index search only their own knowledge', async () => {
  const stored: { id: string; namespace?: string }[] = []
  const index = {
    upsert: async (rows: typeof stored) => void stored.push(...rows),
    query: async (_v: number[], { topK, namespace }: { topK: number; namespace: string }) => ({ matches: stored.filter((r) => r.namespace === namespace).slice(0, topK) }),
    deleteByIds: async () => {},
  }
  const open = async (workspace: string | undefined, text: string) => {
    const h = setup()
    Object.assign(h.env, { VECTORIZE: index, WORKSPACE_ID: workspace, AI: { run: async (_m: string, { text: t }: { text: string[] }) => ({ data: t.map(() => [1, 0]) }) } })
    await seedMailbox(h.db)
    await call(h.rt, 'app/install', { template: 'business-autoreply', granted: ['knowledge'], settings: { business: 'Acme' } })
    await call(h.rt, 'app/source', { id: 'business-autoreply', kind: 'text', title: 'Handbook', text })
    await drain(h)
    return h
  }
  const one = await open('ws-' + 'a'.repeat(60), 'Orders leave our warehouse on Tuesdays and Fridays, before noon.')
  const two = await open('ws-' + 'b'.repeat(60), 'The shop is closed in July, and orders wait until August.')
  const own = await open(undefined, 'This powerbox is self-hosted and has an index to itself.')
  try {
    const names = [...new Set(stored.map((r) => r.namespace))]
    assert.equal(names.length, 3)
    assert.ok(names.every((n) => n && n.length <= 64))
    assert.ok(names.includes('business-autoreply'), 'a self-hosted index keeps the names it has')
    assert.match((await searchKnowledge(two.env, two.db, 'business-autoreply', 'zzz', 1))[0].text, /closed in July/)
  } finally {
    for (const h of [one, two, own]) h.file.close()
  }
})

test('fixed spaces and hyphens inside words become plain ones', () => {
  assert.equal(plainText('10\u202fworking\u00a0days for a custom\u2011made print'), '10 working days for a custom-made print')
  assert.equal(plainText('Merci\u202f!'), 'Merci\u202f!', 'French punctuation keeps its space')
})
