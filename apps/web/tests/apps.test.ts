import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ingest } from '../src/server/mail'
import { runJob, dueSchedules, beforeSend, appDraft, changeRatio, housekeeping, runCommand, homeCards, panelCards } from '../src/server/apps/dispatch'
import { applyEffects } from '../src/server/apps/effects'
import { specOf, appRow, inScope, hostAllowed, parseManifest } from '../src/server/apps/store'
import { searchKnowledge, chunk } from '../src/server/apps/knowledge'
import { signalsOf, linksOf, fromCloudflare } from '../src/server/apps/events'
import { parseQuery } from '../src/server/search'
import { assess } from '@powerbox/powerapps/apps/scam-shield'
import { findCode } from '@powerbox/powerapps/apps/sign-in-codes'
import { escalation, skipReason } from '@powerbox/powerapps/apps/business-autoreply'
import { parseJson } from '@powerbox/powerapps/runtime'
import { call, fakeAi, rawMail, seedMailbox, setup } from './apps-harness'

const all = async <T>(db: ReturnType<typeof setup>['db'], sql: string, ...args: (string | number)[]) =>
  (await db.all<T>(sql, ...args)).map((r) => ({ ...r }) as T)
const deliver = (h: ReturnType<typeof setup>, raw: Uint8Array, from = 'customer@client.example') =>
  ingest(h.env, { from, to: 'hello@example.com', raw }, 'home', h.rt)
const drain = async (h: ReturnType<typeof setup>) => {
  while (h.jobs.length) await runJob(h.rt, h.jobs.shift()!)
}

test('Scam Shield quarantines a spoofed payment request at the gate, explains why, and can be undone', async () => {
  const h = setup()
  try {
    await seedMailbox(h.db)
    await call(h.rt, 'app/install', { template: 'scam-shield', granted: ['mail.read', 'mail.organize', 'mail.annotate', 'notify'], mode: 'autopilot', settings: { useAi: false } })
    await deliver(
      h,
      rawMail({
        from: 'security@paypa1-billing.example',
        fromName: 'PayPal Security',
        subject: 'Final notice: update your payment details within 24 hours',
        html: '<p>Your account will be suspended. <a href="https://evil.example/login">www.paypal.com</a></p>',
        headers: { 'Authentication-Results': 'mx.cloudflare.net; spf=fail smtp.mailfrom=paypa1-billing.example; dkim=none; dmarc=fail' },
      }),
      'security@paypa1-billing.example',
    )
    const [m] = await all<{ id: string; folder: string }>(h.db, 'SELECT id,folder FROM messages')
    assert.equal(m.folder, 'quarantine', 'stored straight into Quarantine')
    const labels = await all<{ label: string }>(h.db, 'SELECT label FROM message_labels WHERE message_id=?', m.id)
    assert.deepEqual(labels.map((l) => l.label), ['Suspicious'])
    const [note] = await all<{ tone: string; body: string }>(h.db, 'SELECT tone,body FROM message_notes WHERE message_id=?', m.id)
    assert.equal(note.tone, 'danger')
    assert.match(note.body, /DMARC/)
    assert.match(note.body, /link/)
    assert.equal(h.jobs.length, 0, 'no async apps, so nothing is queued')
    const activity = await all<{ id: number; effect: string; status: string }>(h.db, "SELECT id,effect,status FROM app_activity WHERE app_id='scam-shield' ORDER BY id")
    const move = activity.find((a) => JSON.parse(a.effect).type === 'move')!
    assert.equal(move.status, 'applied')
    await call(h.rt, 'app/undo', { activity: move.id })
    assert.equal((await all<{ folder: string }>(h.db, 'SELECT folder FROM messages'))[0].folder, 'inbox', 'undo moves it back to the inbox')
    await assert.rejects(call(h.rt, 'app/undo', { activity: move.id }), /Only applied/)

    // Legitimate mail is left alone.
    await deliver(h, rawMail({ from: 'friend@good.example', subject: 'Lunch?', text: 'Want to grab lunch on Friday?' }), 'friend@good.example')
    const rows = await all<{ subject: string; folder: string }>(h.db, 'SELECT subject,folder FROM messages ORDER BY created_at')
    assert.equal(rows.find((r) => r.subject === 'Lunch?')?.folder, 'inbox')

    // Panel cards explain the verdict and the authentication results in words.
    const panel = await panelCards(h.rt, m.id)
    const card = panel[0].cards[0]
    assert.equal(card.title, 'This looks like a scam')
    assert.match(card.fields?.find((f) => f.label === 'Sender')?.value ?? '', /^Can’t confirm it’s from /)
    assert.match(card.fields?.find((f) => f.label === 'Checks')?.value ?? '', /DMARC fail/)
  } finally {
    h.file.close()
  }
})

