import { test } from 'node:test'
import { migrate } from './migrate'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { pkceChallenge } from '../src/server/device-auth'
import { receive } from '../src/server/mail'

test('production Worker sessions protect address, mail, draft and attachment operations', async () => {
  const root = resolve('dist/server')
  const names = [
    'index.js',
    ...(await readdir(root + '/assets'))
      .filter((f) => f.endsWith('.js'))
      .map((f) => 'assets/' + f),
  ]
  const origin = 'https://powerbox.example',
    owner = 'owner@example.com',
    setup = crypto.randomUUID()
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
        BETTER_AUTH_SECRET: crypto.randomUUID(),
        OWNER_EMAIL: owner,
        SETUP_KEY: setup,
        MAIL_DOMAINS: 'example.com=local,other.example=local',
      },
    }),
  )
  let cookie = ''
  const req = (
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
    assert.equal((await req('messages')).status, 401)
    // An edition's endpoints need a session too; this edition has none.
    assert.equal((await req('edition/screens')).status, 401)

    // App pages: every script carries this response's nonce, and the policy
    // allows nothing else to run. Each response gets a fresh nonce.
    const nonces = new Set<string>()
    for (const path of ['/', '/login', '/login', '/setup', '/reset-password']) {
      const page = await mf.dispatchFetch(origin + path)
      const html = await page.text()
      const policy = page.headers.get('content-security-policy') || ''
      const nonce = /'nonce-([^']+)'/.exec(policy)?.[1]
      assert.ok(nonce, path + ' has a script nonce: ' + policy)
      nonces.add(nonce)
      assert.match(policy, /script-src 'nonce-[^']+' 'strict-dynamic'/)
      assert.doesNotMatch(policy, /script-src[^;]*unsafe-(inline|eval)/)
      assert.match(policy, /object-src 'none'/)
      assert.match(policy, /frame-ancestors 'none'/)
      const scripts = [...html.matchAll(/<script\b[^>]*>/g)].map((m) => m[0])
      assert.ok(scripts.length > 0, path + ' renders scripts')
      for (const tag of scripts)
        assert.ok(tag.includes(`nonce="${nonce}"`), path + ': ' + tag)
      assert.ok(html.includes(`property="csp-nonce" content="${nonce}"`))
    }
    assert.equal(nonces.size, 5)
    const status = async () =>
      (await (await req('auth/setup-status')).json()).done
    assert.equal(await status(), false)
    const password = crypto.randomUUID()
    const signup = { email: owner, name: 'Owner', password }
    assert.equal((await req('auth/sign-up/email', signup)).status, 403)
    assert.equal(
      (
        await req(
          'auth/sign-up/email',
          { ...signup, email: 'other@example.net' },
          { 'x-powerbox-setup': setup },
        )
      ).status,
      403,
    )
    const created = await req('auth/sign-up/email', signup, {
      'x-powerbox-setup': setup,
    })
    assert.equal(
      created.status,
      200,
      created.status === 200 ? '' : await created.text(),
    )
    const login = await req('auth/sign-in/email', { email: owner, password })
    assert.equal(login.status, 200)
    cookie = login.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ')
    assert.ok(cookie)
    const signedIn = await req('session')
    assert.equal(signedIn.status, 200)
    // Apps are off unless APPS is on: the session says so, and their
    // endpoints don't exist. With one owner, there's no team either.
    const { apps, team } = await signedIn.json()
    assert.deepEqual({ apps, team }, { apps: false, team: false })
    for (const path of ['apps', 'app/commands', 'notifications', 'builder'])
      assert.equal((await req(path)).status, 404, path)
    assert.equal((await req('app/install', { id: 'scam-shield' })).status, 404)
    assert.equal((await req('edition/screens')).status, 404)
    assert.equal(
      (await req('edition/screens', {}, { origin: 'https://evil.example' }))
        .status,
      403,
    )

    // Setup closes once the owner exists, even with the right key.
    assert.equal(await status(), true)
    assert.equal(
      (await req('auth/sign-up/email', signup, { 'x-powerbox-setup': setup }))
        .status,
      409,
    )

    // A native app signed in as the owner, by PKCE.
    const device = async () => {
      const codeVerifier = 'v'.repeat(48) + crypto.randomUUID()
      const client = {
        clientId: 'powerbox-desktop',
        redirectUri: 'powerbox://callback',
      }
      const approved = await req('v1/auth/authorize', {
        ...client,
        deviceName: 'MacBook',
        codeChallenge: await pkceChallenge(codeVerifier),
      })
      const exchanged = await req('v1/auth/token', {
        ...client,
        grantType: 'authorization_code',
        code: ((await approved.json()) as { code: string }).code,
        codeVerifier,
      })
      assert.equal(exchanged.status, 200)
      const tokens = (await exchanged.json()) as {
        accessToken: string
        refreshToken: string
      }
      return {
        open: async () =>
          (
            await mf.dispatchFetch(origin + '/api/v1/meta', {
              headers: { Authorization: 'Bearer ' + tokens.accessToken },
            })
          ).status,
        refresh: async () =>
          (
            await req('v1/auth/token', {
              grantType: 'refresh_token',
              refreshToken: tokens.refreshToken,
              clientId: client.clientId,
            })
          ).status,
      }
    }
    const beforeReset = await device()
    assert.equal(await beforeReset.open(), 200)

    // A forgotten password: the owner email and setup key set a new one,
    // and every session and device ends.
    const fresh = crypto.randomUUID()
    const recover = (body: object) => req('auth/recover', body)
    assert.equal(
      (
        await recover({
          email: owner,
          setupKey: setup + 'x',
          newPassword: fresh,
        })
      ).status,
      403,
    )
    assert.equal(
      (
        await recover({
          email: 'other@example.net',
          setupKey: setup,
          newPassword: fresh,
        })
      ).status,
      403,
    )
    assert.equal(
      (await recover({ email: owner, setupKey: setup, newPassword: 'short' }))
        .status,
      400,
    )
    assert.equal(
      (await recover({ email: owner, setupKey: setup, newPassword: fresh }))
        .status,
      200,
    )
    assert.equal((await req('session')).status, 401)
    assert.equal(await beforeReset.open(), 401)
    assert.equal(await beforeReset.refresh(), 401)
    assert.equal(
      (await req('auth/sign-in/email', { email: owner, password })).status,
      401,
    )
    const again = await req('auth/sign-in/email', {
      email: owner,
      password: fresh,
    })
    assert.equal(again.status, 200)
    cookie = again.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ')
    assert.equal((await req('session')).status, 200)
    // Changing the password signs other devices out only when asked to.
    const change = async (
      currentPassword: string,
      newPassword: string,
      revokeOtherSessions: boolean,
    ) => {
      const res = await req('auth/change-password', {
        currentPassword,
        newPassword,
        revokeOtherSessions,
      })
      const cookies = res.headers.getSetCookie()
      if (cookies.length)
        cookie = cookies.map((c) => c.split(';')[0]).join('; ')
      return res.status
    }
    const app = await device()
    const next = crypto.randomUUID()
    assert.equal(await change('not the password', next, true), 400)
    assert.equal(await change(fresh, next, false), 200)
    assert.equal(await app.open(), 200)
    assert.equal(await change(next, fresh, true), 200)
    assert.equal(await app.open(), 401)
    assert.equal(await app.refresh(), 401)
    assert.equal((await req('session')).status, 200)
    // Five attempts per address every 15 minutes, right or wrong.
    assert.equal(
      (await recover({ email: owner, setupKey: 'nope', newPassword: fresh }))
        .status,
      403,
    )
    assert.equal(
      (await recover({ email: owner, setupKey: setup, newPassword: fresh }))
        .status,
      429,
    )
    const address = 'hello@example.com'
    assert.equal(
      (await req('address', { address }, { origin: 'https://other.example' }))
        .status,
      403,
    )
    assert.equal(
      (await req('address', { address: 'hello@foreign.example' })).status,
      404,
    )
    assert.equal((await req('address', { address })).status, 200)
    const env = {
      DB: db,
      MAIL: await mf.getR2Bucket('MAIL'),
    } as unknown as Env
    const raw = [
      'From: Sender <sender@example.net>',
      'To: other@example.net',
      'Subject: Receipt',
      'Message-ID: <receipt@example.net>',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary=test',
      '',
      '--test',
      'Content-Type: text/plain',
      '',
      'Received safely',
      '--test',
      'Content-Type: text/plain',
      'Content-Disposition: attachment; filename="invoice.txt"',
      '',
      'invoice contents',
      '--test--',
      '',
    ].join('\r\n')
    const event = (to: string) =>
      ({
        to,
        from: 'sender@example.net',
        rawSize: raw.length,
        raw: new Response(raw).body,
        setReject(reason: string) {
          throw new Error(reason)
        },
      }) as ForwardableEmailMessage
    await assert.rejects(
      receive(event('unknown@example.com'), env),
      /Unknown mailbox/,
    )
    await receive(event(address), env)
    await receive(event(address), env)
    const { items } = (await (await req('messages')).json()) as {
      items: { id: string; thread_id: string; subject: string }[]
    }
    assert.equal(items.length, 1)
    assert.equal(items[0].subject, 'Receipt')
    const file = await req(
      'attachment?index=0&id=' + encodeURIComponent(items[0].id),
    )
    assert.match(file.headers.get('content-disposition') || '', /attachment/)
    assert.match(await file.text(), /invoice contents/)
    // Mail actions run on D1: trash with undo, reply all, forward with files,
    // the source view, and Trash emptied for good.
    const act = async (input: Record<string, unknown>) => {
      const res = await req('act', input)
      assert.equal(res.status, 200, await res.clone().text())
      return (await res.json()) as {
        changed: number
        undo: Record<string, unknown>[]
      }
    }
    const threads = [items[0].thread_id]
    const trashed = await act({ action: 'trash', threads })
    assert.equal(trashed.changed, 1)
    const inTrash = (await (await req('messages?folder=trash')).json()) as {
      items: { count: number }[]
    }
    assert.equal(inTrash.items[0].count, 1)
    for (const step of trashed.undo) await act(step)
    assert.equal(
      ((await (await req('messages')).json()) as { items: unknown[] }).items
        .length,
      1,
    )
    assert.equal(
      (await req('act', { action: 'nonsense', threads })).status,
      400,
    )
    const forward = (await (
      await req('draft/new', { parent: items[0].id, mode: 'forward' })
    ).json()) as {
      id: string
      subject: string
      forward: string
      attachments: { name: string }[]
    }
    assert.equal(forward.subject, 'Fwd: Receipt')
    assert.equal(forward.forward, items[0].id)
    assert.deepEqual(
      forward.attachments.map((a) => a.name),
      ['invoice.txt'],
    )
    assert.equal((await req('draft/delete', { id: forward.id })).status, 200)
    const source = await req(
      'original?view=1&id=' + encodeURIComponent(items[0].id),
    )
    assert.match(source.headers.get('content-type') || '', /^text\/plain/)
    assert.match(source.headers.get('content-security-policy') || '', /sandbox/)
    assert.match(await source.text(), /Message-ID: <receipt@example.net>/)
    await act({ action: 'block', pattern: 'sender@example.net' })
    assert.deepEqual(
      (
        (await (await req('blocked')).json()) as {
          items: { pattern: string }[]
        }
      ).items.map((b) => b.pattern),
      ['sender@example.net'],
    )
    await act({ action: 'unblock', pattern: 'sender@example.net' })
    const session = (await (await req('session')).json()) as {
      domains: { name: string; simulated: boolean }[]
    }
    assert.deepEqual(
      session.domains.map((d) => d.name),
      ['example.com', 'other.example'],
    )
    assert.equal(
      (await req('address', { address: 'team@other.example', name: 'Team' }))
        .status,
      200,
    )
    await receive(event('team@other.example'), env)
    const scoped = async (scope: string) =>
      (
        (await (
          await req('messages?scope=' + encodeURIComponent(scope))
        ).json()) as {
          items: { address: string }[]
        }
      ).items.map((m) => m.address)
    assert.deepEqual(await scoped('@other.example'), ['team@other.example'])
    assert.deepEqual(await scoped(address), [address])
    assert.equal((await scoped('')).length, 2)
    await assert.rejects(
      receive(event('random@other.example'), env),
      /Unknown mailbox/,
    )
    assert.equal(
      (
        await req('domain/action', {
          name: 'other.example',
          action: 'catch-all-on',
        })
      ).status,
      200,
    )
    await receive(event('random@other.example'), env)
    assert.deepEqual((await scoped('@other.example')).sort(), [
      'random@other.example',
      'team@other.example',
    ])
    assert.equal(
      (
        await req('domain/action', {
          name: 'other.example',
          action: 'disconnect',
        })
      ).status,
      200,
    )
    await assert.rejects(
      receive(event('team@other.example'), env),
      /Unknown mailbox/,
    )
    // Drafts: many at once, version-checked so windows can't overwrite each other.
    const draft = {
      id: crypto.randomUUID(),
      from: address,
      to: 'person@example.org',
      cc: '',
      bcc: '',
      subject: 'Hi',
      html: '<p>Draft</p>',
    }
    const saved = (await (
      await req('draft', { ...draft, version: null })
    ).json()) as { version: number }
    assert.equal(saved.version, 1)
    assert.equal((await req('draft', { ...draft, version: null })).status, 409)
    const second = (await (
      await req('draft/new', { from: address })
    ).json()) as { id: string; version: number }
    assert.equal(second.version, 1)
    const listed = (await (await req('drafts')).json()) as {
      items: { id: string }[]
    }
    assert.deepEqual(
      listed.items.map((d) => d.id).sort(),
      [draft.id, second.id].sort(),
    )
    assert.equal(
      (await req('draft', { ...draft, html: '<p>Edited</p>', version: 1 }))
        .status,
      200,
    )
    const stale = await req('draft', {
      ...draft,
      html: '<p>Old window</p>',
      version: 1,
    })
    assert.equal(stale.status, 409)
    assert.match(await stale.text(), /another window/)
    const loaded = (await (await req('draft?id=' + draft.id)).json()) as {
      html: string
      version: number
    }
    assert.equal(loaded.html, '<p>Edited</p>')
    assert.equal(loaded.version, 2)
    assert.equal((await req('auth/sign-out', {})).status, 200)
    assert.equal((await req('session')).status, 401)
    assert.equal(
      (await req('attachment?index=0&id=' + encodeURIComponent(items[0].id)))
        .status,
      401,
    )
  } finally {
    await mf.dispose()
  }
})
