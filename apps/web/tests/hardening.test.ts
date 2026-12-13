import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { prefixedR2, scopeR2Key, storeAsD1 } from '@powerbox/storage'
import { sqliteStore } from '@powerbox/storage/sqlite'
import { Problem, type Settings } from '../src/server/access'
import { createApiKey } from '../src/server/api-keys'
import { isSafeProxyUrl, proxied, proxyImage } from '../src/server/content'
import { newDraft, saveDraft } from '../src/server/drafts'
import { connectLive } from '../src/server/live'
import { parse } from '../src/server/mail'
import { exportMbox, importMail, splitMbox } from '../src/server/mbox'
import { v1Api } from '../src/server/v1'
import { renderWranglerConfig } from '../scripts/init.mjs'

function memoryStore() {
  const file = new DatabaseSync(':memory:')
  for (const name of readdirSync('migrations').sort())
    file.exec(readFileSync('migrations/' + name, 'utf8'))
  return sqliteStore(file)
}

function fakeR2() {
  const map = new Map<string, Uint8Array>()
  return {
    async put(key: string, value: string | ArrayBuffer | Uint8Array) {
      const bytes =
        typeof value === 'string'
          ? new TextEncoder().encode(value)
          : value instanceof Uint8Array
            ? value
            : new Uint8Array(value)
      map.set(key, bytes)
    },
    async get(key: string) {
      const bytes = map.get(key)
      if (!bytes) return null
      return {
        arrayBuffer: async () => bytes.slice().buffer,
        json: async () => JSON.parse(new TextDecoder().decode(bytes)),
      }
    },
    async delete(keys: string | string[]) {
      for (const k of Array.isArray(keys) ? keys : [keys]) map.delete(k)
    },
  } as unknown as R2Bucket
}

async function readStream(
  stream: ReadableStream<Uint8Array>,
): Promise<Uint8Array> {
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    size += value.byteLength
  }
  const out = new Uint8Array(size)
  let offset = 0
  for (const c of chunks) {
    out.set(c, offset)
    offset += c.byteLength
  }
  return out
}

test('image proxy signatures are workspace-scoped and block SSRF / private redirects', async () => {
  const sharedSecret = 's'.repeat(40)
  const envA = {
    BETTER_AUTH_SECRET: sharedSecret,
    WORKSPACE_ID: 'ws_alpha',
  } as unknown as Settings
  const envB = {
    BETTER_AUTH_SECRET: sharedSecret,
    WORKSPACE_ID: 'ws_beta',
  } as unknown as Settings

  const targetUrl = 'https://cdn.example.com/logo.png'
  const signedPathA = await proxied(envA, targetUrl)
  const paramsA = new URLSearchParams(signedPathA.split('?')[1])
  const sigA = paramsA.get('s')!

  const okFetch = (async () =>
    new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
      status: 200,
      headers: { 'Content-Type': 'image/png' },
    })) as typeof fetch

  // Valid in Workspace A.
  const resA = await proxyImage(envA, targetUrl, sigA, okFetch)
  assert.equal(resA.status, 200)

  // Replaying Workspace A's signed proxy URL in Workspace B must fail with 403.
  await assert.rejects(
    proxyImage(envB, targetUrl, sigA, okFetch),
    (err) => err instanceof Problem && err.status === 403,
  )

  // Private / loopback / metadata / IPv6 / obfuscated IP targets are rejected.
  const unsafeUrls = [
    'http://127.0.0.1/secret.png',
    'http://169.254.169.254/latest/meta-data/',
    'http://10.0.0.1/internal.png',
    'http://172.16.0.5/internal.png',
    'http://192.168.1.1/router.png',
    'http://[::1]/loopback.png',
    'http://[fe80::1]/linklocal.png',
    'http://[::ffff:127.0.0.1]/mapped.png',
    'http://2130706433/decimal-loopback.png',
    'http://localhost/admin.png',
    'http://service.internal/img.png',
    'https://user:pass@cdn.example.com/img.png',
  ]
  for (const u of unsafeUrls) {
    assert.equal(isSafeProxyUrl(u), false, `expected unsafe: ${u}`)
  }
  assert.equal(isSafeProxyUrl('https://cdn.example.com/logo.png'), true)

  // Redirect from a signed public URL into a private metadata IP is blocked.
  const redirectFetch = (async () =>
    new Response(null, {
      status: 302,
      headers: { Location: 'http://169.254.169.254/latest/meta-data/' },
    })) as typeof fetch
  await assert.rejects(
    proxyImage(envA, targetUrl, sigA, redirectFetch),
    (err) => err instanceof Problem && err.status === 400,
  )

  // Redirect from a public URL to another public URL succeeds.
  let hops = 0
  const publicRedirectFetch = (async () => {
    hops++
    if (hops === 1) {
      return new Response(null, {
        status: 302,
        headers: { Location: 'https://images.example.net/final.png' },
      })
    }
    return new Response(new Uint8Array([1, 2, 3]), {
      status: 200,
      headers: { 'Content-Type': 'image/png' },
    })
  }) as typeof fetch
  const redirected = await proxyImage(
    envA,
    targetUrl,
    sigA,
    publicRedirectFetch,
  )
  assert.equal(redirected.status, 200)
  assert.equal(hops, 2)
})