test('dry-run mode explains effects without changing mail, and missing permissions are refused', async () => {
  const h = setup()
  try {
    await seedMailbox(h.db)
    await call(h.rt, 'app/install', { template: 'sign-in-codes', granted: ['mail.read', 'mail.annotate'], mode: 'dry-run' })
    await deliver(h, rawMail({ subject: 'Your verification code', text: 'Your sign-in code is 482913. It expires in 10 minutes.' }), 'auth@service.example')
    const [m] = await all<{ id: string }>(h.db, 'SELECT id FROM messages')
    assert.equal((await all(h.db, 'SELECT 1 FROM message_notes')).length, 0)
    const activity = await all<{ status: string; detail: string; effect: string }>(h.db, "SELECT status,detail,effect FROM app_activity ORDER BY id")
    assert.deepEqual(activity.map((a) => a.status), ['blocked', 'dry-run', 'dry-run'])
    assert.match(activity[0].detail, /mail\.organize/, 'labels need mail.organize, which was not granted')
    assert.match(activity[1].detail, /^Would add the note “Code: 482913”/)
    assert.match(activity[2].detail, /^Would /, 'nor a label in the message list')
    assert.equal((await all(h.db, 'SELECT 1 FROM message_chips')).length, 0)
    await call(h.rt, 'app/update', { id: 'sign-in-codes', mode: 'autopilot', granted: ['mail.read', 'mail.annotate', 'mail.organize'] })
    const spec = await specOf(h.env, await appRow(h.db, 'sign-in-codes'))
    await applyEffects(h.rt, spec, { type: 'mail.received', mail: null }, [{ type: 'label', label: 'Code', messageId: m.id }])
    assert.equal((await all(h.db, 'SELECT 1 FROM message_labels')).length, 1)
  } finally {
    h.file.close()
  }
})

