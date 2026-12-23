import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seedMailbox, setup } from './apps-harness'
import { Problem } from '../src/server/access'
import { createApiKey, revokeApiKey } from '../src/server/api-keys'
import { listAudit } from '../src/server/audit'
import {
  composeDraft,
  deleteDraft,
  embeddedImages,
  getDraft,
  listDrafts,
  saveDraft,
  sendStoredDraft,
  unschedule,
  deleteUpload,
} from '../src/server/drafts'
import { cloudflareTransport } from '../src/server/transport'
import {
  listScheduled,
  nextDue,
  scheduleDraft,
  sendDue,
} from '../src/server/schedule'

const OWNER = 'owner@example.com'
const FROM = 'hello@example.com'
const actor = { email: OWNER, admin: true, send: true }
const MIN = 60_000
const HOUR = 60 * MIN

async function box() {
  const s = setup()
  await seedMailbox(s.db, FROM)
  const draft = async (over: Partial<Parameters<typeof saveDraft>[2]> = {}) => {
    const id = crypto.randomUUID()
    await saveDraft(
      s.db,
      OWNER,
      {
        id,
        from: FROM,
        to: 'ana@acme.example',
        cc: '',
        bcc: '',
        subject: 'Hello',
        html: '<p>Good morning</p>',
        ...over,
      },
      null,
    )
    return id
  }
  /** Makes the next sends fail with a Cloudflare code, or an unclear error. */
  const failWith = (code: string | null) => {
    ;(s.env.EMAIL as unknown as { send: unknown }).send = async () => {
      throw code
        ? Object.assign(new Error(code), { code })
        : new Error('connection lost')
    }
  }
  return { ...s, draft, failWith }
}
const status = (code: number) => (e: unknown) =>
  e instanceof Problem && e.status === code

test('a scheduled message goes out once, at its time', async () => {
  const { db, env, sent, draft } = await box()
  const now = Date.now()
  const id = await draft()
  await scheduleDraft(env, db, actor, { id, at: now + HOUR }, undefined, now)
  assert.equal(await nextDue(db), now + HOUR)
  assert.equal((await listDrafts(db, OWNER)).length, 0, 'not among drafts')
  assert.equal((await listScheduled(db, OWNER))[0].sendAt, now + HOUR)

  assert.equal(await sendDue(env, db, () => now + HOUR - 1), 0)
  assert.equal(sent.length, 0)
  // The hub's alarm and the cron at the same moment.
  const after: string[] = []
  await Promise.all(
    [1, 2, 3].map(() =>
      sendDue(
        env,
        db,
        () => now + HOUR,
        async (x) => after.push(x),
      ),
    ),
  )
  assert.equal(sent.length, 1)
  assert.deepEqual(after, [id])
  assert.equal(await nextDue(db), null)
  assert.equal((await listScheduled(db, OWNER)).length, 0)
  const [message] = await db.all<{ folder: string }>(
    'SELECT folder FROM messages WHERE id=?',
    id,
  )
  assert.equal(message.folder, 'sent')
  const [entry] = (await listAudit(db, {})).items
  assert.deepEqual(
    [entry.action, entry.via, entry.status],
    ['mail.send', 'schedule', 'ok'],
  )
})

test('times and drafts that can’t work are refused when scheduling', async () => {
  const { db, env, draft } = await box()
  const now = Date.now()
  const at = now + HOUR
  const go = async (id: string, time = at, who = actor, version?: number) =>
    scheduleDraft(env, db, who, { id, at: time, version }, undefined, now)
  const id = await draft()
  await assert.rejects(go(id, now - HOUR), status(400))
  await assert.rejects(go(id, NaN), status(400))
  await assert.rejects(go(id, now + 400 * 24 * HOUR), status(400))
  await assert.rejects(go(id, at, { ...actor, send: false }), status(403))
  await assert.rejects(go(id, at, actor, 9), status(409))
  await assert.rejects(
    go(id, at, { ...actor, email: 'eve@example.com' }),
    status(404),
  )
  await assert.rejects(go(await draft({ to: '' })), status(400))
  await assert.rejects(go(await draft({ to: 'not@valid' })), status(400))
  await assert.rejects(go(await draft({ html: '<p> </p>' })), status(400))
  await assert.rejects(
    go(await draft({ from: 'gone@example.com' })),
    status(403),
  )
  assert.equal((await listScheduled(db, OWNER)).length, 0)
  // A clock a little behind still means now.
  await go(id, now - 1000)
  assert.equal(await nextDue(db), now)
})

