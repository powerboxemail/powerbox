import { test } from 'node:test'
import { migrate } from './migrate'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import {
  HEADERS,
  MAX_SKEW_MS,
  PATHS,
  SignatureError,
  createSecret,
  signRequest,
  signedJson,
  verifyRequest,
  verifyResponse,
} from '@powerbox/relay-protocol'
import relay, { type RelayEnv } from '../../relay/src/index'
import * as bundle from '@powerbox/relay/bundle'
import { receive } from '../src/server/mail'

const bytes = (text: string) => new Uint8Array(new TextEncoder().encode(text))

test('relay protocol signs and verifies requests and responses', async () => {
  const secret = createSecret()
  const body = bytes('raw message')
  const envelope = { from: 'a@example.net', to: 'b@example.com' }
  const headers = await signRequest({
    secret,
    relay: 'r1',
    method: 'POST',
    path: PATHS.inbound,
    body,
    envelope,
  })
  const verify = (h: Record<string, string>, b = body, options = {}) =>
    verifyRequest({
      secret,
      method: 'POST',
      path: PATHS.inbound,
      headers: new Headers(h),
      body: b,
      ...options,
    })
  assert.deepEqual((await verify(headers)).envelope, envelope)
  await assert.rejects(verify(headers, bytes('raw messagE')), SignatureError)
  await assert.rejects(
    verify({ ...headers, [HEADERS.to]: 'c@example.com' }),
    SignatureError,
  )
  await assert.rejects(
    verify({ ...headers, [HEADERS.relay]: 'r2' }),
    SignatureError,
  )
  await assert.rejects(
    verify(headers, body, { now: Date.now() + MAX_SKEW_MS + 1000 }),
    /timestamp/,
  )
  await assert.rejects(
    verifyRequest({
      secret: createSecret(),
      method: 'POST',
      path: PATHS.inbound,
      headers: new Headers(headers),
      body,
    }),
    SignatureError,
  )
  await assert.rejects(
    verify({ ...headers, [HEADERS.signature]: 'v1=short' }),
    SignatureError,
  )
  const nonce = headers[HEADERS.nonce]
  const res = await signedJson(secret, nonce, { ok: true })
  const resBody = new Uint8Array(await res.arrayBuffer())
  assert.ok(await verifyResponse(secret, nonce, 200, res.headers, resBody))
  assert.ok(!(await verifyResponse(secret, nonce, 500, res.headers, resBody)))
  assert.ok(
    !(await verifyResponse(secret, 'other-nonce', 200, res.headers, resBody)),
  )
})

