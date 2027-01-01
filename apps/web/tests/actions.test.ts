import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ingest, referencesOf, sendDraft } from '../src/server/mail'
import {
  act,
  emptyTrash,
  followUpOf,
  mailHousekeeping,
  setFollowUpReminder,
  wakeSnoozed,
  type ActInput,
} from '../src/server/actions'
import { messageRow, renderMessage } from '../src/server/content'
import { searchMessages } from '../src/server/search'
import { getDraft, newDraft, sendStoredDraft } from '../src/server/drafts'
import { rawMail, seedMailbox, setup } from './apps-harness'

type H = ReturnType<typeof setup>
const DAY = 86_400_000
const ME = 'hello@example.com'

const deliver = (h: H, raw: Uint8Array, from = 'ana@client.example') =>
  ingest(h.env, { from, to: ME, raw }, 'home', h.rt)
const folderOf = async (h: H, subject: string) =>
  (await h.db.all<{ folder: string }>('SELECT folder FROM messages WHERE subject=? ORDER BY created_at', subject)).map(
    (r) => r.folder,
  )
const list = (h: H, folder: Parameters<typeof searchMessages>[1]['folder'], query = '') =>
  searchMessages(h.db, { folder, query, page: 0, scope: '' }).then((r) => r.items)
const run = (h: H, input: ActInput, now?: number) => act(h.env as unknown as Env, h.db, input, now)
/** Runs the undo requests an action returned. */
const undo = async (h: H, steps: ActInput[]) => {
  for (const step of steps) await run(h, step)
}

/** A conversation: Ana writes, you reply, Ana writes again. */
async function conversation(h: H) {
  await seedMailbox(h.db)
  await deliver(h, rawMail({ from: 'ana@client.example', fromName: 'Ana', subject: 'Plans', messageId: '<a1@client.example>', text: 'First' }))
  const [first] = await h.db.all<{ id: string; thread_id: string }>("SELECT id,thread_id FROM messages WHERE subject='Plans'")
  await sendDraft(h.db, h.env.EMAIL as never, {
    id: crypto.randomUUID(),
    from: ME,
    to: 'ana@client.example',
    subject: 'Re: Plans',
    body: 'Sounds good',
    parent: first.id,
  })
  const [sent] = await h.db.all<{ internet_id: string }>("SELECT internet_id FROM messages WHERE folder='sent'")
  await deliver(
    h,
    rawMail({
      from: 'ana@client.example',
      fromName: 'Ana',
      subject: 'Re: Plans',
      messageId: '<a2@client.example>',
      text: 'Second',
      headers: { 'In-Reply-To': sent.internet_id, References: `<a1@client.example> ${sent.internet_id}` },
    }),
  )
  // A minute apart, in the order they were written.
  await h.db.run('UPDATE messages SET created_at=? - (3 - rowid) * 60000', Date.now())
  return first.thread_id
}

test('the list shows one row per conversation with its count, people and unread state', async () => {
  const h = setup()
  try {
    const thread = await conversation(h)
    const inbox = await list(h, 'inbox')
    assert.equal(inbox.length, 1)
    const [row] = inbox
    assert.equal(row.thread_id, thread)
    assert.equal(row.subject, 'Re: Plans', 'the newest message stands for it')
    assert.equal(row.count, 3, 'your reply counts too')
    assert.deepEqual(row.people, ['Ana', ''], 'Ana and you')
    assert.equal(row.unread, 1)
    assert.equal(row.muted, false)
    // Sent lists it once too, as your message.
    const sent = await list(h, 'sent')
    assert.equal(sent.length, 1)
    assert.equal(sent[0].folder, 'sent')
    // Search groups the same way.
    assert.equal((await list(h, 'inbox', 'plans in:all')).length, 1)
  } finally {
    h.file.close()
  }
})

