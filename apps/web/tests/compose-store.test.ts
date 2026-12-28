import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Identity, Mail } from '../src/model'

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

const original = {
  id: 'a@acme.dev/1',
  address: 'a@acme.dev',
  folder: 'inbox',
  sender: 'Ana@client.example',
  recipient: 'a@acme.dev',
  subject: 'Plans',
  reply_to: null,
  to: ['a@acme.dev', 'b@acme.dev', 'joe@client.example'],
  cc: ['kim@client.example'],
} as Mail

test('a reply is addressed from the message itself', async () => {
  const { replyDraft } = await import('../src/ui/compose-store')
  const who = (m: Partial<Mail>, mode: 'reply' | 'replyAll' | 'forward') => {
    const d = replyDraft({ ...original, ...m }, mode, session)
    return [d.from, d.to, d.cc, d.subject]
  }
  assert.deepEqual(who({}, 'reply'), ['a@acme.dev', 'ana@client.example', '', 'Re: Plans'])
  assert.deepEqual(who({ reply_to: 'desk@client.example', subject: 'RE: Plans' }, 'reply'), [
    'a@acme.dev', 'desk@client.example', '', 'RE: Plans',
  ])
  assert.deepEqual(who({}, 'replyAll'), [
    'a@acme.dev', 'ana@client.example', 'joe@client.example, kim@client.example', 'Re: Plans',
  ])
  assert.deepEqual(who({}, 'forward'), ['a@acme.dev', '', '', 'Fwd: Plans'])
  // Your own mail is answered to whoever it went to.
  assert.deepEqual(
    who({ outgoing: true, folder: 'sent', sender: 'a@acme.dev', to: undefined, recipient: 'ana@client.example' }, 'reply'),
    ['a@acme.dev', 'ana@client.example', '', 'Re: Plans'],
  )
})

test('a reply opens before the server answers, and is kept once it has', async () => {
  const { arrivingDraft, closeDraft, compose, freshDraft, isOpen } =
    await import('../src/ui/compose-store')
  const real = globalThis.fetch
  let answer!: (r: Response) => void
  let sent: { id: string } | undefined
  globalThis.fetch = (async (_: string, init: RequestInit) => {
    sent = JSON.parse(init.body as string)
    return new Promise<Response>((resolve) => (answer = resolve))
  }) as typeof fetch
  const stored = () => JSON.parse(kept.get('powerbox.compose.inline')!)
  const begin = () =>
    compose({ parent: original.id, mode: 'reply' }, { inline: 'thread' }, { original, session })
  try {
    const made = begin()
    const id = sent!.id
    assert.equal(isOpen(id), true)
    assert.equal(freshDraft(id)!.version, 0)
    assert.equal(freshDraft(id)!.parent, original.id)
    assert.ok(arrivingDraft(id))
    assert.deepEqual(stored(), [])
    answer(Response.json({ ...freshDraft(id), version: 1 }))
    await made
    assert.equal(arrivingDraft(id), undefined)
    assert.equal(freshDraft(id)!.version, 1)
    assert.deepEqual(stored(), [{ id, thread: 'thread', after: original.id }])
    closeDraft(id)

    // Failing leaves what's open for the window to decide on.
    const failed = begin()
    answer(Response.json({ error: 'No.' }, { status: 500 }))
    await assert.rejects(failed, /No\./)
    assert.equal(freshDraft(sent!.id)!.version, 0)
    assert.equal(arrivingDraft(sent!.id), undefined)
    closeDraft(sent!.id)
  } finally {
    globalThis.fetch = real
  }
})

test('the quote is taken from the server’s draft with its blank line, not the signature', async () => {
  const { JSDOM } = await import('jsdom')
  globalThis.DOMParser = new JSDOM('').window.DOMParser
  const { quoteOf } = await import('../src/ui/compose-store')
  const quote = '<div><br></div><div class="gmail_quote">On Monday<blockquote class="gmail_quote">Hi</blockquote></div>'
  assert.equal(quoteOf('<div><br></div><div data-signature="">-- <br>Bea</div>' + quote), quote)
  assert.equal(quoteOf('<div><br></div>' + quote), quote)
  assert.equal(quoteOf('<div><br></div>'), '')
})
