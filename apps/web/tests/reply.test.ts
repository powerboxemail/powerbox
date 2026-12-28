import { test } from 'node:test'
import { migrate } from './migrate'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { receive } from '../src/server/mail'
import { quoteDate } from '../src/server/drafts'
import { htmlToText } from '../src/server/html'

const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  ),
  (c) => c.charCodeAt(0),
)

test('quote dates read like Gmail, in the writer’s time zone', () => {
  const at = Date.UTC(2026, 10, 29, 14, 39)
  assert.equal(quoteDate(at, 'Asia/Dhaka'), 'Sun, Nov 29, 2026 at 8:39 PM')
  assert.equal(quoteDate(at), 'Sun, Nov 29, 2026 at 2:39 PM UTC')
  assert.equal(quoteDate(at, 'Not/AZone'), 'Sun, Nov 29, 2026 at 2:39 PM UTC')
})

test('the plain-text part marks quoted text with "> " per level', () => {
  const text = htmlToText(
    '<div>received!</div><div><br></div><div class="gmail_quote"><div class="gmail_attr">On Sun, Nov 29, 2026 at 8:39 PM, A &lt;a@x.com&gt; wrote:<br></div>' +
      '<blockquote class="gmail_quote"><div>ok go</div><div>second</div>' +
      '<blockquote><div>older</div></blockquote></blockquote></div>',
  )
  assert.equal(
    text,
    'received!\n\nOn Sun, Nov 29, 2026 at 8:39 PM, A <a@x.com> wrote:\n> ok go\n> second\n> > older',
  )
})