test('a scheduled draft is locked until it’s cancelled', async () => {
  const { db, env, draft } = await box()
  const id = await draft()
  await db.run(
    "INSERT INTO uploads(id,owner,draft_id,name,type,size,created_at) VALUES ('u1',?,?,'a.txt','text/plain',1,1)",
    OWNER,
    id,
  )
  const {
    version,
    attachments: _,
    updatedAt: __,
    ...content
  } = await getDraft(db, OWNER, id)
  await scheduleDraft(env, db, actor, { id, at: Date.now() + HOUR })
  await assert.rejects(saveDraft(db, OWNER, content, version), status(409))
  await assert.rejects(deleteUpload(env, db, OWNER, 'u1'), status(409))
  assert.equal((await getDraft(db, OWNER, id)).scheduled?.state, 'scheduled')
  // Someone else can't cancel it.
  assert.equal(
    await unschedule(db, 'eve@example.com', id).catch(() => false),
    false,
  )
  assert.equal((await listScheduled(db, OWNER)).length, 1)
  assert.equal(await unschedule(db, OWNER, id), true)
  await saveDraft(db, OWNER, content, version)
  assert.equal((await listDrafts(db, OWNER)).length, 1)
  // Deleting a scheduled draft takes it off the schedule.
  await scheduleDraft(env, db, actor, { id, at: Date.now() + HOUR })
  await deleteDraft(env, db, OWNER, id)
  assert.equal(await nextDue(db), null)
})

test('sending a scheduled draft now takes it off the schedule', async () => {
  const { db, env, sent, draft } = await box()
  const id = await draft()
  const at = Date.now() + HOUR
  await scheduleDraft(env, db, actor, { id, at })
  await sendStoredDraft(env, db, OWNER, id, cloudflareTransport(env.EMAIL))
  await sendDue(env, db, () => at)
  assert.equal(sent.length, 1)
  // While powerbox is sending it, no one else can.
  const other = await draft()
  await scheduleDraft(env, db, actor, { id: other, at })
  await db.run("UPDATE scheduled_sends SET state='sending', next_at=?", at)
  await assert.rejects(
    sendStoredDraft(env, db, OWNER, other, cloudflareTransport(env.EMAIL)),
    status(409),
  )
  await assert.rejects(
    scheduleDraft(env, db, actor, { id: other, at }),
    status(409),
  )
})

test('a passing failure is retried, a lasting one is kept with its reason', async () => {
  const { db, env, failWith, draft } = await box()
  const now = Date.now()
  const id = await draft()
  await scheduleDraft(env, db, actor, { id, at: now }, undefined, now)
  failWith('E_RATE_LIMIT_EXCEEDED')
  await sendDue(env, db, () => now)
  let [item] = await listScheduled(db, OWNER)
  assert.equal(item.state, 'scheduled')
  assert.equal(item.retryAt, now + 5 * MIN)
  assert.match(item.error!, /too fast/)
  failWith('E_RECIPIENT_SUPPRESSED')
  await sendDue(env, db, () => now + 5 * MIN)
  ;[item] = await listScheduled(db, OWNER)
  assert.equal(item.state, 'failed')
  assert.match(item.error!, /suppression list/)
  assert.doesNotMatch(item.error!, /draft is unchanged/)
  assert.equal(await nextDue(db), null)
  assert.equal((await getDraft(db, OWNER, id)).subject, 'Hello')
  // A new time starts it over.
  await scheduleDraft(env, db, actor, { id, at: now + HOUR }, undefined, now)
  ;[item] = await listScheduled(db, OWNER)
  assert.deepEqual(
    [item.state, item.error, item.retryAt],
    ['scheduled', null, null],
  )
})

test('retries stop, and a message is never sent hours late', async () => {
  const { db, env, sent, failWith, draft } = await box()
  let now = Date.now()
  const start = now
  await scheduleDraft(
    env,
    db,
    actor,
    { id: await draft(), at: now },
    undefined,
    now,
  )
  const send = env.EMAIL
  failWith('E_DAILY_LIMIT_EXCEEDED')
  for (let next = await nextDue(db); next !== null; next = await nextDue(db)) {
    now = next
    await sendDue(env, db, () => now)
  }
  assert.ok(now - start <= 6 * HOUR)
  assert.equal((await listScheduled(db, OWNER))[0].state, 'failed')
  // powerbox was down when it was due.
  const late = setup()
  await seedMailbox(late.db, FROM)
  Object.assign(send, late.env.EMAIL)
  const id = await draft()
  await scheduleDraft(env, db, actor, { id, at: start }, undefined, start)
  await sendDue(env, db, () => start + 7 * HOUR)
  assert.equal(sent.length, 0)
  const item = (await listScheduled(db, OWNER)).find((x) => x.id === id)!
  assert.equal(item.state, 'failed')
  assert.match(item.error!, /on time/)
})

