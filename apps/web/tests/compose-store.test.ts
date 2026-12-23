import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Identity } from '../src/model'

const kept = new Map<string, string>()
Object.defineProperty(globalThis, 'localStorage', {
  value: {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => kept.set(key, value),
  },
  configurable: true,
})
const calls: string[] = []
globalThis.fetch = (async (path: string) => {
  calls.push(path)
  return Response.json({})
}) as typeof fetch

const identity = (address: string, signature: string | null) =>
  ({ address, signature, display_name: null, source: 'manual', active: 1 }) as Identity
const session = {
  identities: [identity('a@acme.dev', null), identity('b@acme.dev', 'Bea')],
}

test('a new message opens without the server, and is only kept once it’s saved', async () => {
  const { closeDraft, composeNew, draftStored, freshDraft, isOpen } =
    await import('../src/ui/compose-store')
  const draft = composeNew(session, { from: 'b@acme.dev' })
  assert.deepEqual(calls, [])
  assert.equal(isOpen(draft.id), true)
  assert.equal(freshDraft(draft.id), draft)
  assert.equal(draft.version, 0)
  assert.equal(draft.from, 'b@acme.dev')
  assert.match(draft.html, /data-signature="">-- <br>Bea</)
  // A reload would look for it on the server, which doesn't have it yet.
  assert.deepEqual(JSON.parse(kept.get('powerbox.compose')!), [])

  draftStored(draft.id)
  assert.equal(freshDraft(draft.id), undefined)
  assert.deepEqual(JSON.parse(kept.get('powerbox.compose')!), [
    { id: draft.id, minimized: false },
  ])

  closeDraft(draft.id)
  assert.equal(composeNew(session, { from: 'gone@acme.dev' }).from, 'a@acme.dev')
})