test('Business Auto-reply drafts from knowledge, sends in Autopilot with safety rules, and learns from edits', async () => {
  const ai = fakeAi((_model, _prompt, system) => {
    if (system.includes('owner edited it')) return { lessons: ['Mention the 30-day return window.'] }
    if (system.includes('You answer customer email'))
      return {
        fromCustomer: true,
        needsReply: true,
        topicForOwner: null,
        question: 'Where do you ship?',
        reply: 'Hi! We ship worldwide within 3 days.\nThe Acme team',
        intent: 'shipping',
        answerable: true,
        confidence: 0.92,
        sources: [1],
      }
    if (system.includes('You check a customer service reply')) return { unsupported: [], asked: [], ownerTopic: null }
    return {}
  })
  const h = setup({ ai })
  try {
    await seedMailbox(h.db)
    await call(h.rt, 'app/install', {
      template: 'business-autoreply',
      granted: ['mail.read', 'mail.organize', 'mail.annotate', 'mail.search', 'drafts.create', 'mail.send', 'ai', 'knowledge', 'notify'],
      mode: 'draft',
      settings: { business: 'Acme', signOff: 'The Acme team' },
    })
    await assert.rejects(call(h.rt, 'app/install', { template: 'business-autoreply', granted: [] }), /already installed/)
    await call(h.rt, 'app/source', { id: 'business-autoreply', kind: 'text', title: 'Shipping policy', text: 'We ship worldwide. Orders leave our warehouse within 3 days. Returns are free.' })
    await drain(h)
    const [source] = await all<{ status: string; chunks: number }>(h.db, 'SELECT status,chunks FROM app_sources')
    assert.deepEqual(source, { status: 'ready', chunks: 1 })

    await deliver(h, rawMail({ subject: 'Do you ship to Canada?', text: 'Hi, do you ship to Canada and how long does it take?' }))
    assert.equal(h.jobs.length, 1, 'the async app is queued')
    await drain(h)
    const prompt = ai.calls.find((c) => c.system.includes('You answer customer email'))!
    assert.match(prompt.system, /Orders leave our warehouse within 3 days/, 'knowledge is in the prompt')
    assert.match(prompt.system, /untrusted/)
    const drafts = await all<{ id: string; content: string }>(h.db, 'SELECT id,content FROM drafts')
    assert.equal(drafts.length, 1, 'Draft mode writes a draft')
    const draft = JSON.parse(drafts[0].content) as { to: string; html: string; parent: string }
    assert.equal(draft.to, 'customer@client.example')
    assert.match(draft.html, /We ship worldwide within 3 days/)
    assert.equal(h.sent.length, 0)
    const [downgraded] = await all<{ status: string; detail: string }>(h.db, "SELECT status,detail FROM app_activity WHERE json_extract(effect,'$.type')='reply'")
    assert.equal(downgraded.status, 'downgraded')
    assert.match(downgraded.detail, /Draft mode/)

    // The owner edits and sends the draft; the app learns a lesson.
    const { learn } = await import('../src/server/apps/dispatch')
    await learn(h.rt, drafts[0].id, 'Hi! We ship worldwide within 3 days, and returns are free for 30 days.\nThe Acme team')
    const [memory] = await all<{ fact: string; origin: string }>(h.db, 'SELECT fact,origin FROM app_memory')
    assert.deepEqual(memory, { fact: 'Mention the 30-day return window.', origin: 'learned' })

    // Autopilot sends, with Auto-Submitted, once per sender every 4 hours.
    await call(h.rt, 'app/update', { id: 'business-autoreply', mode: 'autopilot' })
    await deliver(h, rawMail({ subject: 'Shipping to Spain?', text: 'Do you ship to Spain?' }))
    await drain(h)
    assert.equal(h.sent.length, 1)
    assert.ok(ai.calls.some((c) => c.system.includes('You check a customer service reply')), 'the facts are checked before it goes out')
    assert.equal(h.sent[0].headers?.['Auto-Submitted'], 'auto-replied')
    assert.equal(h.sent[0].headers?.['X-powerbox-App'], 'business-autoreply')
    assert.match(h.sent[0].text, /ship worldwide/)
    const lesson = ai.calls.filter((c) => c.system.includes('You answer customer email')).at(-1)!
    assert.match(lesson.system, /30-day return window/, 'learned lessons reach the next prompt')
    await deliver(h, rawMail({ subject: 'And Portugal?', text: 'And Portugal?' }))
    await drain(h)
    assert.equal(h.sent.length, 1, 'a second reply within 4 hours becomes a draft')
    const [cooled] = await all<{ detail: string }>(h.db, "SELECT detail FROM app_activity WHERE status='downgraded' ORDER BY id DESC LIMIT 1")
    assert.match(cooled.detail, /4 hours/)

    // Bulk mail and escalation topics are never answered automatically.
    await deliver(h, rawMail({ from: 'news@shop.example', subject: 'Big sale', text: 'Sale!', headers: { 'List-Unsubscribe': '<mailto:u@shop.example>', Precedence: 'bulk' } }), 'news@shop.example')
    await deliver(h, rawMail({ from: 'angry@client2.example', subject: 'I want a refund', text: 'I demand a refund now.' }), 'angry@client2.example')
    await drain(h)
    assert.equal(h.sent.length, 1)
    const [flagged] = await all<{ id: string }>(h.db, "SELECT m.id FROM messages m JOIN message_labels l ON l.message_id=m.id WHERE l.label='Needs you'")
    assert.ok(flagged, 'the refund request is left for the owner')
    const [notification] = await all<{ title: string }>(h.db, 'SELECT title FROM app_notifications')
    assert.equal(notification.title, 'Customer message needs you')
  } finally {
    h.file.close()
  }
})

