import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { d1Store } from '@powerbox/storage'
import { migrate } from './migrate'
import { pkceChallenge } from '../src/server/device-auth'
import { receive } from '../src/server/mail'
import { SYNC_RETENTION_MS, syncHousekeeping } from '../src/server/sync'

test('v1 Sync API supports OAuth PKCE device auth, delta sync, idempotency, push registration and live seq notices', async () => {
  const root = resolve('dist/server')
  const names = [
    'index.js',
    ...(await readdir(root + '/assets'))
      .filter((f) => f.endsWith('.js'))
      .map((f) => 'assets/' + f),
  ]
  const origin = 'https://powerbox.example'
  const owner = 'owner@example.com'
  const setup = crypto.randomUUID()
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
      durableObjects: { LIVE: { className: 'LiveHub', useSQLite: true } },
      bindings: {
        BETTER_AUTH_URL: origin,
        BETTER_AUTH_SECRET: crypto.randomUUID(),
        OWNER_EMAIL: owner,
        SETUP_KEY: setup,
        MAIL_DOMAINS: 'example.com=local',
      },
    }),
  )

  let cookie = ''
  const browserReq = (
    path: string,
    data?: unknown,
    headers: Record<string, string> = {},
  ) =>
    mf.dispatchFetch(origin + '/api/' + path, {
      method: data === undefined ? 'GET' : 'POST',
      headers: {
        origin,
        cookie,
        'Content-Type': 'application/json',
        ...headers,
      },
      body: data === undefined ? undefined : JSON.stringify(data),
    })

  try {
    const db = await mf.getD1Database('DB')
    await migrate(db)
    const password = crypto.randomUUID()
    assert.equal(
      (
        await browserReq(
          'auth/sign-up/email',
          { email: owner, name: 'Owner', password },
          { 'x-powerbox-setup': setup },
        )
      ).status,
      200,
    )
    const login = await browserReq('auth/sign-in/email', {
      email: owner,
      password,
    })
    cookie = login.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ')

    assert.equal(
      (await browserReq('address', { address: 'hello@example.com' })).status,
      200,
    )

    // 1. OAuth 2.0 PKCE authorize -> token exchange -> refresh rotation.
    const verifier = 'v'.repeat(48) + crypto.randomUUID().replace(/-/g, '')
    const challenge = await pkceChallenge(verifier)
    const authRes = await browserReq('v1/auth/authorize', {
      clientId: 'powerbox-desktop',
      deviceName: 'MacBook Pro',
      redirectUri: 'powerbox://callback',
      codeChallenge: challenge,
    })
    assert.equal(authRes.status, 200)
    const { code } = (await authRes.json()) as { code: string }

    // Bad verifier fails.
    const badExchange = await mf.dispatchFetch(origin + '/api/v1/auth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grantType: 'authorization_code',
        code,
        clientId: 'powerbox-desktop',
        redirectUri: 'powerbox://callback',
        codeVerifier: 'wrong'.repeat(12),
      }),
    })
    assert.equal(badExchange.status, 400)

    // Valid verifier succeeds (no Origin or cookies required!).
    const tokenRes = await mf.dispatchFetch(origin + '/api/v1/auth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grantType: 'authorization_code',
        code,
        clientId: 'powerbox-desktop',
        redirectUri: 'powerbox://callback',
        codeVerifier: verifier,
      }),
    })
    assert.equal(tokenRes.status, 200)
    const tokens = (await tokenRes.json()) as {
      accessToken: string
      refreshToken: string
      deviceId: string
    }

    // Replaying the same authorization code fails.
    const replay = await mf.dispatchFetch(origin + '/api/v1/auth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grantType: 'authorization_code',
        code,
        clientId: 'powerbox-desktop',
        redirectUri: 'powerbox://callback',
        codeVerifier: verifier,
      }),
    })
    assert.equal(replay.status, 400)

    // Rotate refresh token.
    const refreshedRes = await mf.dispatchFetch(origin + '/api/v1/auth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grantType: 'refresh_token',
        refreshToken: tokens.refreshToken,
        clientId: 'powerbox-desktop',
      }),
    })
    assert.equal(refreshedRes.status, 200)
    const rotated = (await refreshedRes.json()) as {
      accessToken: string
      refreshToken: string
      deviceId: string
    }
    assert.notEqual(rotated.accessToken, tokens.accessToken)
    assert.notEqual(rotated.refreshToken, tokens.refreshToken)

    // Old refresh token is rejected after rotation.
    assert.equal(
      (
        await mf.dispatchFetch(origin + '/api/v1/auth/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            grantType: 'refresh_token',
            refreshToken: tokens.refreshToken,
            clientId: 'powerbox-desktop',
          }),
        })
      ).status,
      401,
    )

    const bearerReq = (
      path: string,
      opts: { method?: string; data?: unknown; headers?: Record<string, string> } = {},
    ) =>
      mf.dispatchFetch(origin + '/api/v1/' + path, {
        method: opts.method ?? (opts.data === undefined ? 'GET' : 'POST'),
        headers: {
          Authorization: `Bearer ${rotated.accessToken}`,
          ...(opts.data !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...opts.headers,
        },
        body: opts.data === undefined ? undefined : JSON.stringify(opts.data),
      })

    // 2. Bootstrap meta + open v1 live socket over Bearer auth (no Origin).
    const meta = (await (await bearerReq('meta')).json()) as {
      cursor: number
      addresses: { address: string }[]
    }
    assert.ok(meta.addresses.some((a) => a.address === 'hello@example.com'))
    const startCursor = meta.cursor

    const liveRes = await mf.dispatchFetch(origin + '/api/v1/live', {
      headers: {
        Upgrade: 'websocket',
        Authorization: `Bearer ${rotated.accessToken}`,
      },
    })
    assert.equal(liveRes.status, 101)
    const ws = liveRes.webSocket!
    const notices: { kind: string; seq?: number }[] = []
    let wake: (() => void) | null = null
    ws.addEventListener('message', (e) => {
      if (e.data === 'pong') return
      notices.push(JSON.parse(String(e.data)))
      wake?.()
    })
    ws.accept()
    const waitNotice = (n: number) =>
      new Promise<void>((done, fail) => {
        const t = setTimeout(() => fail(new Error('Notices: ' + JSON.stringify(notices))), 5000)
        wake = () => notices.length >= n && (clearTimeout(t), done())
        wake()
      })

    // 3. Receive mail -> live socket hears { kind: 'mail', seq } and delta sync returns upsert.
    const env = {
      DB: db,
      MAIL: await mf.getR2Bucket('MAIL'),
      LIVE: await mf.getDurableObjectNamespace('LIVE'),
    } as unknown as Env
    const raw = [
      'From: Alice <alice@example.net>',
      'To: hello@example.com',
      'Subject: Sync test',
      'Message-ID: <sync1@example.net>',
      '',
      'Body text',
      '',
    ].join('\r\n')
    await receive(
      {
        to: 'hello@example.com',
        from: 'alice@example.net',
        rawSize: raw.length,
        raw: new Response(raw).body,
        setReject(reason: string) {
          throw new Error(reason)
        },
      } as unknown as ForwardableEmailMessage,
      env,
      { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
    )
    await waitNotice(1)
    assert.equal(notices[0].kind, 'mail')
    assert.ok((notices[0].seq ?? 0) > startCursor)

    const snap = (await (await bearerReq('messages')).json()) as {
      cursor: number
      items: { id: string; subject: string }[]
    }
    assert.equal(snap.items.length, 1)
    assert.equal(snap.items[0].subject, 'Sync test')
    const msgId = snap.items[0].id

    // 4. Idempotent action mutation replays cleanly without double execution.
    const act1 = await bearerReq('actions', {
      data: { action: 'star', ids: [msgId] },
      headers: { 'Idempotency-Key': 'star-op-1' },
    })
    assert.equal(act1.status, 200)
    assert.equal(act1.headers.get('x-idempotency-replayed'), null)
    const body1 = (await act1.json()) as { changed: number; seq: number }
    assert.equal(body1.changed, 1)

    const act2 = await bearerReq('actions', {
      data: { action: 'star', ids: [msgId] },
      headers: { 'Idempotency-Key': 'star-op-1' },
    })
    assert.equal(act2.status, 200)
    assert.equal(act2.headers.get('x-idempotency-replayed'), '1')
    assert.deepEqual(await act2.json(), body1)

    // 5. Delta sync returns both the received message and the star update in order.
    const delta = (await (
      await bearerReq(`sync?cursor=${startCursor}`)
    ).json()) as {
      cursor: number
      reset: boolean
      changes: { entity: string; id: string; op: string }[]
    }
    assert.equal(delta.reset, false)
    assert.ok(delta.changes.some((c) => c.entity === 'message' && c.id === msgId))
    assert.ok(delta.cursor >= body1.seq)

    // 6. Push token registration & deletion.
    const pushReg = (await (
      await bearerReq('push/register', {
        data: { platform: 'apns', endpoint: 'apns-token-123' },
      })
    ).json()) as { id: string }
    const pushList = (await (await bearerReq('push')).json()) as {
      items: { id: string; platform: string }[]
    }
    assert.equal(pushList.items.length, 1)
    assert.equal(pushList.items[0].id, pushReg.id)
    assert.equal((await bearerReq(`push/${pushReg.id}`, { method: 'DELETE' })).status, 200)

    // 7. Pruning sync_log signals reset: true for stale cursors.
    await syncHousekeeping(d1Store(db), Date.now() + SYNC_RETENTION_MS + 10_000)
    const stale = (await (
      await bearerReq(`sync?cursor=${startCursor}`)
    ).json()) as { reset: boolean }
    assert.equal(stale.reset, true)

    // 8. Device revocation invalidates the Bearer token immediately.
    const devices = (await (await browserReq('v1/devices')).json()) as {
      items: { id: string; name: string }[]
    }
    assert.equal(devices.items.length, 1)
    assert.equal(devices.items[0].name, 'MacBook Pro')
    assert.equal(
      (await browserReq('v1/auth/revoke', { deviceId: rotated.deviceId })).status,
      200,
    )
    assert.equal((await bearerReq('meta')).status, 401)
    ws.close(1000)
  } finally {
    await mf.dispose()
  }
})
