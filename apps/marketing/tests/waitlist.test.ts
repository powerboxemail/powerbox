import assert from 'node:assert/strict'
import { test } from 'node:test'
import { joinWaitlist, type Env } from '../worker/index'

/** A stand-in for D1 that keeps one row per lowercased address. */
function fakeEnv() {
  const emails = new Set<string>()
  const env = {
    DB: {
      prepare: (sql: string) => ({
        bind: (email: string) => ({
          run: async () => {
            assert.match(sql, /ON CONFLICT \(email\) DO NOTHING/)
            emails.add(email.toLowerCase())
          },
        }),
      }),
    },
  } as unknown as Env
  return { env, emails }
}

const post = (body: unknown) =>
  new Request('https://powerbox.example/api/waitlist', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

test('stores a normalised address once', async () => {
  const { env, emails } = fakeEnv()
  for (const email of ['  Ada@Example.com ', 'ada@example.com']) {
    const response = await joinWaitlist(post({ email }), env)
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { ok: true })
  }
  assert.deepEqual([...emails], ['ada@example.com'])
})

test('accepts a plain form post', async () => {
  const { env, emails } = fakeEnv()
  const body = new FormData()
  body.set('email', 'grace@example.com')
  const request = new Request('https://powerbox.example/api/waitlist', {
    method: 'POST',
    body,
  })
  const response = await joinWaitlist(request, env)
  assert.equal(response.status, 303)
  assert.equal(
    response.headers.get('location'),
    'https://powerbox.example/?waitlist=joined',
  )
  assert.deepEqual([...emails], ['grace@example.com'])
})

test('rejects anything that is not an email address', async () => {
  const { env, emails } = fakeEnv()
  for (const email of ['', 'nope', 'a@b', 42, 'x'.repeat(250) + '@a.co']) {
    assert.equal((await joinWaitlist(post({ email }), env)).status, 400)
  }
  assert.equal(emails.size, 0)
})

test('only accepts POST', async () => {
  const { env } = fakeEnv()
  const request = new Request('https://powerbox.example/api/waitlist')
  assert.equal((await joinWaitlist(request, env)).status, 405)
})
