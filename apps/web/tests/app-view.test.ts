import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { ingest } from '../src/server/mail'
import { homeCards, panelCards, runCommand, runJob, widgetCards } from '../src/server/apps/dispatch'
import { messagesIn } from '../src/server/apps/view'
import { searchMessages } from '../src/server/search'
import { createPb, html } from '@powerbox/powerapps/runtime'
import { amountOf } from '@powerbox/powerapps/apps/deals'
import { calm, week } from '@powerbox/powerapps/apps/mail-rhythm'
import { call, rawMail, seedMailbox, setup } from './apps-harness'

type H = ReturnType<typeof setup>
const install = (h: H, template: string, settings = {}) => call(h.rt, 'app/install', { template, granted: ['storage'], settings, mode: 'autopilot' })
const deliver = async (h: H, options: Parameters<typeof rawMail>[0], at = Date.now() - 60_000) => {
  await ingest(h.env, { from: options.from ?? 'hanna@lindmail.example', to: 'hello@example.com', raw: rawMail({ from: 'hanna@lindmail.example', fromName: 'Hanna Lind', ...options }), createdAt: at }, 'home', h.rt)
  while (h.jobs.length) await runJob(h.rt, h.jobs.shift()!)
  const [m] = await h.db.all<{ id: string; thread_id: string }>('SELECT id,thread_id FROM messages ORDER BY rowid DESC LIMIT 1')
  return m
}

/** The real cleaner, in workerd: Node has no HTMLRewriter. */
async function cleaner() {
  const load = async (path: string) => stripTypeScriptTypes(await readFile(new URL('../src/server/' + path, import.meta.url), 'utf8'))
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modulesRoot: '/',
      compatibilityDate: '2026-11-27',
      modules: [
        { type: 'ESModule', path: '/main.js', contents: "import { viewHtml } from './view.js'\nexport default { async fetch(r) { return new Response(await viewHtml(await r.text())) } }" },
        { type: 'ESModule', path: '/view.js', contents: (await load('apps/view.ts')).replace("'../html'", "'./html.js'") },
        { type: 'ESModule', path: '/html.js', contents: await load('html.ts') },
      ],
    }),
  )
  return { clean: async (body: string) => (await mf.dispatchFetch('http://x/', { method: 'POST', body })).text(), stop: () => mf.dispose() }
}

test('what an app draws loses everything that runs, loads or leads out', async () => {
  const { clean, stop } = await cleaner()
  try {
    const out = await clean(`<!doctype html><html><head><meta http-equiv="refresh" content="0;url=https://evil.example/"><base href="https://evil.example/">
<link rel="dns-prefetch" href="//evil.example"><style>@import "https://evil.example/a.css"; .a{color:red;background:url(https://evil.example/b.png)} .b>i{color:var(--accent)}</style></head>
<body onload="x()"><script>x()</script><p onclick="x()">Hi</p>
<a href="https://evil.example/?q=secret">out</a><a href="javascript:x()">js</a>
<img src="https://evil.example/p.png"><img src="/api/mail"><img src="data:image/svg+xml;base64,PHN2Zz4="><img src="data:image/png;base64,iVBORw0KGgo=" alt="ok">
<iframe src="/"></iframe><object data="x"></object><video src="https://evil.example/v"></video>
<form action="https://evil.example/" name="body" method="post"><input name="q"><input type="password" name="pw"><input type="file"><input type="hidden" value="1"><button type="submit" formaction="https://evil.example/">Go</button></form>
<svg viewBox="0 0 10 10" onload="x()"><style>*{}</style><use href="https://evil.example/s.svg#a"/><image href="https://evil.example/i.png"/><foreignObject><p>no</p></foreignObject>
<animate attributeName="x"/><rect width="5" fill="url(https://evil.example/f.svg#a)"/><circle r="4" fill="url(#g)"><title>Four</title></circle></svg>
<div style="background:u\\72l(https://evil.example/c.png);color:blue">styled</div><!-- note --></body></html>`)
    assert.doesNotMatch(out, /evil\.example|script|onload|onclick|href|action|iframe|object|video|<use|<image|foreign|animate|password|"file"|hidden|submit|<!--|\/api\/mail|svg\+xml/i)
    for (const kept of ['.b>i{color:var(--accent)}', '<img src="data:image/png;base64,iVBORw0KGgo=" alt="ok">', 'fill="url(#g)"', '<title>Four</title>', 'color:blue', '<p>Hi</p>']) assert.ok(out.includes(kept), kept + ' in ' + out)
    assert.match(out, /<input name="q"[^>]*autocomplete="off"/)
    assert.doesNotMatch(out, /name="body"/, 'only fields have names')

    assert.equal(
      await clean(`<div data-command="open" data-args="{&quot;id&quot;:1}" data-confirm="Sure?">x</div><a data-message="m1">y</a><button data-command="go">z</button>`),
      `<div data-command="open" data-args="{&quot;id&quot;:1}" data-confirm="Sure?" tabindex="0" role="button">x</div><a data-message="m1" tabindex="0" role="link">y</a><button data-command="go" type="button">z</button>`,
      'whatever works like a button can be reached with the keyboard',
    )
    // A command on a form would run wherever the form is clicked, and not from its button.
    assert.equal(
      await clean(`<form data-command="add" data-args="{&quot;d&quot;:1}"><input name="t"><button>Add</button><button data-command="x">X</button></form><button>Plain</button>`),
      `<form><input name="t" type="text" autocomplete="off"><button type="button" data-command="add" data-args="{&quot;d&quot;:1}">Add</button><button data-command="x" type="button">X</button></form><button type="button">Plain</button>`,
    )
    assert.match(await clean(`<form data-command="add"><input name="t"></form><p>After</p>`), /<button type="button" class="sr-only" data-command="add">Save<\/button><\/form><p>After/, 'Enter works without a button too')
  } finally {
    await stop()
  }
})