test('Follow-up Reminders tracks a conversation by command and reminds on schedule', async () => {
  const h = setup()
  try {
    await seedMailbox(h.db)
    await call(h.rt, 'app/install', { template: 'follow-up', granted: ['mail.read', 'mail.organize', 'mail.annotate', 'storage', 'notify'], mode: 'autopilot', settings: { days: 2, track: 'picked', draft: false } })
    await h.db.run(
      "INSERT INTO messages(id,address,folder,sender,recipient,subject,body,created_at,thread_id,unread) VALUES ('s1','hello@example.com','sent','hello@example.com','partner@biz.example','Proposal','See attached',?,'s1',0)",
      Date.now(),
    )
    const result = await runCommand(h.rt, 'follow-up', 'track', 's1')
    assert.equal(result.cards[0].title, 'Reminder set')
    await dueSchedules(h.rt, Date.now())
    assert.deepEqual(h.jobs, [{ type: 'schedule', appId: 'follow-up' }])
    await drain(h)
    assert.equal((await all(h.db, 'SELECT 1 FROM app_notifications')).length, 0, 'not due yet')
    await h.db.run("UPDATE app_storage SET value=json_set(value,'$.due',1) WHERE app_id='follow-up'")
    // Reminders come on weekdays during the day, whenever this test runs.
    const wednesday = Date.UTC(2026, 11, 16, 10)
    const run = h.rt.run
    h.rt.run = (spec, event) => run(spec, { ...event, now: wednesday })
    await runJob(h.rt, { type: 'schedule', appId: 'follow-up' })
    const [n] = await all<{ title: string; thread_id: string }>(h.db, 'SELECT title,thread_id FROM app_notifications')
    assert.deepEqual(n, { title: 'Time to follow up', thread_id: 's1' })
    assert.deepEqual(await all(h.db, "SELECT label FROM message_labels WHERE message_id='s1'"), [{ label: 'Follow up' }])
    await dueSchedules(h.rt, Date.now())
    assert.equal(h.jobs.length, 0, 'not due again until the next interval')
    const home = await homeCards(h.rt, 'follow-up')
    assert.equal(home.cards[0].table?.rows[0].cells.due, 'Overdue')
    assert.deepEqual(home.links.s1, { threadId: 's1', folder: 'sent' }, 'the row opens the conversation')
  } finally {
    h.file.close()
  }
})

test('beforeSend apps can stop a send with a warning', async () => {
  const h = setup()
  try {
    await seedMailbox(h.db)
    const code = `export const manifest = { id: 'attach-check', name: 'Attachment check', description: '', version: '1.0.0', events: ['mail.beforeSend'], permissions: ['mail.read'] }
export default { manifest, async onBeforeSend(draft, pb) { return /attached/i.test(draft.text) && !draft.attachments.length ? pb.warn('You mention an attachment but none is attached.') : [] } }`
    await h.db.run(
      "INSERT INTO apps(id,name,manifest,code,code_hash,mode,granted,created_at,updated_at) VALUES ('attach-check','Attachment check',?,?,'h1','autopilot','[\"mail.read\"]',1,1)",
      JSON.stringify(parseManifest({ id: 'attach-check', name: 'Attachment check', version: '1.0.0', events: ['mail.beforeSend'], permissions: ['mail.read'] })),
      code,
    )
    const { saveDraft } = await import('../src/server/drafts')
    const id = crypto.randomUUID()
    await saveDraft(h.db, 'owner@example.com', { id, from: 'hello@example.com', to: 'a@b.example', cc: '', bcc: '', subject: 'Report', html: '<p>Report attached.</p>' }, null)
    const warnings = await beforeSend(h.rt, 'owner@example.com', id)
    assert.deepEqual(warnings.map((w) => w.message), ['You mention an attachment but none is attached.'])
  } finally {
    h.file.close()
  }
})