test('an unclear result waits in the Outbox and isn’t sent again', async () => {
  const { db, env, failWith, draft } = await box()
  const now = Date.now()
  const id = await draft()
  await scheduleDraft(env, db, actor, { id, at: now }, undefined, now)
  failWith(null)
  await sendDue(env, db, () => now)
  const [message] = await db.all<{ folder: string; delivery: string }>(
    'SELECT folder,delivery FROM messages WHERE id=?',
    id,
  )
  assert.deepEqual(
    { ...message },
    { folder: 'outbox', delivery: 'unconfirmed' },
  )
  assert.equal(await nextDue(db), null)
})

test('a send that was cut off is settled by how far it got', async () => {
  const { db, env, sent, draft } = await box()
  const now = Date.now()
  const lost = await draft()
  const halfway = await draft()
  for (const id of [lost, halfway])
    await scheduleDraft(env, db, actor, { id, at: now }, undefined, now)
  await db.run(
    "UPDATE scheduled_sends SET state='sending', next_at=?",
    now + 10 * MIN,
  )
  await db.run(
    `INSERT INTO messages(id,address,folder,sender,recipient,subject,body,created_at,unread,delivery,thread_id)
     VALUES (?,?,'outbox',?,'ana@acme.example','Hello','x',?,0,'submitting',?)`,
    halfway,
    FROM,
    FROM,
    now,
    halfway,
  )
  await sendDue(env, db, () => now + 9 * MIN)
  assert.equal(sent.length, 0, 'still held by the first attempt')
  await sendDue(env, db, () => now + 10 * MIN)
  assert.equal(sent.length, 1, 'only the one that never left')
  const [message] = await db.all<{ delivery: string }>(
    'SELECT delivery FROM messages WHERE id=?',
    halfway,
  )
  assert.equal(message.delivery, 'unconfirmed')
  assert.equal(await nextDue(db), null)
})

test('people and keys that lost access don’t send', async () => {
  const { db, env, sent, draft } = await box()
  const now = Date.now()
  const { key } = await createApiKey(db, actor, {
    name: 'Bot',
    mode: 'send-guarded',
  })
  await scheduleDraft(env, db, actor, { id: await draft(), at: now }, key, now)
  await revokeApiKey(db, key.id)
  await sendDue(env, db, () => now)
  assert.match((await listScheduled(db, OWNER))[0].error!, /revoked/)
  // The address was turned off after scheduling.
  const id = await draft()
  await scheduleDraft(env, db, actor, { id, at: now }, undefined, now)
  await db.run('UPDATE addresses SET active=0')
  await sendDue(env, db, () => now)
  await db.run('UPDATE addresses SET active=1')
  // The person left.
  await scheduleDraft(env, db, actor, { id, at: now }, undefined, now)
  env.OWNER_EMAIL = 'someone-else@example.com'
  await sendDue(env, db, () => now)
  const item = (await listScheduled(db, OWNER)).find((x) => x.id === id)!
  assert.match(item.error!, /no longer has access/)
  assert.equal(sent.length, 0)
})

test('a picture in the signature is sent as an inline attachment', async () => {
  const { db, env, draft } = await box()
  const pixel = 'iVBORw0KGgo='
  const img = `<img alt="Logo" src="data:image/png;base64,${pixel}">`
  const { html, images } = embeddedImages(img + img, 5)
  assert.equal(images.length, 1, 'the same picture is sent once')
  assert.equal(html.match(/src="cid:/g)?.length, 2)
  assert.equal(embeddedImages(img, 0).images.length, 0)
  const id = await draft({ html: '<p>Hi</p>' + img })
  const composed = await composeDraft(db, await getDraft(db, OWNER, id))
  assert.equal(composed.images[0].type, 'image/png')
  await sendStoredDraft(env, db, OWNER, id, cloudflareTransport(env.EMAIL))
})