test('pb.html escapes what is put in, and joins what it made', () => {
  const name = `<img src=x onerror="a()"> & 'co'`
  assert.equal(html`<b title="${name}">${name}</b>`.html, '<b title="&lt;img src=x onerror=&quot;a()&quot;&gt; &amp; &#39;co&#39;">&lt;img src=x onerror=&quot;a()&quot;&gt; &amp; &#39;co&#39;</b>')
  assert.equal(html`<ul>${[1, 2].map((n) => html`<li>${n}</li>`)}</ul>${false}${null}${undefined}${0}`.html, '<ul><li>1</li><li>2</li></ul>0')
  assert.equal(html`<i data-args="${{ id: 'a"b' }}"></i>`.html, '<i data-args="{&quot;id&quot;:&quot;a\\&quot;b&quot;}"></i>')
  assert.equal(html`${{ html: '<script>' }}`.html, '{&quot;html&quot;:&quot;&lt;script&gt;&quot;}', 'only what it made itself goes in as it is')
  const cups = [html`<i>1</i>`, html`<i>2</i>`]
  assert.equal(html`<p>${html(cups)}</p>`.html, '<p><i>1</i><i>2</i></p>', 'called as a function, it joins a list')
  assert.equal(html`<ul>${cups.map((c) => html`<li>${c}</li>`).join('\n')}</ul>`.html, '<ul><li><i>1</i></li>\n<li><i>2</i></li></ul>', 'pieces can be joined by hand')
  assert.equal(html`${`<b>${html`<i>x</i>`}</b>`}`.html, '&lt;b&gt;<i>x</i>&lt;/b&gt;', 'what isn’t made with it is still text')
  assert.equal(html`${'[pb.html 0:0]'}`.html, '[pb.html 0:0]', 'and text can’t pass for a piece')
  assert.deepEqual(structuredClone({ ...html`<i>1</i>` }), { html: '<i>1</i>' })
  assert.equal(html(['<b>', name] as never).html.includes('<'), false, 'and still escapes text')
  assert.equal(typeof createPb({} as never, { type: 'home', app: { settings: {} }, now: 0, timezone: 'UTC' } as never, []).html, 'function')
  assert.deepEqual(messagesIn('<a data-message="a&amp;b">x</a><i data-message="c"></i>'), ['a&b', 'c'])
})