test('extra Cloudflare accounts receive and send through a signed relay', async () => {
  const root = resolve('dist/server')
  const names = [
    'index.js',
    ...(await readdir(root + '/assets'))
      .filter((f) => f.endsWith('.js'))
      .map((f) => 'assets/' + f),
  ]
  const origin = 'https://powerbox.example',
    relayOrigin = 'https://relay.example',
    owner = 'owner@example.com',
    setup = crypto.randomUUID() + crypto.randomUUID()

  // The relay runs here in Node. Powerbox reaches it through Miniflare's
  // outbound service, and it reaches Powerbox through a patched fetch.
  const sent: unknown[] = []
  let sendMode: 'ok' | 'throw' | 'refuse' = 'ok'
  const relayEnv: RelayEnv = {}
  const binding = {
    async send(message: unknown) {
      if (sendMode === 'throw') throw new Error('connection reset')
      if (sendMode === 'refuse')
        throw Object.assign(new Error('recipient not allowed by plan'), {
          code: 'E_RECIPIENT_PLAN_RESTRICTED',
        })
      sent.push(message)
      return { messageId: '<relay-' + sent.length + '@acme.example>' }
    },
  } as unknown as SendEmail
  const toRequest = async (req: {
    url: string
    method: string
    headers: Iterable<[string, string]>
    arrayBuffer(): Promise<ArrayBuffer>
  }) =>
    new Request(req.url, {
      method: req.method,
      headers: new Headers([...req.headers]),
      body: req.method === 'GET' ? undefined : await req.arrayBuffer(),
    })
  // The deployed relay is the real bundle Powerbox uploads, loaded as a module.
  const managedRelay = (
    (await import(
      'data:text/javascript;base64,' +
        Buffer.from(bundle.script).toString('base64')
    )) as { default: typeof relay }
  ).default
  const managedEnv: RelayEnv = {}
  const managedOrigin = 'https://powerbox-relay.client-sub.workers.dev'
  const cfToken = 'cf_' + 'x'.repeat(40)
  const clientAccount = 'c'.repeat(32),
    hostAccount = 'a'.repeat(32)
  type Script = {
    tags: string[]
    metadata: Record<string, unknown>
    module: string
  }
  const scripts = new Map<string, Script>()
  const cfCalls: string[] = []
  let subdomainRefused = false
  const dnsCreated: string[] = []
  const cfOk = (result: unknown, info?: object) =>
    Response.json({ success: true, errors: [], result, result_info: info })
  async function fakeCloudflare(request: Request) {
    const url = new URL(request.url)
    const path = url.pathname.replace('/client/v4/', '')
    cfCalls.push(request.method + ' ' + path)
    if (request.headers.get('authorization') !== 'Bearer ' + cfToken)
      return Response.json(
        {
          success: false,
          errors: [{ code: 1000, message: 'Invalid API Token' }],
        },
        { status: 401 },
      )
    if (path === 'accounts')
      return cfOk(
        [
          { id: clientAccount, name: 'Client Co' },
          { id: hostAccount, name: 'Host' },
        ],
        { page: 1, total_pages: 1 },
      )
    if (path === 'zones')
      return cfOk(
        url.searchParams.get('name') === 'client.example'
          ? [{ id: 'zone-client', name: 'client.example' }]
          : [],
      )
    if (path === 'zones/zone-client/email/sending/subdomains') {
      if (request.method === 'POST')
        return Response.json(
          {
            success: false,
            errors: [{ code: 1001, message: 'Subdomain already exists' }],
          },
          { status: 409 },
        )
      return cfOk([{ name: 'client.example', enabled: false, tag: 'send-1' }])
    }
    if (path === 'zones/zone-client/email/sending/subdomains/send-1')
      return cfOk({
        name: 'client.example',
        enabled: request.method === 'PATCH',
        tag: 'send-1',
      })
    if (path === 'zones/zone-client/email/sending/subdomains/send-1/dns')
      return cfOk([
        {
          type: 'MX',
          name: 'cf-bounce',
          content: 'route1.mx.cloudflare.net',
          priority: 10,
        },
        {
          type: 'TXT',
          name: 'cf-bounce',
          content: '"v=spf1 include:_spf.mx.cloudflare.net ~all"',
        },
      ])
    if (path === 'zones/zone-client/dns_records' && request.method === 'POST') {
      const record = (await request.json()) as { name: string; type: string }
      if (record.type === 'MX')
        return Response.json(
          {
            success: false,
            errors: [
              {
                code: 1004,
                message:
                  'This zone is managed by Email Routing. Disable Email Routing to add/modify MX records.',
              },
            ],
          },
          { status: 400 },
        )
      dnsCreated.push(record.name)
      return cfOk({ id: 'rec-1' })
    }
    if (path.endsWith('/email/routing/rules') && request.method === 'POST')
      return cfOk({ id: 'rule-1' })
    const m = /^accounts\/([a-f0-9]{32})\/(.*)$/.exec(path)
    if (!m) return cfOk([])
    const [, acct, rest] = m
    if (rest === 'tokens/verify')
      return cfOk({ status: 'active', expires_on: '2099-01-01T00:00:00Z' })
    if (rest === 'workers/subdomain' && subdomainRefused)
      return Response.json(
        {
          success: false,
          errors: [{ code: 10000, message: 'Authentication error' }],
        },
        { status: 403 },
      )
    if (rest === 'workers/subdomain')
      return cfOk({
        subdomain: acct === clientAccount ? 'client-sub' : 'host-sub',
      })
    if (rest === 'workers/domains')
      return cfOk(
        acct === hostAccount
          ? [{ hostname: 'powerbox.example', service: 'powerbox' }]
          : [],
      )
    if (rest === 'workers/scripts')
      return cfOk(
        [...scripts].map(([id, s]) => ({ id, tags: s.tags })),
        { page: 1, total_pages: 1 },
      )
    const script = /^workers\/scripts\/([a-z0-9-]+)(\/subdomain)?$/.exec(rest)
    if (script && script[2])
      return cfOk({ enabled: true, previews_enabled: false })
    if (script && request.method === 'PUT') {
      const form = await request.formData()
      const metadata = JSON.parse(await (form.get('metadata') as Blob).text())
      const module = await (form.get('relay.mjs') as File).text()
      scripts.set(script[1], { tags: metadata.tags, metadata, module })
      // "Deploy": the relay now runs with the uploaded secrets.
      for (const key of Object.keys(managedEnv))
        delete managedEnv[key as keyof RelayEnv]
      for (const b of metadata.bindings as {
        type: string
        name: string
        text?: string
      }[])
        if (b.type === 'secret_text')
          Object.assign(managedEnv, { [b.name]: b.text })
      managedEnv.EMAIL = binding
      return cfOk({ id: script[1], tags: metadata.tags })
    }
    if (script && request.method === 'DELETE') {
      scripts.delete(script[1])
      return cfOk(null)
    }
    return cfOk([])
  }

  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modulesRoot: root,
      modules: await Promise.all(
        names.map(async (name) => ({
          type: 'ESModule' as const,
          path: resolve(root, name),
          contents: await readFile(resolve(root, name), 'utf8'),
        })),
      ),
      compatibilityDate: '2026-11-27',
      compatibilityFlags: ['nodejs_compat'],
      d1Databases: ['DB'],
      r2Buckets: ['MAIL'],
      bindings: {
        BETTER_AUTH_URL: origin,
        BETTER_AUTH_SECRET: crypto.randomUUID() + crypto.randomUUID(),
        OWNER_EMAIL: owner,
        SETUP_KEY: setup,
        MAIL_DOMAINS: 'example.com=local',
      },
      outboundService: async (req) => {
        const request = await toRequest(req)
        const target = new URL(request.url).origin
        if (target === 'https://api.cloudflare.com')
          return (await fakeCloudflare(request)) as never
        if (target === managedOrigin) {
          if (!scripts.has('powerbox-relay'))
            return new Response('error code: 1042', { status: 404 }) as never
          const response = await managedRelay.fetch(request, managedEnv)
          return new Response(await response.arrayBuffer(), response) as never
        }
        if (target !== relayOrigin)
          return new Response('blocked', { status: 599 }) as never
        const response = await relay.fetch(request, relayEnv)
        return new Response(await response.arrayBuffer(), response) as never
      },
    }),
  )
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    if (new URL(request.url).origin !== origin) return realFetch(input, init)
    const response = await mf.dispatchFetch(request.url, {
      method: request.method,
      headers: [...request.headers],
      body: await request.arrayBuffer(),
    })
    return new Response(await response.arrayBuffer(), {
      status: response.status,
      headers: [...response.headers],
    })
  }) as typeof fetch

  let cookie = ''
  const req = (path: string, data?: unknown) =>
    mf.dispatchFetch(origin + '/api/' + path, {
      method: data === undefined ? 'GET' : 'POST',
      headers: { origin, cookie, 'Content-Type': 'application/json' },
      body: data === undefined ? undefined : JSON.stringify(data),
    })
  const json = async <T>(path: string, data?: unknown, status = 200) => {
    const res = await req(path, data)
    const text = await res.text()
    assert.equal(res.status, status, path + ': ' + text)
    return JSON.parse(text) as T
  }
  const message = (to: string, subject = 'Hello from Acme') => {
    const raw = [
      'From: Sender <sender@example.net>',
      'To: ' + to,
      'Subject: ' + subject,
      'Message-ID: <' + crypto.randomUUID() + '@example.net>',
      '',
      'Body for ' + to,
      '',
    ].join('\r\n')
    let rejected = ''
    let forwarded = ''
    return {
      event: {
        to,
        from: 'sender@example.net',
        rawSize: raw.length,
        raw: new Response(raw).body,
        setReject(reason: string) {
          rejected = reason
        },
        async forward(address: string) {
          forwarded = address
        },
      } as unknown as ForwardableEmailMessage,
      rejected: () => rejected,
      forwarded: () => forwarded,
    }
  }
  const deliver = async (to: string, subject?: string) => {
    const m = message(to, subject)
    await relay.email(m.event, relayEnv)
    return m.rejected()
  }

  try {
    const db = await mf.getD1Database('DB')
    await migrate(db)
    const password = crypto.randomUUID()
    const signup = await mf.dispatchFetch(origin + '/api/auth/sign-up/email', {
      method: 'POST',
      headers: {
        origin,
        'Content-Type': 'application/json',
        'x-powerbox-setup': setup,
      },
      body: JSON.stringify({ email: owner, name: 'Owner', password }),
    })
    assert.equal(signup.status, 200, await signup.text())
    const login = await req('auth/sign-in/email', { email: owner, password })
    cookie = login.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ')

    type Detail = {
      id: string
      state: string
      checks: Record<string, { ok: boolean | null; detail: string }>
      setup: { file: string; command: string; name: string }
    }
    let session = await json<{ accounts: { id: string; home: boolean }[] }>(
      'session',
    )
    assert.deepEqual(
      session.accounts.map((a) => a.id),
      ['home'],
    )

    // Add the account and read the relay settings Powerbox generated.
    const acme = await json<Detail>('account', { label: 'Acme Corp' })
    assert.equal(acme.setup.name, 'acme-corp')
    assert.equal(acme.setup.command, 'npm run relay:deploy -- acme-corp')
    const setting = (key: string) =>
      new RegExp('^' + key + '=(.*)$', 'm').exec(acme.setup.file)?.[1] ?? ''
    assert.equal(setting('RELAY_ID'), acme.id)
    assert.equal(setting('POWERBOX_URL'), origin)
    const secret = setting('RELAY_SECRET')
    assert.ok(secret.length >= 32)
    const [stored] = (
      await db
        .prepare('SELECT relay_secret FROM accounts WHERE id=?')
        .bind(acme.id)
        .all<{ relay_secret: string }>()
    ).results
    assert.match(stored.relay_secret, /^v1\./)
    assert.ok(
      !stored.relay_secret.includes(secret),
      'secret is encrypted at rest',
    )

    // Not deployed yet: no URL, so the account needs setup.
    assert.equal(acme.state, 'action')
    assert.equal(
      (
        await req('account/update', {
          id: acme.id,
          relayUrl: 'http://relay.example',
        })
      ).status,
      400,
    )

    // Deployed with the wrong secret: the check reports a signature problem.
    Object.assign(relayEnv, {
      RELAY_ID: acme.id,
      RELAY_SECRET: createSecret(),
      POWERBOX_URL: origin,
      EMAIL: binding,
    })
    let detail = await json<Detail>('account/update', {
      id: acme.id,
      relayUrl: relayOrigin + '/',
    })
    assert.equal(detail.state, 'action')
    assert.match(detail.checks.relay.detail, /signature/)

    // Deployed correctly: every check passes, both directions.
    relayEnv.RELAY_SECRET = secret
    detail = await json<Detail>('account/action', {
      id: acme.id,
      action: 'check',
    })
    assert.equal(detail.state, 'ready', JSON.stringify(detail.checks))
    for (const key of ['relay', 'sending', 'origin', 'inbound'])
      assert.equal(detail.checks[key]?.ok, true, key)

    // Connect a domain on the Acme account and give it an address.
    await json('domain', { name: 'acme.example', account: acme.id })
    await json('address', { address: 'hi@acme.example', name: 'Acme Team' })
    await json('address', { address: 'hello@example.com' })
    session = await json('session')
    const acmeDomain = (
      session as unknown as {
        domains: { name: string; account: string; receiving: string }[]
      }
    ).domains.find((d) => d.name === 'acme.example')
    assert.equal(acmeDomain?.account, acme.id)

    // Received through the relay, idempotently.
    assert.equal(await deliver('hi@acme.example', 'First'), '')
    const raw = [
      'From: Sender <sender@example.net>',
      'Subject: Same bytes',
      'Message-ID: <same@example.net>',
      '',
      'Identical',
      '',
    ].join('\r\n')
    for (let i = 0; i < 2; i++) {
      let reason = ''
      await relay.email(
        {
          to: 'hi@acme.example',
          from: 'sender@example.net',
          rawSize: raw.length,
          raw: new Response(raw).body,
          setReject: (r: string) => (reason = r),
        } as unknown as ForwardableEmailMessage,
        relayEnv,
      )
      assert.equal(reason, '')
    }
    const scoped = async (scope: string) =>
      (
        await json<{ items: { subject: string; address: string }[] }>(
          'messages?scope=' + encodeURIComponent(scope),
        )
      ).items.map((m) => m.subject)
    assert.deepEqual((await scoped('@acme.example')).sort(), [
      'First',
      'Same bytes',
    ])

    // Unknown mailboxes bounce. Mail can't cross accounts in either direction.
    assert.equal(await deliver('nobody@acme.example'), 'Unknown mailbox')
    assert.equal(await deliver('hello@example.com'), 'Unknown mailbox')
    const env = {
      DB: db,
      MAIL: await mf.getR2Bucket('MAIL'),
    } as unknown as Env
    const local = message('hi@acme.example')
    await receive(local.event, env)
    assert.equal(local.rejected(), 'Unknown mailbox')

    // Forged, tampered and replayed-late requests are refused.
    const body = bytes(raw)
    const signed = (
      overrides: Partial<Parameters<typeof signRequest>[0]> = {},
    ) =>
      signRequest({
        secret,
        relay: acme.id,
        method: 'POST',
        path: PATHS.inbound,
        body,
        envelope: { from: 'x@example.net', to: 'hi@acme.example' },
        ...overrides,
      })
    const inbound = (
      headers: Record<string, string>,
      payload: Uint8Array = body,
    ) =>
      mf.dispatchFetch(origin + PATHS.inbound, {
        method: 'POST',
        headers,
        body: payload,
      })
    assert.equal((await inbound(await signed())).status, 200)
    assert.equal((await inbound(await signed(), bytes(raw + 'x'))).status, 401)
    assert.equal(
      (await inbound(await signed({ secret: createSecret() }))).status,
      401,
    )
    assert.equal((await inbound(await signed({ relay: 'home' }))).status, 401)
    assert.equal(
      (await inbound(await signed({ now: Date.now() - 10 * 60_000 }))).status,
      401,
    )
    assert.equal(
      (
        await inbound({
          ...(await signed()),
          [HEADERS.to]: 'hello@example.com',
        })
      ).status,
      401,
    )

    // A relay with the wrong secret fails temporarily so the sender retries.
    relayEnv.RELAY_SECRET = createSecret()
    await assert.rejects(
      relay.email(message('hi@acme.example').event, relayEnv),
      /401/,
    )
    // With a fallback address, that mail is forwarded instead of failing.
    relayEnv.FALLBACK_FORWARD = 'backup@example.net'
    const fallback = message('hi@acme.example')
    await relay.email(fallback.event, relayEnv)
    assert.equal(fallback.forwarded(), 'backup@example.net')
    assert.equal(fallback.rejected(), '')
    delete relayEnv.FALLBACK_FORWARD
    relayEnv.RELAY_SECRET = secret

    // Sending from an Acme address goes through the relay.
    const draft = () => ({
      id: crypto.randomUUID(),
      from: 'hi@acme.example',
      to: 'person@example.org',
      subject: 'Reply',
      body: 'Sent via relay',
    })
    const first = draft()
    await json('send', first)
    assert.equal(sent.length, 1)
    assert.deepEqual((sent[0] as { from: unknown }).from, {
      email: 'hi@acme.example',
      name: 'Acme Team',
    })
    const sentItems = await json<{ items: { id: string }[] }>(
      'messages?folder=sent',
    )
    assert.deepEqual(
      sentItems.items.map((m) => m.id),
      [first.id],
    )
    await json('send', first)
    assert.equal(sent.length, 1, 'a repeated send is not submitted twice')

    // Definitely not sent: the claim is released and the same draft retries.
    delete relayEnv.EMAIL
    const retry = draft()
    const failed = await req('send', retry)
    assert.equal(failed.status, 502)
    assert.match(await failed.text(), /Not sent/)
    assert.equal((await json<{ outbox: number }>('counts')).outbox, 0)
    relayEnv.EMAIL = binding
    await json('send', retry)
    assert.equal(sent.length, 2)

    // Cloudflare refused it outright (free plan, unverified recipient): it
    // wasn't sent, the claim is released and the reason is shown.
    sendMode = 'refuse'
    const refused = draft()
    const planBlocked = await req('send', refused)
    assert.equal(planBlocked.status, 502)
    assert.match(await planBlocked.text(), /Not sent: On the Workers Free plan/)
    assert.equal((await json<{ outbox: number }>('counts')).outbox, 0)
    sendMode = 'ok'
    await json('send', refused)
    assert.equal(sent.length, 3)

    // Ambiguous failure: kept in the Outbox and never retried blindly.
    sendMode = 'throw'
    const unsure = draft()
    const ambiguous = await req('send', unsure)
    assert.equal(ambiguous.status, 502)
    assert.match(await ambiguous.text(), /not confirmed/)
    assert.equal((await json<{ outbox: number }>('counts')).outbox, 1)
    sendMode = 'ok'
    assert.equal((await req('send', unsure)).status, 409)
    // The owner can turn an unconfirmed send back into a draft (or mark it sent).
    const resolved = await json<{ draft: string }>('outbox', {
      id: unsure.id,
      action: 'draft',
    })
    assert.equal((await json<{ outbox: number }>('counts')).outbox, 0)
    const restored = await json<{ subject: string; to: string; html: string }>(
      'draft?id=' + resolved.draft,
    )
    assert.equal(restored.subject, unsure.subject)
    assert.equal(restored.to, unsure.to)
    assert.match(restored.html, /Sent via relay/)
    await json('draft/delete', { id: resolved.draft })
    assert.equal(sent.length, 3)

    // Rotation: the old secret keeps mail flowing until the relay has the new one.
    detail = await json<Detail>('account/action', {
      id: acme.id,
      action: 'rotate-secret',
    })
    const rotated = /^RELAY_SECRET=(.*)$/m.exec(detail.setup.file)?.[1]
    assert.ok(rotated && rotated !== secret)
    detail = await json<Detail>('account/action', {
      id: acme.id,
      action: 'check',
    })
    assert.equal(detail.state, 'action')
    assert.match(detail.checks.relay.detail, /old secret/)
    assert.equal(await deliver('hi@acme.example', 'During rotation'), '')
    await json('send', draft())
    assert.equal(
      sent.length,
      4,
      'sending works while the relay has the old secret',
    )
    relayEnv.RELAY_SECRET = rotated
    detail = await json<Detail>('account/action', {
      id: acme.id,
      action: 'check',
    })
    assert.equal(detail.state, 'ready')
    const graceRow = async () =>
      (
        await db
          .prepare(
            'SELECT previous_secret, previous_until FROM accounts WHERE id=?',
          )
          .bind(acme.id)
          .all<{
            previous_secret: string | null
            previous_until: number | null
          }>()
      ).results[0]
    const grace = await graceRow()
    assert.ok(
      grace.previous_until && grace.previous_until > Date.now(),
      'grace period started',
    )
    // In-flight deliveries signed with the old secret still land during grace.
    assert.equal((await inbound(await signed())).status, 200)
    await db
      .prepare('UPDATE accounts SET previous_until=1 WHERE id=?')
      .bind(acme.id)
      .run()
    assert.equal(
      (await inbound(await signed())).status,
      401,
      'old secret expires',
    )
    await json('account/action', { id: acme.id, action: 'check' })
    assert.equal(
      (await graceRow()).previous_secret,
      null,
      'expired secret is erased',
    )

    // Managed relay: paste a token, pick the account, Powerbox deploys it.
    type Choice = {
      id: string
      name: string
      connected: string | null
      host: boolean
    }
    assert.equal(
      (await req('cloudflare/accounts', { token: 'cf_' + 'y'.repeat(40) }))
        .status,
      400,
    )
    const { accounts: choices } = await json<{ accounts: Choice[] }>(
      'cloudflare/accounts',
      {
        token: cfToken,
      },
    )
    assert.deepEqual(
      choices.map((c) => [c.name, c.host, c.connected]),
      [
        ['Client Co', false, null],
        ['Host', true, null],
      ],
    )
    type Managed = Detail & {
      managed: boolean
      relayUrl: string
      relayVersion: string
      updateAvailable: boolean
      notice: string | null
      activity: { action: string }[]
      home: boolean
      automated: boolean
    }
    // A token that can't read the account's workers.dev subdomain: nothing is
    // deployed until the owner supplies it, then the signed check proves it.
    subdomainRefused = true
    let client = await json<Managed>('account', {
      label: 'Client Co',
      token: cfToken,
      cloudflareAccount: clientAccount,
      deploy: true,
    })
    assert.match(client.notice ?? '', /workers\.dev subdomain/)
    assert.equal(scripts.size, 0, 'nothing uploaded without an address')
    client = await json<Managed>('account/action', {
      id: client.id,
      action: 'deploy',
      subdomain: 'client-sub.workers.dev',
    })
    subdomainRefused = false
    assert.match(client.checks.token.detail, /Workers Scripts/)
    // With a token that has account access, everything checks out.
    client = await json<Managed>('account/action', {
      id: client.id,
      action: 'check',
    })
    assert.equal(client.notice, null)
    assert.equal(client.managed, true)
    assert.equal(client.relayUrl, managedOrigin)
    assert.equal(client.relayVersion, bundle.version)
    assert.equal(client.updateAvailable, false)
    assert.equal(client.setup, null, 'no manual steps for a managed relay')
    assert.equal(client.state, 'ready', JSON.stringify(client.checks))
    for (const key of ['token', 'relay', 'sending', 'origin', 'inbound'])
      assert.equal(
        client.checks[key]?.ok,
        true,
        key + ' ' + client.checks[key]?.detail,
      )
    const uploaded = scripts.get('powerbox-relay')!
    assert.equal(uploaded.module, bundle.script)
    assert.ok(uploaded.tags.includes('powerbox-relay-' + client.id))
    assert.equal(managedEnv.RELAY_ID, client.id)
    assert.equal(managedEnv.POWERBOX_URL, origin)
    const [clientRow] = (
      await db
        .prepare('SELECT * FROM accounts WHERE id=?')
        .bind(client.id)
        .all<Record<string, string>>()
    ).results
    assert.ok(
      !JSON.stringify(clientRow).includes(cfToken),
      'token encrypted at rest',
    )
    assert.ok(
      !JSON.stringify(clientRow).includes(managedEnv.RELAY_SECRET!),
      'secret encrypted at rest',
    )
    assert.deepEqual(
      client.activity.map((e) => e.action),
      ['Relay deployed', 'Relay deploy failed', 'Account added'],
    )
    assert.equal(
      (
        await req('account', {
          label: 'Again',
          token: cfToken,
          cloudflareAccount: clientAccount,
        })
      ).status,
      409,
      'one Powerbox account per Cloudflare account',
    )

    // Mail flows through the managed relay.
    await json('domain', { name: 'client.example', account: client.id })
    await json('address', { address: 'team@client.example' })
    const viaManaged = message('team@client.example', 'Managed hello')
    await managedRelay.email(viaManaged.event, managedEnv)
    assert.equal(viaManaged.rejected(), '')
    assert.deepEqual(await scoped('@client.example'), ['Managed hello'])
    await json('send', { ...draft(), from: 'team@client.example' })
    assert.equal(sent.length, 5)

    // Rich mail: HTML (cleaned on the server), an inline image from the
    // editor, an attachment, and several recipients, all through the relay.
    const rich = await json<{ id: string; version: number; html: string }>(
      'draft/new',
      { from: 'team@client.example' },
    )
    const upload = async (name: string, type: string, bytes: Uint8Array) => {
      const res = await mf.dispatchFetch(origin + '/api/upload', {
        method: 'POST',
        headers: {
          origin,
          cookie,
          'Content-Type': type,
          'Content-Length': String(bytes.length),
          'x-draft-id': rich.id,
          'x-file-name': encodeURIComponent(name),
        },
        body: bytes,
      })
      const text = await res.text()
      assert.equal(res.status, 200, text)
      return JSON.parse(text) as { id: string; name: string }
    }
    const pdf = bytes('%PDF-1.4 fake report')
    const report = await upload('Q3 "report".pdf', 'application/pdf', pdf)
    assert.equal(report.name, 'Q3 _report_.pdf')
    const pic = await upload('chart.png', 'image/png', bytes('PNGDATA'))
    // Uploads are private to the owner.
    assert.equal((await req('upload?id=' + pic.id)).status, 200)
    const html =
      '<p>Hello <b>team</b><script>alert(1)</script></p>' +
      `<p><img src="/api/upload?id=${pic.id}" alt="chart"></p>` +
      '<p><a href="javascript:alert(2)">bad</a> <a href="https://ok.example">ok</a></p>'
    await json('draft', {
      id: rich.id,
      version: rich.version,
      from: 'team@client.example',
      to: 'a@example.org, B <b@example.org>',
      cc: 'c@example.org',
      bcc: '',
      subject: 'Report',
      html,
    })
    await json('send', { id: rich.id })
    assert.equal(sent.length, 6)
    const out = sent[5] as {
      to: string[]
      cc: string[]
      html: string
      text: string
      attachments: {
        filename: string
        disposition: string
        contentId?: string
        content: Uint8Array
      }[]
    }
    assert.deepEqual(out.to, ['a@example.org', 'b@example.org'])
    assert.deepEqual(out.cc, ['c@example.org'])
    assert.ok(!out.html.includes('<script'))
    assert.ok(!out.html.includes('javascript:'))
    assert.ok(out.html.includes(`src="cid:${pic.id}@powerbox"`))
    assert.match(out.text, /Hello team/)
    assert.match(out.text, /ok \(https:\/\/ok\.example\)/)
    assert.deepEqual(
      out.attachments.map((a) => [a.filename, a.disposition, a.contentId]),
      [
        ['Q3 _report_.pdf', 'attachment', undefined],
        ['chart.png', 'inline', `${pic.id}@powerbox`],
      ],
    )
    assert.deepEqual(new Uint8Array(out.attachments[0].content), pdf)
    // The draft and its uploads are gone; Sent keeps a copy.
    assert.equal((await req('draft?id=' + rich.id)).status, 404)
    assert.equal((await req('upload?id=' + pic.id)).status, 404)
    const sentItem = (
      await json<{
        items: { id: string; attachments: string; recipient: string }[]
      }>('messages?folder=sent')
    ).items.find((m) => m.id === rich.id)!
    assert.equal(sentItem.recipient, 'a@example.org, b@example.org')
    assert.deepEqual(JSON.parse(sentItem.attachments), ['Q3 _report_.pdf'])
    const download = await req('attachment?index=0&id=' + rich.id)
    assert.deepEqual(new Uint8Array(await download.arrayBuffer()), pdf)
    const shownSent = await json<{ html: string }>('message?id=' + rich.id)
    assert.match(shownSent.html, /src="\/api\/inline\?id=/)

    // Turning on sending for a domain that's already onboarded but disabled
    // re-enables it and adds its DNS records under absolute names.
    await json('domain/action', {
      name: 'client.example',
      action: 'enable-sending',
    })
    assert.ok(
      cfCalls.includes(
        'PATCH zones/zone-client/email/sending/subdomains/send-1',
      ),
    )
    assert.deepEqual(dnsCreated, ['cf-bounce.client.example'])

    // Managed rotation redeploys with the new secret and confirms it at once.
    const before = managedEnv.RELAY_SECRET
    const rotatedClient = await json<Managed>('account/action', {
      id: client.id,
      action: 'rotate-secret',
    })
    assert.equal(rotatedClient.notice, null)
    assert.equal(rotatedClient.state, 'ready')
    assert.notEqual(managedEnv.RELAY_SECRET, before)
    assert.equal(
      (await db
        .prepare('SELECT previous_until FROM accounts WHERE id=?')
        .bind(client.id)
        .first<{ previous_until: number }>())!.previous_until > Date.now(),
      true,
    )

    // A Worker with the relay's name that Powerbox didn't deploy is never replaced.
    scripts.get('powerbox-relay')!.tags = ['someone-else']
    const clash = await req('account/action', {
      id: client.id,
      action: 'deploy',
    })
    assert.equal(clash.status, 409)
    assert.match(await clash.text(), /already exists/)
    scripts.get('powerbox-relay')!.tags = uploaded.tags

    // The host account joins the main account instead of getting a relay.
    const host = await json<Managed>('account', {
      label: 'Host',
      token: cfToken,
      cloudflareAccount: hostAccount,
      deploy: true,
    })
    assert.equal(host.home, true)
    assert.equal(host.automated, true)
    assert.match(host.notice ?? '', /main account/)
    assert.equal(scripts.size, 1, 'no relay deployed on the host account')

    // Removing a managed account deletes its relay from Cloudflare.
    await json('domain/action', {
      name: 'client.example',
      action: 'disconnect',
    })
    const removed = await json<{ ok: boolean; warning: string | null }>(
      'account/action',
      {
        id: client.id,
        action: 'remove',
      },
    )
    assert.equal(removed.warning, null)
    assert.equal(scripts.size, 0)
    assert.ok(cfCalls.some((c) => c.startsWith('DELETE ')))

    // Accounts with domains can't be removed; the main account never can.
    assert.equal(
      (await req('account/action', { id: acme.id, action: 'remove' })).status,
      409,
    )
    assert.equal(
      (await req('account/action', { id: 'home', action: 'remove' })).status,
      400,
    )
    await json('domain/action', { name: 'acme.example', action: 'disconnect' })
    await json('account/action', { id: acme.id, action: 'remove' })
    assert.equal(
      await deliver('hi@acme.example').catch((e: Error) => e.message),
      'Powerbox answered 401: Unknown relay.',
    )
  } finally {
    globalThis.fetch = realFetch
    await mf.dispose()
  }
})
