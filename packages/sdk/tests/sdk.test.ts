import assert from 'node:assert/strict'
import test from 'node:test'
import { PowerboxClient, verifyWebhookSignature } from '../src/index.ts'

test('PowerboxClient enforces HTTPS for remote URLs and sends Bearer + Idempotency-Key', async () => {
  assert.throws(
    () => new PowerboxClient({ baseUrl: 'http://app.powerbox.email', apiKey: 'pb_live_test' }),
    /requires https/,
  )

  const seen: Array<{ url: string; method: string; auth: string | null; idem: string | null }> = []
  const client = new PowerboxClient({
    baseUrl: 'https://app.powerbox.email',
    apiKey: 'pb_live_secret123',
    fetch: async (input, init) => {
      const h = new Headers(init?.headers)
      seen.push({
        url: String(input),
        method: init?.method ?? 'GET',
        auth: h.get('authorization'),
        idem: h.get('idempotency-key'),
      })
      return Response.json({ ok: true, seq: 42 })
    },
  })

  const res = await client.send({
    from: 'agent@acme.dev',
    to: 'user@example.com',
    subject: 'Welcome',
    text: 'Hello!',
    idempotencyKey: 'idem-001',
  })
  assert.deepEqual(res, { ok: true, seq: 42 })
  assert.equal(seen[0].url, 'https://app.powerbox.email/api/v1/send')
  assert.equal(seen[0].auth, 'Bearer pb_live_secret123')
  assert.equal(seen[0].idem, 'idem-001')
})

test('verifyWebhookSignature validates HMAC-SHA256 headers and rejects tampering', async () => {
  const secret = 'whsec_test_12345'
  const ts = Math.floor(Date.now() / 1000)
  const rawBody = JSON.stringify({ event: 'mail.received', data: { address: 'agent@acme.dev' } })
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const sigBuf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${ts}.${rawBody}`))
  const sig = Array.from(new Uint8Array(sigBuf), (b) => b.toString(16).padStart(2, '0')).join('')

  assert.equal(
    await verifyWebhookSignature({
      secret,
      signatureHeader: `t=${ts},v1=${sig}`,
      rawBody,
      nowSec: ts,
    }),
    true,
  )
  assert.equal(
    await verifyWebhookSignature({
      secret,
      signatureHeader: `t=${ts},v1=${sig}`,
      rawBody: rawBody + 'tampered',
      nowSec: ts,
    }),
    false,
  )
})

test('sendAt goes out as milliseconds, and scheduled mail can be listed and cancelled', async () => {
  const calls: { method: string; path: string; body: unknown }[] = []
  const client = new PowerboxClient({
    baseUrl: 'https://mail.acme.example',
    apiKey: 'pb_live_test',
    fetch: (async (url: string, init: RequestInit) => {
      calls.push({
        method: init.method!,
        path: new URL(url).pathname,
        body: init.body ? JSON.parse(String(init.body)) : undefined,
      })
      return Response.json({ ok: true, items: [] })
    }) as typeof fetch,
  })
  const base = { from: 'a@acme.example', to: 'b@acme.example', subject: 'Hi', text: 'Hi' }
  const at = new Date('2027-01-04T08:00:00Z')
  await client.send({ ...base, sendAt: at })
  await client.send(base)
  await client.listScheduled()
  await client.cancelScheduled('d/1')
  assert.deepEqual(calls[0]!.body, { ...base, sendAt: at.getTime() })
  assert.deepEqual(calls[1]!.body, base)
  assert.deepEqual(
    calls.slice(2).map((c) => c.method + ' ' + c.path),
    ['GET /api/v1/scheduled', 'DELETE /api/v1/scheduled/d%2F1'],
  )
})