test('Deals: a message goes on the board, moves along it, goes quiet, and is won', async () => {
  const h = setup()
  try {
    await seedMailbox(h.db)
    await install(h, 'deals', { stages: ['New', 'Quote sent'], quiet: 5, currency: 'DKK' })
    const m = await deliver(h, { subject: 'Re: 500 <posters>', messageId: '<first@lindmail.example>' }, Date.now() - 6 * 86_400_000)
    const chips = async () => (await searchMessages(h.db, { query: '', folder: 'inbox', page: 0, scope: '' })).items.map((c) => c.chips.map((x) => x.text))
    const badge = async () => (await h.db.all<{ badge: number }>("SELECT badge FROM apps WHERE id='deals'"))[0].badge
    assert.deepEqual(await panelCards(h.rt, m.id), [], 'nothing beside a message that isn’t a deal')
    assert.equal((await runCommand(h.rt, 'deals', 'track', m.id)).cards[0].title, 'Added to your deals')
    assert.match((await runCommand(h.rt, 'deals', 'track', m.id)).cards[0].title, /already/)
    assert.deepEqual(await chips(), [['New']])
    assert.equal(await badge(), 1, 'nobody wrote for six days')

    const [row] = await h.db.all<{ key: string }>("SELECT key FROM app_storage WHERE app_id='deals' AND key LIKE 'd:%'")
    const id = row.key.slice(2)
    await runCommand(h.rt, 'deals', 'edit', null, { id, amount: 1200 })
    await runCommand(h.rt, 'deals', 'move', null, { id, stage: 'Quote sent' })
    await runCommand(h.rt, 'deals', 'move', null, { id, stage: 'Nowhere' })
    assert.deepEqual(await chips(), [['Quote sent']])
    const home = await homeCards(h.rt, 'deals')
    const board = home.cards[0].view!.html
    assert.match(board, /500 &lt;posters&gt;/, 'a subject is text, whatever is in it')
    assert.match(board, /1,200 DKK/)
    assert.match(board, /Quiet since <time>\d{4}-\d\d-\d\d<\/time>/)
    assert.equal(home.links[m.id].threadId, m.thread_id, 'the board links to the message')
    assert.equal((await panelCards(h.rt, m.id))[0].cards[0].title, 'Quote sent, 1,200 DKK')
    assert.match((await widgetCards(h.rt, 'deals', 'pipeline')).cards[0].view!.html, /1,200 DKK · 1 deal/)
    assert.equal((await widgetCards(h.rt, 'deals', 'quiet')).cards[0].list!.items.length, 1)

    // A reply in the conversation wakes it up.
    const reply = await deliver(h, { subject: 'Re: 500 posters', headers: { 'In-Reply-To': '<first@lindmail.example>', References: '<first@lindmail.example>' } })
    assert.equal(reply.thread_id, m.thread_id)
    assert.equal(await badge(), 0)

    await runCommand(h.rt, 'deals', 'move', null, { id, stage: 'Won' })
    assert.ok((await chips()).flat().includes('Won'))
    assert.equal(await badge(), 0)
    assert.equal((await homeCards(h.rt, 'deals')).cards[0].stats![1].value, '1,200 DKK')
    await runCommand(h.rt, 'deals', 'move', null, { id, stage: 'Lost' })
    assert.equal((await homeCards(h.rt, 'deals')).cards[1].list!.items.length, 1)
    await runCommand(h.rt, 'deals', 'remove', null, { id })
    assert.equal((await h.db.all("SELECT 1 FROM app_storage WHERE app_id='deals'")).length, 0, 'leaves nothing behind')
    assert.deepEqual((await chips()).flat(), [])

    await runCommand(h.rt, 'deals', 'add', null, { title: '  Window sign ', who: 'Lea', amount: '' })
    assert.match((await homeCards(h.rt, 'deals')).cards[0].view!.html, /Window sign/)
    assert.deepEqual([amountOf(''), amountOf('12.345'), amountOf(-1), amountOf('x'), amountOf(0)], [null, 12.35, null, null, 0])
  } finally {
    h.file.close()
  }
})

test('Mail Rhythm counts each message once, in the owner’s own hours', async () => {
  const h = setup()
  try {
    await seedMailbox(h.db)
    await install(h, 'mail-rhythm')
    assert.match((await homeCards(h.rt, 'mail-rhythm')).cards[0].body!, /Nothing to show yet/)
    await deliver(h, { subject: 'One' })
    await deliver(h, { subject: 'Two' })
    await deliver(h, { subject: 'Long ago' }, Date.now() - 40 * 86_400_000)
    const { cards } = await homeCards(h.rt, 'mail-rhythm')
    assert.equal(cards[0].stats![0].hint, '2 messages in 1 day')
    assert.equal((cards[0].view!.html.match(/<td /g) ?? []).length, 168)
    assert.equal(((await widgetCards(h.rt, 'mail-rhythm', 'week')).cards[0].view!.html.match(/<td /g) ?? []).length, 56)

    const counts = week([{ key: 'm:2026-12-21:0:9:a' }, { key: 'm:2026-12-21:0:9:b' }, { key: 'm:2026-12-27:6:23:c' }, { key: 'm:bad' }])
    assert.deepEqual([counts[0][9], counts[6][23], counts.flat().reduce((a, b) => a + b)], [2, 1, 3])
    assert.deepEqual(calm(counts, 9, 17), { day: 0, hour: 10, n: 0 })
    assert.equal(calm(counts, 9, 10), null)
  } finally {
    h.file.close()
  }
})
