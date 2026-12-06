import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { migrate } from './migrate'
import { receive } from '../src/server/mail'

test('open tabs hear about new mail and other tabs’ changes, over a signed-in, same-origin socket', async () => {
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
  const socket = (headers: Record<string, string> = {}) =>
    mf.dispatchFetch(origin + '/api/live', {
      headers: { Upgrade: 'websocket', origin, cookie, ...headers },
    })
  try {
    const db = await mf.getD1Database('DB')
    await migrate(db)
    const password = crypto.randomUUID()
    assert.equal(
      (
        await req(
          'auth/sign-up/email',
          { email: owner, name: 'Owner', password },
          { 'x-powerbox-setup': setup },
        )
      ).status,
      200,
    )
    assert.equal((await socket()).status, 401)
    const login = await req('auth/sign-in/email', { email: owner, password })
    cookie = login.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ')

    // Another site's page can't open one with this person's cookies.
    assert.equal((await socket({ origin: 'https://evil.example' })).status, 403)

    const opened = await socket()
    assert.equal(opened.status, 101)
    const ws = opened.webSocket!
    const heard: { kind: string; tab?: string }[] = []
    let next: (() => void) | null = null
    ws.addEventListener('message', (event) => {
      if (event.data === 'pong') return
      heard.push(JSON.parse(String(event.data)))
      next?.()
    })
    ws.accept()
    const hear = (count: number) =>
      new Promise<void>((done, fail) => {
        const timer = setTimeout(
          () => fail(new Error('Heard ' + JSON.stringify(heard))),
          5000,
        )
        next = () => heard.length >= count && (clearTimeout(timer), done())
        next()
      })

    // A change names the tab that made it; draft autosaves aren't announced.
    const created = await (
      await req('draft/new', {}, { 'x-powerbox-tab': 'tab-a' })
    ).json()
    await hear(1)
    assert.deepEqual(heard[0], { kind: 'change', tab: 'tab-a' })
    assert.equal(
      (
        await req('draft', {
          id: created.id,
          from: created.from,
          to: '',
          cc: '',
          bcc: '',
          subject: 'Still writing',
          html: '<p>Hi</p>',
          version: created.version,
        })
      ).status,
      200,
    )

    // New mail is announced as soon as it's stored.
    assert.equal(
      (await req('address', { address: 'hello@example.com' })).status,
      200,
    )
    const env = {
      DB: db,
      MAIL: await mf.getR2Bucket('MAIL'),
      LIVE: await mf.getDurableObjectNamespace('LIVE'),
    } as unknown as Env
    const raw = [
      'From: Sender <sender@example.net>',
      'To: hello@example.com',
      'Subject: Hi',
      'Message-ID: <hi@example.net>',
      '',
      'Hello',
      '',
    ].join('\r\n')
    await receive(
      {
        to: 'hello@example.com',
        from: 'sender@example.net',
        rawSize: raw.length,
        raw: new Response(raw).body,
        setReject(reason: string) {
          throw new Error(reason)
        },
      } as unknown as ForwardableEmailMessage,
      env,
    )
    await hear(2)
    assert.deepEqual(
      heard.slice(1),
      [{ kind: 'mail' }],
      'the autosave was quiet, then the mail was heard',
    )

    // The edge answers keep-alive pings without waking the hub.
    const pong = new Promise<string>((done) =>
      ws.addEventListener(
        'message',
        (e) => e.data === 'pong' && done(String(e.data)),
      ),
    )
    ws.send('ping')
    assert.equal(await pong, 'pong')
    ws.close(1000)
  } finally {
    await mf.dispose()
  }
})
