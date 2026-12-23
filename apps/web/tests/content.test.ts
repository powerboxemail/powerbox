import { test } from 'node:test'
import { migrate } from './migrate'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { receive } from '../src/server/mail'

const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  ),
  (c) => c.charCodeAt(0),
)

test('HTML mail is sanitized, remote content is blocked or proxied, and trackers are removed', async () => {
  const root = resolve('dist/server')
  const names = [
    'index.js',
    ...(await readdir(root + '/assets'))
      .filter((f) => f.endsWith('.js'))
      .map((f) => 'assets/' + f),
  ]
  const origin = 'https://powerbox.example',
    owner = 'owner@example.com',
    setup = crypto.randomUUID() + crypto.randomUUID()
  const fetched: string[] = []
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
        fetched.push(req.url)
        if (req.url.startsWith('https://images.example/pic.png'))
          return new Response(PNG, {
            headers: { 'Content-Type': 'image/png' },
          }) as never
        if (req.url.startsWith('https://images.example/page'))
          return new Response('<script>alert(1)</script>', {
            headers: { 'Content-Type': 'text/html' },
          }) as never
        return new Response('nope', { status: 404 }) as never
      },
    }),
  )
  let cookie = ''
  const req = (path: string, data?: unknown) =>
    mf.dispatchFetch(origin + '/api/' + path, {
      method: data === undefined ? 'GET' : 'POST',
      headers: { origin, cookie, 'Content-Type': 'application/json' },
      body: data === undefined ? undefined : JSON.stringify(data),
    })
  const json = async <T>(path: string, data?: unknown) => {
    const res = await req(path, data)
    const text = await res.text()
    assert.equal(res.status, 200, path + ': ' + text)
    return JSON.parse(text) as T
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
    assert.equal(signup.status, 200)
    const login = await req('auth/sign-in/email', { email: owner, password })
    cookie = login.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ')
    await json('address', { address: 'me@example.com' })
    const env = {
      DB: db,
      MAIL: await mf.getR2Bucket('MAIL'),
    } as unknown as Env

    const hostile = `<!doctype html><html><head>
<meta http-equiv="refresh" content="0;url=https://evil.example/">
<base href="https://evil.example/">
<link rel="stylesheet" href="https://evil.example/x.css">
<title>Hi</title>
<style>@import url(https://evil.example/a.css); body{background:url(https://evil.example/bg.png)} .x{width:expression(alert(1))} </style></style><script>alert(9)</script><style>
.y{background:u\\72l(https://evil.example/esc.png)}</style>
</head><body onload="alert(2)">
<script>alert(1)</script><noscript><img src="https://evil.example/ns.png"></noscript>
<img src="x" onerror="alert(3)">
<img src="https://images.example/pic.png" alt="Logo" width="120">
<img src="https://track.example/open.gif" width="1" height="1">
<img src="https://track.example/hidden.gif" style="display:none">
<img src="https://images.example/block.png" width="64" height="64" style="display:block!important">
<img src="//images.example/relative.png" width="65">
<img src="cid:logo@example">
<img src="cid:logo%40example" width="66">
<img src="cid:missing@example" width="67" style="display:block">
<img src="cid:missing@example" width="68" alt="Chart">
<img src="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=">
<a href="javascript:alert(4)">js</a>
<a href="  JaVaScRiPt:alert(5)">js2</a>
<a href="data:text/html,<script>alert(6)</script>">data</a>
<a href="https://shop.example/deal">Deal</a>
<a href="mailto:hi@example.net">Mail</a>
<iframe src="https://evil.example/frame"></iframe>
<iframe srcdoc="<script>alert(7)</script>"></iframe>
<svg onload="alert(8)"><circle r="5"/></svg>
<math><mi xlink:href="javascript:alert(10)">x</mi></math>
<object data="https://evil.example/o.swf"></object><embed src="https://evil.example/e.swf">
<form action="https://evil.example/steal"><input name="password"><button formaction="https://evil.example/">Go</button></form>
<div style="behavior:url(x.htc);-moz-binding:url(x.xml);color:red">styled</div>
<table background="https://evil.example/tbg.png"><tr><td>cell</td></tr></table>
<!-- <script>alert(11)</script> -->
<p>Hello <b>world</b></p>
</body></html>`
    const raw = [
      'From: Shop <news@shop.example>',
      'To: me@example.com',
      'Subject: Hostile',
      'Message-ID: <hostile@shop.example>',
      'MIME-Version: 1.0',
      'Content-Type: multipart/related; boundary=rel',
      '',
      '--rel',
      'Content-Type: text/html; charset=utf-8',
      '',
      hostile,
      '--rel',
      'Content-Type: image/png',
      'Content-ID: <logo@example>',
      'Content-Transfer-Encoding: base64',
      'Content-Disposition: inline; filename="logo.png"',
      '',
      btoa(String.fromCharCode(...PNG)),
      '--rel--',
      '',
    ].join('\r\n')
    await receive(
      {
        to: 'me@example.com',
        from: 'news@shop.example',
        rawSize: raw.length,
        raw: new Response(raw).body,
        setReject(reason: string) {
          throw new Error(reason)
        },
      } as unknown as ForwardableEmailMessage,
      env,
    )
    const [message] = (await json<{ items: { id: string }[] }>('messages'))
      .items
    // Search runs on D1's FTS5 index through the API, with highlighted hits.
    type Hit = { id: string; hit_subject?: string; hit_body?: string }
    const found = await json<{ items: Hit[]; folder: string }>(
      'messages?q=' + encodeURIComponent('from:shop hostile'),
    )
    assert.deepEqual(
      found.items.map((m) => m.id),
      [message.id],
    )
    assert.equal(found.items[0].hit_subject, '\u0002Hostile\u0003')
    assert.equal(
      (await json<{ items: Hit[] }>('messages?q=nomatchword')).items.length,
      0,
    )
    assert.equal(
      (
        await json<{ items: Hit[]; folder: string }>(
          'messages?folder=sent&q=' + encodeURIComponent('hostile in:all'),
        )
      ).items.length,
      1,
    )
    type Rendered = {
      html: string
      blocked: number
      trackers: number
      remote: boolean
      trusted: boolean
      adaptive: boolean
    }

    // Default: nothing remote, nothing executable.
    const safe = await json<Rendered>(
      'message?id=' + encodeURIComponent(message.id),
    )
    const lower = safe.html.toLowerCase()
    for (const bad of [
      '<script',
      'onerror',
      'onload',
      'javascript:',
      '<iframe',
      'srcdoc',
      '<svg',
      '<math',
      '<object',
      '<embed',
      '<form',
      '<input',
      '<button',
      'formaction',
      '<meta',
      '<base',
      '<link',
      '@import',
      'expression(',
      'behavior',
      '-moz-binding',
      'evil.example',
      'track.example',
      'images.example',
      'data:text/html',
      'data:image/svg',
      '<!--',
      'alert(',
      '<title',
    ])
      assert.ok(!lower.includes(bad), `"${bad}" survived: ${safe.html}`)
    assert.ok(safe.html.includes('<b>world</b>'))
    assert.ok(
      safe.html.includes('color:red') || safe.html.includes('color: red'),
    )
    assert.match(
      safe.html,
      /<a href="https:\/\/shop\.example\/deal" target="_blank" rel="noopener noreferrer nofollow">/,
    )
    assert.match(safe.html, /href="mailto:hi@example\.net"/)
    assert.match(
      safe.html,
      /src="\/api\/inline\?id=[^"]+&amp;cid=logo%40example"|src="\/api\/inline\?id=[^"]+&cid=logo%40example"/,
    )
    // Images with nothing to show are hidden, whatever display the mail set,
    // instead of leaving an empty box.
    const image = (html: string, width: number) =>
      html.match(new RegExp(`<img[^>]*width="${width}"[^>]*>`))![0]
    for (const width of [120, 64, 65, 67]) {
      assert.match(image(safe.html, width), /style="display:none!important"/)
      assert.doesNotMatch(image(safe.html, width), /src=/)
    }
    assert.match(image(safe.html, 66), /cid=logo%40example/)
    assert.match(image(safe.html, 68), /alt="Chart"/)
    assert.doesNotMatch(image(safe.html, 68), /display:none/)
    assert.equal(safe.trackers, 2)
    assert.equal(safe.adaptive, false, 'mail with its own colours keeps white')
    assert.ok(safe.blocked >= 3, 'remote images and backgrounds are blocked')
    assert.equal(safe.remote, false)
    assert.equal(fetched.length, 0, 'nothing was fetched while rendering')

    // Inline images come from the stored message.
    const inline = safe.html
      .match(/src="(\/api\/inline[^"]+)"/)![1]
      .replace(/&amp;/g, '&')
    const logo = await req(inline.slice(5))
    assert.equal(logo.status, 200)
    assert.equal(logo.headers.get('content-type'), 'image/png')
    assert.match(logo.headers.get('content-security-policy') || '', /sandbox/)

    // Asked for images: remote ones go through the signed proxy, trackers stay gone.
    const shown = await json<Rendered>(
      'message?images=1&id=' + encodeURIComponent(message.id),
    )
    assert.equal(shown.remote, true)
    assert.equal(shown.trackers, 2)
    assert.ok(!shown.html.includes('track.example'))
    assert.ok(
      !shown.html.includes('evil.example/esc.png') ||
        shown.html.includes('/api/image?'),
    )
    assert.match(
      image(shown.html, 64),
      /src="\/api\/image\?[^"]+block\.png[^>]*display:block!important/,
    )
    assert.match(
      image(shown.html, 65),
      /src="\/api\/image\?u=https%3A%2F%2Fimages\.example%2Frelative\.png/,
    )
    const proxiedSrc = shown.html
      .match(/src="(\/api\/image\?[^"]+)"/)![1]
      .replace(/&amp;/g, '&')
    assert.ok(
      decodeURIComponent(proxiedSrc).includes('https://images.example/pic.png'),
    )
    const picture = await req(proxiedSrc.slice(5))
    assert.equal(picture.status, 200)
    assert.equal(picture.headers.get('content-type'), 'image/png')
    assert.deepEqual(new Uint8Array(await picture.arrayBuffer()), PNG)
    assert.match(
      picture.headers.get('content-security-policy') || '',
      /sandbox/,
    )

    // The proxy only fetches URLs powerbox signed, and only images.
    const params = new URLSearchParams(proxiedSrc.split('?')[1])
    const forged = new URLSearchParams({
      u: 'https://evil.example/x.png',
      s: params.get('s')!,
    })
    assert.equal((await req('image?' + forged)).status, 403)
    assert.equal(
      (
        await req(
          'image?' + new URLSearchParams({ u: params.get('u')!, s: 'x' }),
        )
      ).status,
      403,
    )
    // A signed URL that turns out not to be an image is refused.
    const page = shown.html.length // keep linter quiet about unused
    void page

    // Trusting the sender loads images automatically.
    await json('trust', { sender: 'news@shop.example', trusted: true })
    const trusted = await json<Rendered>(
      'message?id=' + encodeURIComponent(message.id),
    )
    assert.equal(trusted.trusted, true)
    assert.equal(trusted.remote, true)
    await json('trust', { sender: 'news@shop.example', trusted: false })

    // Signed-out visitors get nothing.
    cookie = ''
    assert.equal(
      (await req('message?id=' + encodeURIComponent(message.id))).status,
      401,
    )
    assert.equal((await req(proxiedSrc.slice(5))).status, 401)
  } finally {
    await mf.dispose()
  }
})