test('scoped API keys cannot mint PKCE device tokens, touch unscoped message IDs, or open session endpoints', async () => {
  const db = memoryStore()
  const r2 = fakeR2()
  const env = {
    DB: storeAsD1(db),
    MAIL: r2,
    BETTER_AUTH_URL: 'https://mail.example.com',
    BETTER_AUTH_SECRET: 's'.repeat(40),
  } as unknown as Settings
  const ctx = {
    waitUntil() {},
    passThroughOnException() {},
  } as unknown as ExecutionContext

  await db.run("INSERT INTO domains(name, created_at) VALUES ('acme.dev', 1)")
  await db.run(
    "INSERT INTO addresses(address, created_by, created_at, source, active) VALUES ('support@acme.dev', 'owner@acme.dev', 1, 'manual', 1)",
  )
  await db.run(
    "INSERT INTO addresses(address, created_by, created_at, source, active) VALUES ('ceo@acme.dev', 'owner@acme.dev', 1, 'manual', 1)",
  )
  await db.run(
    `INSERT INTO messages(id, address, folder, sender, recipient, subject, body, created_at, thread_id)
     VALUES ('m-support', 'support@acme.dev', 'inbox', 'c@ex.net', 'support@acme.dev', 'Help', 'Hi', 100, 't-support')`,
  )
  await db.run(
    `INSERT INTO messages(id, address, folder, sender, recipient, subject, body, created_at, thread_id)
     VALUES ('m-ceo', 'ceo@acme.dev', 'inbox', 'board@ex.net', 'ceo@acme.dev', 'Board deck', 'Secret', 101, 't-ceo')`,
  )

  const ceoDraft = await newDraft(env, db, 'owner@acme.dev', {
    from: 'ceo@acme.dev',
    to: 'board@ex.net',
    subject: 'Private draft',
  })
  await saveDraft(
    db,
    'owner@acme.dev',
    {
      id: ceoDraft.id,
      from: 'ceo@acme.dev',
      to: 'board@ex.net',
      cc: '',
      bcc: '',
      subject: 'Private draft',
      html: '<p>Confidential</p>',
    },
    ceoDraft.version,
  )

  const { secret: scopedSecret } = await createApiKey(
    db,
    { email: 'owner@acme.dev', admin: true, send: true },
    {
      name: 'Support Bot',
      mode: 'draft-only',
      addresses: ['support@acme.dev'],
    },
  )

  const call = (path: string, method = 'GET', body?: unknown) =>
    v1Api(
      new Request('https://mail.example.com/api/v1/' + path, {
        method,
        headers: {
          Authorization: `Bearer ${scopedSecret}`,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      }),
      env,
      ctx,
    )

  // 1. Cannot escalate to a native PKCE device token!
  await assert.rejects(
    call('auth/authorize', 'POST', {
      clientId: 'evil-client',
      deviceName: 'Attacker',
      redirectUri: 'powerbox://cb',
      codeChallenge: 'a'.repeat(43),
    }),
    (e) => e instanceof Problem && e.status === 403,
  )

  // 2. Cannot access devices, push subscriptions, live WS, or workspace-wide sync log.
  await assert.rejects(
    call('devices'),
    (e) => e instanceof Problem && e.status === 403,
  )
  await assert.rejects(
    call('push'),
    (e) => e instanceof Problem && e.status === 403,
  )
  await assert.rejects(
    call('push/register', 'POST', { platform: 'apns', endpoint: 'tok' }),
    (e) => e instanceof Problem && e.status === 403,
  )
  await assert.rejects(
    call('live'),
    (e) => e instanceof Problem && e.status === 403,
  )
  await assert.rejects(
    call('sync?cursor=0'),
    (e) => e instanceof Problem && e.status === 403,
  )

  // 3. Cannot mutate unscoped message via `ids` or `states`, or block senders workspace-wide.
  await assert.rejects(
    call('actions', 'POST', { action: 'archive', ids: ['m-ceo'] }),
    (e) => e instanceof Problem && e.status === 403,
  )
  await assert.rejects(
    call('actions', 'POST', {
      action: 'restore',
      states: [
        {
          id: 'm-ceo',
          folder: 'trash',
          unread: 0,
          starred: 0,
          prior_folder: null,
          snoozed_until: null,
        },
      ],
    }),
    (e) => e instanceof Problem && e.status === 403,
  )
  await assert.rejects(
    call('actions', 'POST', { action: 'block', pattern: 'board@ex.net' }),
    (e) => e instanceof Problem && e.status === 403,
  )

  // 4. Cannot delete a draft belonging to an unscoped address.
  await assert.rejects(
    call('drafts', 'POST', { op: 'delete', id: ceoDraft.id }),
    (e) => e instanceof Problem && e.status === 403,
  )

  // 5. Scoped message mutation succeeds cleanly.
  const okAct = await call('actions', 'POST', {
    action: 'archive',
    ids: ['m-support'],
  })
  assert.equal(okAct.status, 200)
})

test('connectLive strips spoofed actor headers before forwarding to LiveHub', async () => {
  let seenHeaders: Headers | null = null
  const env = {
    WORKSPACE_ID: 'ws_alpha',
    LIVE: {
      idFromName: (name: string) => name,
      get: () => ({
        fetch: async (req: Request) => {
          seenHeaders = req.headers
          return new Response(null, { status: 200 })
        },
      }),
    },
  } as unknown as Settings

  await connectLive(
    new Request('https://mail.example.com/api/live', {
      headers: {
        Upgrade: 'websocket',
        'x-powerbox-actor-email': 'spoofed@evil.test',
        'x-powerbox-actor-name': 'Spoofed Admin',
      },
    }),
    env,
    { email: 'real@acme.dev', admin: false, send: true },
  )
  assert.equal(seenHeaders!.get('x-powerbox-actor-email'), 'real@acme.dev')
  assert.equal(seenHeaders!.get('x-powerbox-actor-name'), null)
})

test('scopeR2Key rejects backslashes, control characters, and traversal', () => {
  assert.equal(scopeR2Key('ws_alpha', 'mail/a/1'), 'tenants/ws_alpha/mail/a/1')
  assert.throws(() => scopeR2Key('ws_alpha', 'mail\\..\\ws_beta\\secret'))
  assert.throws(() => scopeR2Key('ws_alpha', 'mail/a\n1'))
  assert.throws(() => scopeR2Key('ws_alpha', '/etc/passwd'))
  assert.throws(() => scopeR2Key('ws_alpha', '../ws_beta/mail/1'))
})

test('prefixedR2 keeps native R2 object getters working (body, size, text)', async () => {
  // workerd's R2 objects expose fields as prototype getters with a brand
  // check, like a private field: calling them with a Proxy as `this` throws
  // "Illegal invocation", and spreading them drops the fields.
  class NativeObject {
    #key: string
    #bytes: Uint8Array
    constructor(key: string, bytes: Uint8Array) {
      this.#key = key
      this.#bytes = bytes
    }
    get key() {
      return this.#key
    }
    get size() {
      return this.#bytes.byteLength
    }
    get body() {
      return new Response(this.#bytes).body
    }
    text() {
      return Promise.resolve(new TextDecoder().decode(this.#bytes))
    }
  }
  const store = new Map<string, Uint8Array>()
  const bucket = {
    async put(key: string, value: string) {
      store.set(key, new TextEncoder().encode(value))
      return new NativeObject(key, store.get(key)!)
    },
    async get(key: string) {
      const bytes = store.get(key)
      return bytes ? new NativeObject(key, bytes) : null
    },
    async head(key: string) {
      return this.get(key)
    },
    async list({ prefix }: { prefix: string }) {
      return {
        objects: [...store.keys()]
          .filter((k) => k.startsWith(prefix))
          .map((k) => new NativeObject(k, store.get(k)!)),
        truncated: false,
        delimitedPrefixes: [],
      }
    },
  } as unknown as R2Bucket
  const r2 = prefixedR2(bucket, 'ws_alpha')
  const put = await r2.put('raw/1', 'hello')
  assert.equal(put?.key, 'raw/1')
  assert.equal(put?.size, 5)
  const got = await r2.get('raw/1')
  assert.ok(got)
  assert.equal(got.key, 'raw/1')
  assert.equal(got.size, 5)
  assert.equal(await new Response(got.body).text(), 'hello')
  assert.equal(await (await r2.get('raw/1'))!.text(), 'hello')
  assert.equal((await r2.head('raw/1'))?.size, 5)
  const listed = await r2.list()
  assert.deepEqual(
    listed.objects.map((o) => [o.key, o.size]),
    [['raw/1', 5]],
  )
  assert.deepEqual([...store.keys()], ['tenants/ws_alpha/raw/1'])
})

test('Gmail Takeout / Fastmail style .mbox with BOM and attachments round-trips through backup and restore', async () => {
  const db = memoryStore()
  const env = { MAIL: fakeR2() } as unknown as Settings
  await db.run(
    "INSERT INTO domains(name, created_at, account_id) VALUES ('acme.dev', 1, 'home')",
  )
  await db.run(
    "INSERT INTO addresses(address, created_by, created_at, source, active) VALUES ('founder@acme.dev', 'x', 1, 'manual', 1)",
  )

  // Real-world Gmail Takeout format: UTF-8 BOM, numeric @xxx sender, timezone before year,
  // multipart attachment, mboxrd >From escaping, and no blank line before message 2.
  const gmailMbox =
    '\uFEFF' +
    [
      'From 1789123456789012345@xxx Tue Jan 14 10:20:30 +0000 2025',
      'From: Stripe <billing@stripe.com>',
      'To: founder@acme.dev',
      'Date: Tue, 14 Jan 2025 10:20:30 +0000',
      'Subject: Your January invoice',
      'Message-ID: <stripe-inv-1@stripe.com>',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="mix123"',
      '',
      '--mix123',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Invoice attached.',
      '>From the billing team',
      '--mix123',
      'Content-Type: text/plain; name="invoice.txt"',
      'Content-Disposition: attachment; filename="invoice.txt"',
      '',
      'TOTAL: $29.00',
      '--mix123--',
      'From 1789123456789012346@xxx Wed Jan 15 08:00:00 +0000 2025',
      'From: Fastmail <support@fastmail.com>',
      'To: founder@acme.dev',
      'Date: Wed, 15 Jan 2025 08:00:00 +0000',
      'Subject: Migration complete',
      'Message-ID: <fm-mig-2@fastmail.com>',
      '',
      'Welcome over!',
      '',
    ].join('\n')

  const split = splitMbox(new TextEncoder().encode(gmailMbox))
  assert.equal(split.length, 2)

  const imported = await importMail(env, db, {
    bytes: new TextEncoder().encode(gmailMbox),
    format: 'mbox',
    folder: 'archive',
  })
  assert.equal(imported.imported, 2)
  assert.equal(imported.skipped, 0)

  // Export backup and restore into a brand-new workspace.
  const backup = await readStream(await exportMbox(env, db))
  const restoredDb = memoryStore()
  const restoredR2 = fakeR2()
  const restoredEnv = { MAIL: restoredR2 } as unknown as Settings
  await restoredDb.run(
    "INSERT INTO domains(name, created_at, account_id) VALUES ('acme.dev', 1, 'home')",
  )
  await restoredDb.run(
    "INSERT INTO addresses(address, created_by, created_at, source, active) VALUES ('founder@acme.dev', 'x', 1, 'manual', 1)",
  )
  const restored = await importMail(restoredEnv, restoredDb, {
    bytes: backup,
    format: 'mbox',
    folder: 'archive',
  })
  assert.equal(restored.imported, 2)

  const rows = await restoredDb.all<{
    subject: string
    raw_key: string
    attachments: string
  }>('SELECT subject, raw_key, attachments FROM messages ORDER BY created_at')
  assert.deepEqual(
    rows.map((r) => r.subject),
    ['Your January invoice', 'Migration complete'],
  )
  assert.deepEqual(JSON.parse(rows[0].attachments), ['invoice.txt'])
  const rawObj = await restoredR2.get(rows[0].raw_key)
  assert.ok(rawObj)
  const parsed = await parse(await rawObj.arrayBuffer())
  assert.match(parsed.text ?? '', /From the billing team/)
  assert.equal(parsed.attachments.length, 1)
  assert.equal(parsed.attachments[0].filename, 'invoice.txt')
})

test('OSS 1-command CLI generates Cloudflare Free-plan wrangler.jsonc with APPS off by default', () => {
  const freeConfig = JSON.parse(
    renderWranglerConfig({
      workerName: 'my-inbox',
      databaseName: 'my-inbox',
      databaseId: '11111111-1111-1111-1111-111111111111',
      bucketName: 'my-inbox-mail',
      authUrl: 'https://my-inbox.example.workers.dev',
      ownerEmail: 'me@example.com',
      accountId: 'a'.repeat(32),
      withApps: false,
    }),
  ) as Record<string, unknown>

  assert.equal(freeConfig.name, 'my-inbox')
  assert.equal(freeConfig.worker_loaders, undefined)
  assert.equal(freeConfig.ai, undefined)
  assert.equal(freeConfig.vectorize, undefined)
  assert.equal(freeConfig.queues, undefined)
  assert.equal((freeConfig.vars as Record<string, string>).APPS, undefined)

  const appsConfig = JSON.parse(
    renderWranglerConfig({
      workerName: 'my-inbox',
      databaseName: 'my-inbox',
      databaseId: '11111111-1111-1111-1111-111111111111',
      bucketName: 'my-inbox-mail',
      authUrl: 'https://my-inbox.example.workers.dev',
      ownerEmail: 'me@example.com',
      accountId: 'a'.repeat(32),
      withApps: true,
    }),
  ) as Record<string, unknown>
  assert.ok(Array.isArray(appsConfig.worker_loaders))
  assert.equal((appsConfig.vars as Record<string, string>).APPS, 'on')
})