test('read, star, archive, trash and restore act on whole conversations and undo exactly', async () => {
  const h = setup()
  try {
    const thread = await conversation(h)
    const threads = [thread]

    const read = await run(h, { action: 'read', threads })
    assert.equal(read.changed, 2)
    assert.equal((await list(h, 'inbox'))[0].unread, 0)
    // Unread marks the newest message you received.
    await run(h, { action: 'unread', threads })
    assert.deepEqual(
      (await h.db.all<{ unread: number }>("SELECT unread FROM messages WHERE thread_id=? AND folder='inbox' ORDER BY created_at", thread)).map((r) => r.unread),
      [0, 1],
    )
    await undo(h, read.undo)

    const star = await run(h, { action: 'star', threads })
    assert.equal(star.changed, 1, 'one star per conversation')
    assert.equal((await list(h, 'starred')).length, 1)
    await run(h, { action: 'unstar', threads })
    assert.equal((await list(h, 'starred')).length, 0)

    const archived = await run(h, { action: 'archive', threads })
    assert.deepEqual(await folderOf(h, 'Re: Plans'), ['sent', 'archive'])
    assert.equal((await list(h, 'inbox')).length, 0)
    await undo(h, archived.undo)
    assert.deepEqual(await folderOf(h, 'Plans'), ['inbox'])
    assert.deepEqual(await folderOf(h, 'Re: Plans'), ['sent', 'inbox'])

    // Trash takes everything, your reply included, and restores each to where it was.
    await run(h, { action: 'archive', ids: [(await h.db.all<{ id: string }>("SELECT id FROM messages WHERE subject='Plans'"))[0].id] })
    await run(h, { action: 'trash', threads })
    assert.deepEqual(await folderOf(h, 'Re: Plans'), ['trash', 'trash'])
    assert.equal((await list(h, 'trash'))[0].count, 3)
    assert.equal((await list(h, 'inbox', 'in:all')).length, 0, 'All Mail leaves out Trash')
    const held = await h.db.all<{ held_at: number | null }>('SELECT held_at FROM messages WHERE thread_id=?', thread)
    assert.ok(held.every((r) => r.held_at && r.held_at > Date.now() - 60_000), 'Trash starts its clock')
    await run(h, { action: 'restore', threads })
    assert.deepEqual(await folderOf(h, 'Plans'), ['archive'])
    assert.deepEqual(await folderOf(h, 'Re: Plans'), ['sent', 'inbox'])
    assert.ok((await h.db.all<{ held_at: number | null }>('SELECT held_at FROM messages WHERE thread_id=?', thread)).every((r) => r.held_at === null))
  } finally {
    h.file.close()
  }
})