test('replies keep the original’s images in the quote; forwards carry every file', async () => {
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
      email: { send_email: [{ name: 'EMAIL' }] },
      bindings: {
        BETTER_AUTH_URL: origin,
        BETTER_AUTH_SECRET: crypto.randomUUID() + crypto.randomUUID(),
        OWNER_EMAIL: owner,
        SETUP_KEY: setup,
        MAIL_DOMAINS: 'example.com=local',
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
  type Draft = {
    id: string
    subject: string
    to: string
    html: string
    parent?: string
    forward?: string
    attachments: { id: string; name: string; type: string }[]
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

    // Like a phone's Gmail: a photo inline, plus a remote image whose
    // address has an escaped &, a PDF marked inline but not shown (Apple
    // Mail does this) and an ordinary attachment.
    const raw = [
      'From: Abu <abu@sender.example>',
      'To: me@example.com',
      'Subject: 112233',
      'Message-ID: <photo@sender.example>',
      'Date: Sun, 29 Nov 2026 14:39:00 +0000',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary=mixed',
      '',
      '--mixed',
      'Content-Type: multipart/related; boundary=rel',
      '',
      '--rel',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<div dir="auto">ok go<br><img src="cid:ii_photo" style="max-width:100%"><br>' +
        '<img src="https://images.example/pic.png?a=1&amp;b=2" width="120"><br>' +
        '<img src="https://track.example/open.gif" width="1" height="1"></div>',
      '--rel',
      'Content-Type: image/png; name="photo.png"',
      'Content-Disposition: inline; filename="photo.png"',
      'Content-ID: <ii_photo>',
      'Content-Transfer-Encoding: base64',
      '',
      btoa(String.fromCharCode(...PNG)),
      '--rel--',
      '--mixed',
      'Content-Type: application/pdf; name="report.pdf"',
      'Content-Disposition: inline; filename="report.pdf"',
      '',
      '%PDF-1.4 report',
      '--mixed',
      'Content-Type: text/plain; name="invoice.txt"',
      'Content-Disposition: attachment; filename="invoice.txt"',
      '',
      'invoice contents',
      '--mixed--',
      '',
    ].join('\r\n')
    await receive(
      {
        to: 'me@example.com',
        from: 'abu@sender.example',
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

    // Reply: the photo comes along as an inline upload, the remote image
    // through the proxy (with its real address), the tracker not at all,
    // and no other files.
    const reply = await json<Draft>('draft/new', {
      parent: message.id,
      mode: 'reply',
      timeZone: 'Asia/Dhaka',
    })
    assert.equal(reply.subject, 'Re: 112233')
    assert.equal(reply.to, 'abu@sender.example')
    assert.equal(reply.parent, message.id)
    assert.deepEqual(
      reply.attachments.map((a) => a.name),
      ['photo.png'],
    )
    const photo = reply.attachments[0]
    assert.ok(
      reply.html.includes(`src="/api/upload?id=${photo.id}"`),
      reply.html,
    )
    assert.match(
      reply.html,
      /^<div><br><\/div><div><br><\/div><div class="gmail_quote"><div class="gmail_attr">On [A-Z][a-z]{2}, [A-Z][a-z]{2} \d+, \d{4} at \d+:\d\d [AP]M, Abu &lt;abu@sender\.example&gt; wrote:<br><\/div><blockquote class="gmail_quote" style="[^"]+">/,
    )
    assert.ok(!reply.html.includes('UTC'), 'the date is in the writer’s zone')
    assert.ok(!reply.html.includes('track.example'))
    const proxied = reply.html
      .match(/src="(\/api\/image\?[^"]+)"/)![1]
      .replace(/&amp;/g, '&')
    assert.equal(
      new URLSearchParams(proxied.split('?')[1]).get('u'),
      'https://images.example/pic.png?a=1&b=2',
    )
    const shown = await req(`upload?id=${photo.id}`)
    assert.equal(shown.status, 200)
    assert.deepEqual(new Uint8Array(await shown.arrayBuffer()), PNG)

    // Forward: the photo inline, and both files, the inline-marked PDF too.
    // The answer is the draft as it's stored; a window may have picked its id.
    const { notice: _, ...stored } = await json<Draft & { notice?: string }>('draft?id=' + reply.id)
    assert.deepEqual(stored, reply)
    const chosen = crypto.randomUUID()
    const forward = await json<Draft>('draft/new', {
      id: chosen,
      parent: message.id,
      mode: 'forward',
      timeZone: 'Asia/Dhaka',
    })
    assert.equal(forward.id, chosen)
    assert.equal(forward.subject, 'Fwd: 112233')
    assert.equal(forward.forward, message.id)
    assert.deepEqual(forward.attachments.map((a) => a.name).sort(), [
      'invoice.txt',
      'photo.png',
      'report.pdf',
    ])
    const forwardedPhoto = forward.attachments.find(
      (a) => a.name === 'photo.png',
    )!
    assert.ok(
      forward.html.includes(`src="/api/upload?id=${forwardedPhoto.id}"`),
    )
    assert.match(
      forward.html,
      /<div class="gmail_quote"><div class="gmail_attr">---------- Forwarded message ---------<br>From: Abu &lt;abu@sender\.example&gt;<br>Date: [^<]+ at [^<]+<br>Subject: 112233<br>To: me@example\.com<br><\/div>/,
    )
    assert.ok(forward.html.includes('/api/image?'))

    // Sending the reply: the photo goes as an inline (cid) attachment, the
    // remote image with its original address, and the text part quotes.
    const sent = await req('send', { id: reply.id })
    assert.equal(sent.status, 200, await sent.clone().text())
    const mail = await mf.getR2Bucket('MAIL')
    const copy = (await (await mail.get(`sent/${reply.id}.json`))!.json()) as {
      html: string
      text: string
      attachments: { name: string; contentId?: string; inline?: boolean }[]
    }
    assert.ok(copy.html.includes(`src="cid:${photo.id}@powerbox"`), copy.html)
    assert.ok(
      copy.html.includes('src="https://images.example/pic.png?a=1&amp;b=2"'),
      copy.html,
    )
    assert.ok(!copy.html.includes('/api/'), copy.html)
    assert.ok(copy.html.includes('class="gmail_quote"'))
    assert.deepEqual(
      copy.attachments.map((a) => [a.name, !!a.inline]),
      [['photo.png', true]],
    )
    assert.match(copy.text, /wrote:\n> ok go/)
  } finally {
    await mf.dispose()
  }
})
