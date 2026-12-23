import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isOpen, placementOf, closeDraft } from '../src/ui/compose-store'
import { undoSend } from '../src/ui/preferences'
import { isPending, queueSend, takeFailure, undo } from '../src/ui/send-queue'

const calls: { path: string; body: unknown }[] = []
let reply: () => Response = () => Response.json({ ok: true })
globalThis.fetch = (async (path: string, init?: RequestInit) => {
  calls.push({
    path,
    body: init?.body ? JSON.parse(String(init.body)) : undefined,
  })
  return reply()
}) as typeof fetch
const tick = (ms = 0) => new Promise((done) => setTimeout(done, ms))
const id = () => crypto.randomUUID()

test('a sent message waits for the Undo send delay, then goes once', async () => {
  undoSend.set('0')
  const draft = id()
  let sent = 0
  queueSend(placementOf(draft), { onSent: () => sent++ })
  assert.equal(isPending(draft), true)
  await tick(20)
  assert.deepEqual(calls.splice(0), [
    { path: '/api/send', body: { id: draft, force: false } },
  ])
  assert.equal(sent, 1)
  assert.equal(isPending(draft), false)
})

test('Undo keeps the message as a draft, open where it was, and nothing is sent', async () => {
  undoSend.set('5')
  const draft = id()
  queueSend(placementOf(draft))
  undo(draft)
  assert.equal(isPending(draft), false)
  assert.equal(isOpen(draft), true)
  closeDraft(draft)
  await tick(20)
  assert.deepEqual(calls.splice(0), [])
})

test('a send that fails reopens the draft with its reason, and offers Send anyway when an app flagged it', async () => {
  undoSend.set('0')
  const draft = id()
  reply = () =>
    Response.json(
      { error: 'Scam shield: This looks like a scam.', warnings: [{}] },
      { status: 409 },
    )
  queueSend(placementOf(draft))
  await tick(20)
  assert.equal(isOpen(draft), true)
  assert.deepEqual(takeFailure(draft), {
    message: 'Scam shield: This looks like a scam.',
    flagged: true,
  })
  assert.equal(takeFailure(draft), null, 'shown once')
  closeDraft(draft)
  calls.length = 0
  reply = () => Response.json({ ok: true })
})