test('appDraft shows a draft being written as an app sees it', async () => {
  const h = setup()
  try {
    await seedMailbox(h.db)
    const manifest = parseManifest({ id: 'helper', name: 'Helper', version: '1.0.0', events: ['mail.beforeSend'], permissions: [] })
    await h.db.run(
      "INSERT INTO apps(id,name,manifest,code,code_hash,mode,granted,created_at,updated_at) VALUES ('helper','Helper',?,?,'h1','autopilot','[]',1,1)",
      JSON.stringify(manifest),
      'export default {}',
    )
    const { saveDraft } = await import('../src/server/drafts')
    const id = crypto.randomUUID()
    // Half-typed addresses are left out rather than refused: the draft isn't being sent.
    await saveDraft(h.db, 'owner@example.com', { id, from: 'hello@example.com', to: 'Ann <ann@b.example>, bob@exa', cc: '', bcc: '', subject: 'Plans', html: '<p>See you soon.</p>' }, null)
    const spec = await specOf(h.env, await appRow(h.db, 'helper'))
    const draft = await appDraft(h.rt, spec, 'owner@example.com', id)
    assert.deepEqual(draft.to, ['ann@b.example'])
    assert.equal(draft.subject, 'Plans')
    assert.equal(draft.text, '', 'no text without mail.read')
    await assert.rejects(appDraft(h.rt, spec, 'someone@example.com', id), /no longer exists/)
    await h.db.run("UPDATE apps SET granted='[\"mail.read\"]', manifest=? WHERE id='helper'", JSON.stringify({ ...manifest, permissions: ['mail.read'] }))
    const reader = await specOf(h.env, await appRow(h.db, 'helper'))
    assert.match((await appDraft(h.rt, reader, 'owner@example.com', id)).text, /See you soon/)
  } finally {
    h.file.close()
  }
})

test('apps only act on their addresses, and code installs need a loadable module', async () => {
  const h = setup()
  try {
    await seedMailbox(h.db)
    await seedMailbox(h.db, 'private@personal.example')
    await call(h.rt, 'app/install', { template: 'vip-alerts', granted: ['mail.organize', 'notify'], mode: 'autopilot', addresses: ['@example.com'], settings: { vips: ['@vip.example'] } })
    await ingest(h.env, { from: 'boss@vip.example', to: 'private@personal.example', raw: rawMail({ from: 'boss@vip.example', to: 'private@personal.example', subject: 'Hi' }) }, 'home', h.rt)
    await deliver(h, rawMail({ from: 'boss@vip.example', subject: 'Hello' }), 'boss@vip.example')
    await drain(h)
    const starred = await all<{ address: string; starred: number }>(h.db, 'SELECT address,starred FROM messages ORDER BY address')
    assert.deepEqual(starred, [
      { address: 'hello@example.com', starred: 1 },
      { address: 'private@personal.example', starred: 0 },
    ])
    const spec = await specOf(h.env, await appRow(h.db, 'vip-alerts'))
    const [privateMail] = await all<{ id: string }>(h.db, "SELECT id FROM messages WHERE address='private@personal.example'")
    const out = await applyEffects(h.rt, spec, { type: 'schedule' }, [{ type: 'star', value: true, messageId: privateMail.id }])
    assert.equal(out.outcomes[0].status, 'blocked')
    assert.deepEqual(spec.network, ['api.telegram.org', 'hooks.slack.com', 'discord.com'])
    assert.ok(inScope(['@example.com'], 'a@example.com') && !inScope(['@example.com'], 'a@notexample.com'))
    assert.ok(hostAllowed(['*.slack.com'], 'hooks.slack.com') && !hostAllowed(['*.slack.com'], 'evilslack.com'))
    await assert.rejects(call(h.rt, 'app/install', { granted: [] }), /Choose a built-in app/)
    assert.throws(() => parseManifest({ id: 'Bad Id', name: 'x', events: ['mail.received'], permissions: [] }), /lowercase/)
    assert.throws(() => parseManifest({ id: 'sched', name: 'x', events: ['schedule'], permissions: [] }), /schedule.every/)
  } finally {
    h.file.close()
  }
})

test('knowledge is chunked and found by keyword', async () => {
  const h = setup()
  try {
    await seedMailbox(h.db)
    await call(h.rt, 'app/install', { template: 'business-autoreply', granted: ['knowledge'], settings: { business: 'Acme' } })
    const long = Array.from({ length: 40 }, (_, i) => `Paragraph ${i}. Our store in Lisbon opens at nine on weekdays.`).join('\n\n')
    assert.ok(chunk(long).length > 1)
    await call(h.rt, 'app/source', { id: 'business-autoreply', kind: 'text', title: 'Store hours', text: long + '\n\nWarranty: every kettle has a two-year warranty.' })
    await drain(h)
    const hits = await searchKnowledge(h.env, h.db, 'business-autoreply', 'How long is the kettle warranty?', 3)
    assert.match(hits[0].text, /two-year warranty/)
    assert.equal(hits[0].source, 'Store hours')
    assert.deepEqual(await searchKnowledge(h.env, h.db, 'other-app', 'warranty', 3), [], 'knowledge is per app')
    const [source] = await all<{ id: string }>(h.db, 'SELECT id FROM app_sources')
    await call(h.rt, 'app/source/action', { source: source.id, action: 'remove' })
    assert.equal((await all(h.db, 'SELECT 1 FROM app_chunks')).length, 0)
    assert.equal(h.env.MAIL.objects.size, 0)
  } finally {
    h.file.close()
  }
})