test('delete forever removes rows and everything stored for them', async () => {
  const h = setup()
  try {
    const thread = await conversation(h)
    const bucket = (h.env.MAIL as unknown as { objects: Map<string, unknown> }).objects
    const raw = (await h.db.all<{ raw_key: string }>("SELECT raw_key FROM messages WHERE raw_key IS NOT NULL")).map((r) => r.raw_key)
    assert.ok(raw.every((k) => bucket.has(k)))
    // Rendered copies too, also those an earlier sanitizer version left.
    const { id } = (await h.db.all<{ id: string }>("SELECT id FROM messages WHERE subject='Plans'"))[0]
    await renderMessage(h.env as never, await messageRow(h.db, id), false)
    const cached = [...bucket.keys()].filter((k) => k.startsWith('cache/html/'))
    assert.equal(cached.length, 1)
    cached.push(cached[0].replace(/\/v\d+\//, '/v4/'))
    bucket.set(cached[1], bucket.get(cached[0]))
    await run(h, { action: 'label', threads: [thread], label: 'Trips' })
    // Only mail in Trash (or Quarantine) can be deleted for good.
    assert.equal((await run(h, { action: 'delete', threads: [thread] })).changed, 0)
    await run(h, { action: 'trash', threads: [thread] })
    const deleted = await run(h, { action: 'delete', threads: [thread] })
    assert.equal(deleted.changed, 3)
    assert.deepEqual(deleted.undo, [])
    assert.equal((await h.db.all('SELECT 1 FROM messages')).length, 0)
    assert.equal((await h.db.all('SELECT 1 FROM message_labels')).length, 0)
    assert.equal((await h.db.all('SELECT 1 FROM messages_fts')).length, 0)
    assert.ok([...raw, ...cached].every((k) => !bucket.has(k)))
  } finally {
    h.file.close()
  }
})

test('snooze hides a conversation until it is due, or until someone writes', async () => {
  const h = setup()
  try {
    const thread = await conversation(h)
    const now = Date.now()
    await assert.rejects(run(h, { action: 'snooze', threads: [thread], until: now - 1 }), /future/)
    const snoozed = await run(h, { action: 'snooze', threads: [thread], until: now + DAY })
    assert.equal(snoozed.changed, 2)
    assert.equal((await list(h, 'inbox')).length, 0)
    const [row] = await list(h, 'snoozed')
    assert.equal(row.snoozed_until, Math.round(now + DAY))
    await undo(h, snoozed.undo)
    assert.equal((await list(h, 'inbox')).length, 1)

    await run(h, { action: 'read', threads: [thread] })
    await run(h, { action: 'snooze', threads: [thread], until: now + DAY })
    assert.equal(await wakeSnoozed(h.db, now + DAY / 2), 0, 'not due yet')
    const wokeAt = now + DAY + 1
    assert.equal(await wakeSnoozed(h.db, wokeAt), 2)
    const [back] = await list(h, 'inbox')
    assert.equal(back.unread, 1, 'it comes back unread')
    assert.equal(back.woke_at, wokeAt, 'inbox row remembers when it woke from snooze')

    // Re-snoozing clears the previous wake timestamp, while undo restores it.
    const resnoozed = await run(h, { action: 'snooze', threads: [thread], until: now + 3 * DAY })
    await undo(h, resnoozed.undo)
    assert.equal((await list(h, 'inbox'))[0].woke_at, wokeAt, 'undo restores wake timestamp')

    // Manually unsnoozing or moving back from archive clears stale snooze indicators.
    await run(h, { action: 'snooze', threads: [thread], until: now + 3 * DAY })
    await run(h, { action: 'unsnooze', threads: [thread] })
    assert.equal((await list(h, 'inbox'))[0].woke_at, null)

    await run(h, { action: 'snooze', threads: [thread], until: now + 4 * DAY })
    await wakeSnoozed(h.db, now + 4 * DAY + 1)
    assert.equal((await list(h, 'inbox'))[0].woke_at, now + 4 * DAY + 1)
    await run(h, { action: 'archive', threads: [thread] })
    await run(h, { action: 'inbox', threads: [thread] })
    assert.equal((await list(h, 'inbox'))[0].woke_at, null)

    // A new message brings a snoozed conversation back at once, without a snoozed badge on the new reply.
    await run(h, { action: 'snooze', threads: [thread], until: now + 7 * DAY })
    await deliver(h, rawMail({ from: 'ana@client.example', subject: 'Re: Plans', messageId: '<a3@client.example>', headers: { 'In-Reply-To': '<a2@client.example>' } }))
    assert.deepEqual((await h.db.all<{ folder: string }>("SELECT folder FROM messages WHERE thread_id=? AND folder<>'sent'", thread)).map((r) => r.folder), ['inbox', 'inbox', 'inbox'])
    assert.equal((await list(h, 'inbox'))[0].woke_at, null)
  } finally {
    h.file.close()
  }
})

test('a woken conversation lists above newer mail', async () => {
  const h = setup()
  try {
    const thread = await conversation(h)
    const now = Date.now()
    await run(h, { action: 'snooze', threads: [thread], until: now + DAY })
    await deliver(h, rawMail({ from: 'bo@else.example', subject: 'Later news', messageId: '<b1@else.example>' }), 'bo@else.example')
    await wakeSnoozed(h.db, now + 2 * DAY)
    assert.deepEqual((await list(h, 'inbox')).map((r) => r.subject), ['Re: Plans', 'Later news'])
  } finally {
    h.file.close()
  }
})

test('mute keeps new replies out of the inbox until unmuted', async () => {
  const h = setup()
  try {
    const thread = await conversation(h)
    const muted = await run(h, { action: 'mute', threads: [thread] })
    assert.equal((await list(h, 'inbox')).length, 0, 'muting archives it')
    assert.equal((await list(h, 'archive'))[0].muted, true)
    assert.equal((await list(h, 'archive', 'is:muted')).length, 1)
    await deliver(h, rawMail({ from: 'ana@client.example', subject: 'Re: Plans', messageId: '<a3@client.example>', headers: { 'In-Reply-To': '<a2@client.example>' } }))
    assert.equal((await list(h, 'inbox')).length, 0, 'the reply skips the inbox')
    const [latest] = await h.db.all<{ folder: string; unread: number }>("SELECT folder,unread FROM messages WHERE internet_id='<a3@client.example>'")
    assert.deepEqual({ ...latest }, { folder: 'archive', unread: 1 })
    await undo(h, muted.undo)
    await deliver(h, rawMail({ from: 'ana@client.example', subject: 'Re: Plans', messageId: '<a4@client.example>', headers: { 'In-Reply-To': '<a3@client.example>' } }))
    assert.equal((await list(h, 'inbox')).length, 1)
  } finally {
    h.file.close()
  }
})

test('blocked senders go straight to Trash, by address or domain, and can be unblocked', async () => {
  const h = setup()
  try {
    const thread = await conversation(h)
    await assert.rejects(run(h, { action: 'block', pattern: '@example.com' }), /your own/)
    await assert.rejects(run(h, { action: 'block', pattern: 'not an address' }), /Block an address/)
    const blocked = await run(h, { action: 'block', pattern: 'Ana@Client.example', existing: true })
    assert.equal(blocked.changed, 3, 'the block, and both of her messages')
    assert.deepEqual(await folderOf(h, 'Re: Plans'), ['sent', 'trash'], 'your reply stays')
    await deliver(h, rawMail({ from: 'ana@client.example', subject: 'Again', messageId: '<a9@client.example>' }))
    const [again] = await h.db.all<{ folder: string; unread: number; prior_folder: string }>("SELECT folder,unread,prior_folder FROM messages WHERE subject='Again'")
    assert.deepEqual({ ...again }, { folder: 'trash', unread: 0, prior_folder: 'inbox' })
    // Undo unblocks and puts her mail back.
    await undo(h, blocked.undo)
    assert.deepEqual(await folderOf(h, 'Re: Plans'), ['sent', 'inbox'])
    assert.equal((await h.db.all('SELECT 1 FROM blocked_senders')).length, 0)

    await run(h, { action: 'block', pattern: '@client.example' })
    await deliver(h, rawMail({ from: 'zed@client.example', subject: 'Domain', messageId: '<z1@client.example>' }), 'zed@client.example')
    assert.deepEqual(await folderOf(h, 'Domain'), ['trash'])
    await run(h, { action: 'unblock', pattern: '@client.example' })
    await deliver(h, rawMail({ from: 'zed@client.example', subject: 'Domain 2', messageId: '<z2@client.example>' }), 'zed@client.example')
    assert.deepEqual(await folderOf(h, 'Domain 2'), ['inbox'])
    assert.ok(thread)
  } finally {
    h.file.close()
  }
})

test('report spam moves to Quarantine with a spam label; not spam brings it back', async () => {
  const h = setup()
  try {
    const thread = await conversation(h)
    const spam = await run(h, { action: 'spam', threads: [thread] })
    assert.deepEqual(await folderOf(h, 'Re: Plans'), ['sent', 'quarantine'])
    const [row] = await list(h, 'quarantine')
    assert.deepEqual(row.labels, ['spam'])
    await undo(h, spam.undo)
    assert.deepEqual(await folderOf(h, 'Re: Plans'), ['sent', 'inbox'])
    assert.deepEqual((await list(h, 'inbox'))[0].labels, [])
    await run(h, { action: 'spam', threads: [thread] })
    await run(h, { action: 'notspam', threads: [thread] })
    assert.deepEqual(await folderOf(h, 'Plans'), ['inbox'])
    assert.deepEqual((await list(h, 'inbox'))[0].labels, [])
  } finally {
    h.file.close()
  }
})

test('labels apply to a conversation and undo removes only what was added', async () => {
  const h = setup()
  try {
    const thread = await conversation(h)
    const [first] = await h.db.all<{ id: string }>("SELECT id FROM messages WHERE subject='Plans'")
    await run(h, { action: 'label', ids: [first.id], label: 'Trips' })
    const added = await run(h, { action: 'label', threads: [thread], label: 'Trips' })
    assert.equal(added.changed, 2)
    await undo(h, added.undo)
    assert.deepEqual((await h.db.all<{ message_id: string }>("SELECT message_id FROM message_labels")).map((r) => r.message_id), [first.id])
    await assert.rejects(run(h, { action: 'label', threads: [thread], label: '' }), /1 to 40/)
  } finally {
    h.file.close()
  }
})

test('Trash and Quarantine empty themselves counted from when mail went in', async () => {
  const h = setup()
  try {
    const thread = await conversation(h)
    // Old mail only just moved to Trash stays for the full 30 days.
    await h.db.run('UPDATE messages SET created_at=? WHERE thread_id=?', Date.now() - 90 * DAY, thread)
    await run(h, { action: 'trash', threads: [thread] })
    assert.equal((await mailHousekeeping(h.env as unknown as Env, h.db)).trashPurged, 0)
    const later = await mailHousekeeping(h.env as unknown as Env, h.db, Date.now() + 31 * DAY)
    assert.equal(later.trashPurged, 3)
    assert.equal((await h.db.all('SELECT 1 FROM messages')).length, 0)
  } finally {
    h.file.close()
  }
})

test('Empty Trash deletes only the inboxes on screen', async () => {
  const h = setup()
  try {
    for (const [i, address] of ['a@one.example', 'b@one.example', 'c@two.example', 'd@three.example'].entries()) {
      await seedMailbox(h.db, address)
      for (const folder of ['trash', 'inbox'])
        await h.db.run(
          "INSERT INTO messages(id,address,folder,sender,recipient,subject,body,created_at,thread_id) VALUES(?,?,?,'x@y.example',?,'Hi','',?,?)",
          folder + i,
          address,
          folder,
          address,
          i,
          folder + i,
        )
    }
    const left = async () => (await h.db.all<{ address: string }>("SELECT address FROM messages WHERE folder='trash' ORDER BY id")).map((r) => r.address)
    const empty = (scope?: string) => emptyTrash(h.env as unknown as Env, h.db, scope)
    assert.equal(await empty('nobody@one.example'), 0)
    assert.equal(await empty('b@one.example'), 1)
    assert.deepEqual(await left(), ['a@one.example', 'c@two.example', 'd@three.example'])
    assert.equal(await empty('a@one.example,@two.example'), 2)
    assert.deepEqual(await left(), ['d@three.example'])
    assert.equal(await empty(), 1)
    assert.equal((await h.db.all("SELECT 1 FROM messages WHERE folder='inbox'")).length, 4, 'other folders stay')
  } finally {
    h.file.close()
  }
})

test('reply all reaches everyone but you; forward keeps the attachments and the conversation', async () => {
  const h = setup()
  try {
    await seedMailbox(h.db)
    await seedMailbox(h.db, 'team@example.com')
    const boundary = 'b-' + crypto.randomUUID()
    const raw = new TextEncoder().encode(
      [
        'From: "Ana" <ana@client.example>',
        'To: hello@example.com, bo@client.example',
        'Cc: cy@other.example, team@example.com',
        'Subject: Contract',
        'Message-ID: <c1@client.example>',
        'Date: Sat, 28 Nov 2026 10:00:00 +0000',
        'MIME-Version: 1.0',
        `Content-Type: multipart/mixed; boundary="${boundary}"`,
        '',
        `--${boundary}`,
        'Content-Type: text/plain; charset=utf-8',
        '',
        'Please sign.',
        `--${boundary}`,
        'Content-Type: application/pdf; name="contract.pdf"',
        'Content-Disposition: attachment; filename="contract.pdf"',
        'Content-Transfer-Encoding: base64',
        '',
        btoa('%PDF-1.4 contract'),
        `--${boundary}--`,
        '',
      ].join('\r\n'),
    )
    await deliver(h, raw)
    const [m] = await h.db.all<{ id: string; thread_id: string }>("SELECT id,thread_id FROM messages WHERE subject='Contract'")

    const reply = await newDraft(h.env, h.db, 'owner@example.com', { parent: m.id })
    assert.equal(reply.to, 'ana@client.example')
    assert.equal(reply.cc, '')
    assert.equal(reply.subject, 'Re: Contract')
    assert.equal(reply.parent, m.id)

    const all = await newDraft(h.env, h.db, 'owner@example.com', { parent: m.id, mode: 'replyAll' })
    assert.equal(all.to, 'ana@client.example')
    assert.equal(all.cc, 'bo@client.example, cy@other.example', 'neither of your addresses')

    const forward = await newDraft(h.env, h.db, 'owner@example.com', { parent: m.id, mode: 'forward' })
    assert.equal(forward.to, '')
    assert.equal(forward.subject, 'Fwd: Contract')
    assert.equal(forward.parent, undefined, 'not a reply')
    assert.equal(forward.forward, m.id)
    assert.match(forward.html, /Forwarded message[\s\S]*ana@client\.example[\s\S]*Please sign/)
    assert.deepEqual(forward.attachments.map((a) => [a.name, a.type]), [['contract.pdf', 'application/pdf']])

    // Sent, the forward joins the conversation without reply headers.
    await h.db.run(
      "UPDATE drafts SET content=json_set(content,'$.to','dee@far.example') WHERE id=?",
      forward.id,
    )
    await sendStoredDraft(h.env as unknown as Env, h.db, 'owner@example.com', forward.id, h.env.EMAIL as never)
    const [copy] = await h.db.all<{ thread_id: string; folder: string }>('SELECT thread_id,folder FROM messages WHERE id=?', forward.id)
    assert.deepEqual({ ...copy }, { thread_id: m.thread_id, folder: 'sent' })
    const delivered = h.sent.at(-1) as { headers?: Record<string, string>; attachments?: { filename: string }[] }
    assert.equal(delivered.headers?.['In-Reply-To'], undefined)
    assert.deepEqual(delivered.attachments?.map((a) => a.filename), ['contract.pdf'])
    await assert.rejects(getDraft(h.db, 'owner@example.com', forward.id), /no longer exists/)

    // Replying to your own message goes to the people you wrote to.
    const own = await newDraft(h.env, h.db, 'owner@example.com', { parent: forward.id })
    assert.equal(own.to, 'dee@far.example')
  } finally {
    h.file.close()
  }
})

test('a reply carries the whole References chain so other mail apps thread it', async () => {
  const h = setup()
  try {
    await conversation(h)
    const [latest] = await h.db.all<{ id: string; internet_id: string }>(
      "SELECT id,internet_id FROM messages WHERE internet_id='<a2@client.example>'",
    )
    const [sent] = await h.db.all<{ internet_id: string }>("SELECT internet_id FROM messages WHERE folder='sent'")
    assert.deepEqual(await referencesOf(h.db, latest.id), ['<a1@client.example>', sent.internet_id, '<a2@client.example>'])
    // Without a stored References header, powerbox follows In-Reply-To.
    await h.db.run("UPDATE messages SET meta=NULL WHERE id=?", latest.id)
    assert.deepEqual(await referencesOf(h.db, latest.id), ['<a1@client.example>', sent.internet_id, '<a2@client.example>'])
    const before = h.sent.length
    await sendDraft(h.db, h.env.EMAIL as never, { id: crypto.randomUUID(), from: ME, to: 'ana@client.example', subject: 'Re: Plans', body: 'Yes', parent: latest.id })
    const header = (h.sent[before] as { headers?: Record<string, string> }).headers
    assert.equal(header?.['In-Reply-To'], '<a2@client.example>')
    assert.equal(header?.References, `<a1@client.example> ${sent.internet_id} <a2@client.example>`)
  } finally {
    h.file.close()
  }
})

test('follow-up reminders resurface unanswered threads, cancel on reply, and undo cleanly', async () => {
  const h = setup()
  try {
    await seedMailbox(h.db)
    const now = Date.now()

    // 1. Outbound-only thread with a follow-up reminder stays in Sent until due, then surfaces in Inbox.
    const outbound = await sendDraft(h.db, h.env.EMAIL as never, {
      id: crypto.randomUUID(),
      from: ME,
      to: 'prospect@client.example',
      subject: 'Proposal',
      body: 'Checking in',
    })
    const remindAt = now + 2 * DAY
    await setFollowUpReminder(h.db, {
      threadId: outbound.threadId,
      address: ME,
      messageId: outbound.id,
      remindAt,
      now,
    })
    assert.equal(await followUpOf(h.db, outbound.threadId), remindAt)
    assert.equal((await list(h, 'inbox')).length, 0)
    assert.equal((await list(h, 'sent')).length, 1)
    assert.equal(await wakeSnoozed(h.db, now + DAY), 0, 'not due yet')

    const wokeAt = remindAt + 1
    assert.equal(await wakeSnoozed(h.db, wokeAt), 1)
    assert.equal(await followUpOf(h.db, outbound.threadId), null)
    const inboxAfterWake = await list(h, 'inbox')
    assert.equal(inboxAfterWake.length, 1)
    assert.equal(inboxAfterWake[0].subject, 'Proposal')
    assert.equal(inboxAfterWake[0].unread, 1)
    assert.equal(inboxAfterWake[0].woke_at, wokeAt)
    assert.equal((await list(h, 'sent')).length, 1, 'still visible in Sent while surfaced in Inbox')

    // Archiving a woken sent-only thread returns it to Sent and clears woke_at; Undo brings it back.
    const archived = await run(h, { action: 'archive', threads: [outbound.threadId] })
    assert.equal((await list(h, 'inbox')).length, 0)
    assert.equal((await list(h, 'sent')).length, 1)
    await undo(h, archived.undo)
    assert.equal((await list(h, 'inbox')).length, 1)
    await run(h, { action: 'archive', threads: [outbound.threadId] })

    // 2. A reply arriving before remindAt cancels the reminder automatically.
    const thread = await conversation(h)
    await run(h, { action: 'archive', threads: [thread] })
    const [sentRow] = await h.db.all<{ id: string; internet_id: string }>(
      "SELECT id,internet_id FROM messages WHERE thread_id=? AND folder='sent'",
      thread,
    )
    await setFollowUpReminder(h.db, {
      threadId: thread,
      address: ME,
      messageId: sentRow.id,
      remindAt: now + 3 * DAY,
      now,
    })
    assert.equal(await followUpOf(h.db, thread), now + 3 * DAY)
    await deliver(
      h,
      rawMail({
        from: 'ana@client.example',
        subject: 'Re: Plans',
        messageId: '<a-reply@client.example>',
        text: 'Got it!',
        headers: { 'In-Reply-To': sentRow.internet_id },
      }),
    )
    assert.equal(await followUpOf(h.db, thread), null, 'reply cancels follow-up reminder')

    // 3. Manual remind/unremind via act() supports Undo and wakes an archived thread if nobody replies.
    await run(h, { action: 'archive', threads: [thread] })
    const setRes = await run(h, { action: 'remind', threads: [thread], until: now + 5 * DAY }, now)
    assert.equal(setRes.changed, 1)
    assert.equal(await followUpOf(h.db, thread), now + 5 * DAY)
    const cancelRes = await run(h, { action: 'unremind', threads: [thread] }, now)
    assert.equal(cancelRes.changed, 1)
    assert.equal(await followUpOf(h.db, thread), null)
    await undo(h, cancelRes.undo)
    assert.equal(await followUpOf(h.db, thread), now + 5 * DAY)

    const wake2 = now + 5 * DAY + 1
    assert.equal(await wakeSnoozed(h.db, wake2), 1)
    const [back] = await list(h, 'inbox')
    assert.equal(back.thread_id, thread)
    assert.equal(back.unread, 1)
    assert.equal(back.woke_at, wake2)
  } finally {
    h.file.close()
  }
})