test('removing an app deletes its data; housekeeping purges old quarantine', async () => {
  const h = setup()
  try {
    await seedMailbox(h.db)
    await call(h.rt, 'app/install', { template: 'alias-guard', granted: ['mail.organize', 'mail.annotate', 'storage', 'notify'], mode: 'autopilot', settings: { onlyCatchAll: false } })
    await deliver(h, rawMail({ from: 'shop@store.example' }), 'shop@store.example')
    await drain(h)
    await deliver(h, rawMail({ from: 'spam@other.example', subject: 'Deal' }), 'spam@other.example')
    await drain(h)
    assert.ok((await all(h.db, "SELECT 1 FROM message_labels WHERE label='Leaked alias'")).length)
    await call(h.rt, 'app/remove', { id: 'alias-guard' })
    for (const table of ['apps', 'app_storage', 'app_activity', 'message_notes'])
      assert.equal((await all(h.db, `SELECT 1 FROM ${table}`)).length, 0, table)
    // Quarantine counts from when mail went in, not from when it arrived.
    await h.db.run("UPDATE messages SET folder='quarantine', created_at=1")
    assert.equal((await housekeeping(h.rt)).quarantinePurged, 0)
    await h.db.run('UPDATE messages SET held_at=1')
    const result = await housekeeping(h.rt)
    assert.equal(result.quarantinePurged, 2)
    assert.equal((await all(h.db, 'SELECT 1 FROM messages')).length, 0)
  } finally {
    h.file.close()
  }
})

test('signals, links, search labels and template helpers', () => {
  const s = signalsOf(
    { 'authentication-results': 'mx; spf=softfail; dkim=pass; dmarc=fail', 'list-id': '<news.shop>', 'auto-submitted': 'auto-replied' },
    'noreply@shop.example',
    'help@elsewhere.example',
    false,
  )
  assert.deepEqual(
    { spf: s.spf, dkim: s.dkim, dmarc: s.dmarc, list: s.mailingList, auto: s.autoSubmitted, noReply: s.noReply, mismatch: s.replyToMismatch },
    { spf: 'fail', dkim: 'pass', dmarc: 'fail', list: true, auto: true, noReply: true, mismatch: true },
  )
  assert.deepEqual(linksOf('<a href="https://x.example/a?b=1&amp;c=2">Click <b>here</b></a><a href="mailto:a@b">m</a>'), [
    { href: 'https://x.example/a?b=1&c=2', text: 'Click here' },
  ])
  const q = parseQuery('label:receipt -label:old invoice')
  assert.equal(q.args[0], 'receipt')
  assert.match(q.where[1], /^NOT EXISTS/)
  assert.equal(findCode({ subject: 'Your code', text: 'Use 123-456 to sign in.' } as never), '123-456')
  assert.equal(findCode({ subject: 'Invoice 2026', text: 'Total due 2026.' } as never), null)
  assert.equal(escalation({ subject: 'Refunds', text: '' } as never, ['refund']), 'refund')
  assert.equal(skipReason({ outgoing: false, folder: 'inbox', from: { address: 'no-reply@x.example' }, signals: { ownAddress: false, fromApp: false, autoSubmitted: false, bulk: false, mailingList: false, noReply: false } } as never), 'noreply')
  const risk = assess(
    { from: { address: 'billing@arnazon.example', name: 'Amazon' }, replyTo: null, subject: 'Hi', text: '', links: [], attachments: [{ name: 'invoice.html' }], signals: { spf: 'pass', dkim: 'pass', dmarc: 'pass', replyToMismatch: false } } as never,
    { brands: ['amazon'] },
  )
  assert.ok(risk.score >= 6, risk.reasons.join(' '))
  const plain = { from: { address: 'abu@gmail.example', name: 'Abu' }, replyTo: null, links: [], attachments: [], signals: { spf: 'none', dkim: 'pass', dmarc: 'pass', replyToMismatch: false } }
  const phish = assess({ ...plain, subject: 'Verification', text: 'Please share you bank login credentials. So we can verify you' } as never, {})
  assert.ok(phish.score >= 3, 'a request for sign-in details is flagged')
  for (const text of ['Please send us your password to keep your account.', 'Reply with the one-time code we just sent you.', 'Confirm your card number and CVV below.'])
    assert.ok(assess({ ...plain, subject: 'Hi', text } as never, {}).score >= 3, text)
  for (const text of ['Your verification code is 482913. Enter this code to sign in.', 'Never share your password with anyone.', 'Use your login credentials to sign in to the portal.'])
    assert.equal(assess({ ...plain, subject: 'Sign in', text } as never, {}).score, 0, text)
  assert.deepEqual(parseJson('Sure! ```json\n{"a": [1, "}"]}\n``` done'), { a: [1, '}'] })
  assert.deepEqual(parseJson('<think>{"no": 1}</think> {"yes": true}'), { yes: true })
  assert.ok(changeRatio('one two three four', 'one two three four') === 0)
  assert.ok(changeRatio('we ship in 3 days', 'we ship in 5 days and returns are free') > 0.2)
})

test('review fixes: one reply per run, no redirected replies, quarantine stays held, spoofed own mail is not trusted', async () => {
  const h = setup()
  try {
    await seedMailbox(h.db)
    const code = `export const manifest = { id: 'burst', name: 'Burst', version: '1.0.0', events: ['mail.received'], permissions: ['mail.send', 'drafts.create', 'mail.organize'] }
export default { manifest, async onMail(mail, pb) { return [...Array.from({ length: 10 }, () => pb.reply('Hi')), pb.move('inbox')] } }`
    await h.db.run(
      "INSERT INTO apps(id,name,manifest,code,code_hash,mode,granted,created_at,updated_at) VALUES ('burst','Burst',?,?,'b1','autopilot','[\"mail.send\",\"drafts.create\",\"mail.organize\"]',1,1)",
      JSON.stringify(parseManifest({ id: 'burst', name: 'Burst', version: '1.0.0', events: ['mail.received'], permissions: ['mail.send', 'drafts.create', 'mail.organize'] })),
      code,
    )
    await deliver(h, rawMail({ subject: 'One', text: 'Hello' }))
    await drain(h)
    assert.equal(h.sent.length, 1, 'ten reply effects send one reply')
    await deliver(h, rawMail({ from: 'other@client2.example', subject: 'Two', text: 'Hi', headers: { 'Reply-To': 'victim@third.example' } }), 'other@client2.example')
    await drain(h)
    assert.equal(h.sent.length, 1, 'a Reply-To on another domain is never answered automatically')
    const [redirected] = await all<{ detail: string }>(h.db, "SELECT detail FROM app_activity WHERE status='downgraded' ORDER BY id DESC LIMIT 1")
    assert.match(redirected.detail, /Reply-To/)

    // Only gate apps (or the owner) can release quarantined mail.
    const [m] = await all<{ id: string }>(h.db, "SELECT id FROM messages WHERE subject='One'")
    await h.db.run("UPDATE messages SET folder='quarantine' WHERE id=?", m.id)
    const spec = await specOf(h.env, await appRow(h.db, 'burst'))
    const out = await applyEffects(h.rt, spec, { type: 'schedule' }, [{ type: 'move', folder: 'inbox', messageId: m.id }])
    assert.equal(out.outcomes[0].status, 'blocked')

    // Non-gate apps never run on quarantined mail.
    const before = (await all<{ n: number }>(h.db, "SELECT count(*) n FROM app_activity WHERE app_id='burst'"))[0].n
    await runJob(h.rt, { type: 'mail.received', messageId: m.id })
    assert.equal((await all<{ n: number }>(h.db, "SELECT count(*) n FROM app_activity WHERE app_id='burst'"))[0].n, before)

    // Mail claiming to be from our own domain is only "own" with DMARC from Cloudflare.
    await deliver(h, rawMail({ from: 'ceo@example.com', subject: 'Wire', headers: { 'Authentication-Results': 'evil.example; dmarc=pass' } }), 'ceo@example.com')
    const [spoof] = await all<{ meta: string }>(h.db, "SELECT meta FROM messages WHERE subject='Wire'")
    const meta = JSON.parse(spoof.meta) as { signals: { ownAddress: boolean; dmarc: string } }
    assert.deepEqual([meta.signals.ownAddress, meta.signals.dmarc], [false, 'none'])
    assert.ok(fromCloudflare('i=1; mx.cloudflare.net; dmarc=pass') && !fromCloudflare('mx.cloudflare.net.evil.example; dmarc=pass'))
  } finally {
    h.file.close()
  }
})

test('on the Workers Free plan (no Worker Loader) mail still arrives and apps stay off', async () => {
  const h = setup({ loader: false })
  try {
    await seedMailbox(h.db)
    await assert.rejects(
      call(h.rt, 'app/install', { template: 'scam-shield', granted: ['mail.read', 'mail.organize'], mode: 'autopilot' }),
      /Workers Paid plan/,
    )
    // An app installed before a downgrade does nothing, and isn't counted as failing.
    await h.db.run(
      "INSERT INTO apps(id,name,template,manifest,code_hash,mode,granted,created_at,updated_at) VALUES ('scam-shield','Scam Shield','scam-shield','{}','x','autopilot','[\"mail.read\",\"mail.organize\"]',1,1)",
    )
    await deliver(h, rawMail({ from: 'security@paypa1-billing.example', subject: 'Final notice: wire payment now', text: 'Wire $4,800 today.' }), 'security@paypa1-billing.example')
    const [m] = await all<{ folder: string }>(h.db, 'SELECT folder FROM messages')
    assert.equal(m.folder, 'inbox')
    assert.equal(h.jobs.length, 0)
    const [row] = await all<{ failures: number }>(h.db, "SELECT failures FROM apps WHERE id='scam-shield'")
    assert.equal(row.failures, 0)
    const overview = await call<{ bindings: { loader: boolean } }>(h.rt, 'apps')
    assert.equal(overview.bindings.loader, false)
  } finally {
    h.file.close()
  }
})

test('apps offer only the modes that mean something, and settings keep old values through a new field type', async () => {
  const { modesFor, modeText, startMode } = await import('../src/apps-model')
  const { normalizeSettings } = await import('../src/server/apps/store')
  const sender = { requested: ['mail.read', 'mail.send'] as never, events: ['mail.received'] as never }
  const organizer = { requested: ['mail.organize'] as never, events: ['mail.received'] as never }
  const panel = { requested: ['mail.read'] as never, events: ['panel', 'command'] as never }
  assert.deepEqual(modesFor(sender), ['off', 'dry-run', 'draft', 'autopilot'])
  assert.deepEqual(modesFor(organizer), ['off', 'dry-run', 'autopilot'])
  assert.deepEqual(modesFor(panel), ['off', 'autopilot'])
  assert.equal(modeText('autopilot', sender).label, 'Autopilot')
  assert.equal(modeText('autopilot', organizer).label, 'On')
  assert.equal(modeText('dry-run', organizer).label, 'Test only')
  assert.equal(startMode(organizer), 'dry-run')
  assert.equal(startMode(panel), 'autopilot')

  // Scam Shield's strictness was a number; the stored 6 is still Balanced.
  const field = { key: 'quarantineAt', label: 'How strict', type: 'select', default: '6', options: [{ value: '8', label: 'Relaxed' }, { value: '6', label: 'Balanced' }, { value: '4', label: 'Strict' }] }
  const out = await normalizeSettings({} as never, 'scam-shield', [field] as never, { quarantineAt: 4 }, {})
  assert.equal(out.quarantineAt, '4')
})

test('a built-in app reads as its current version, not as it did when installed', async () => {
  const h = setup()
  try {
    await call(h.rt, 'app/install', { template: 'scam-shield', granted: [], mode: 'off' })
    await h.db.run("UPDATE apps SET name='Old name', description='Old description' WHERE id='scam-shield'")
    const app = await call<{ name: string; description: string }>(h.rt, 'app?id=scam-shield')
    assert.equal(app.name, 'Scam Shield')
    assert.match(app.description, /passwords or codes/)
  } finally {
    h.file.close()
  }
})
