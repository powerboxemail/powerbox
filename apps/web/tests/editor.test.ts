import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'

test('the editor cleans pasted and loaded HTML before it reaches the page', async () => {
  const { window } = new JSDOM('<!doctype html><body></body>')
  for (const name of ['DOMParser', 'Node'] as const)
    Object.defineProperty(globalThis, name, {
      value: window[name],
      configurable: true,
    })
  const { cleanHtml } = await import('../src/ui/editor')
  const hostile = `
    <p onclick="alert(1)" class="MsoNormal" style="color:red;mso-line-height:12pt;position:fixed;background:url(https://evil.example/x)">Hi <b>there</b></p>
    <img src="x" onerror="alert(2)"><img src="https://ok.example/a.png" onload="alert(3)">
    <img src="http://insecure.example/a.png">
    <script>alert(4)</script><style>body{display:none}</style>
    <a href="javascript:alert(5)">bad</a><a href="https://ok.example">good</a>
    <iframe src="https://evil.example"></iframe><svg onload="alert(6)"></svg>
    <o:p>office</o:p><!-- comment --><form><input value="x"></form>
    <div data-signature="">sig</div>`
  const pasted = cleanHtml(hostile, true)
  for (const bad of [
    'onclick',
    'onerror',
    'onload',
    '<script',
    '<style',
    'javascript:',
    '<iframe',
    '<svg',
    '<o:p',
    '<!--',
    '<form',
    '<input',
    'class=',
    'mso-',
    'position',
    'evil.example',
    'insecure.example',
    'data-signature',
  ])
    assert.ok(!pasted.includes(bad), `"${bad}" survived paste: ${pasted}`)
  assert.match(pasted, /style="color: ?red;?"/)
  assert.match(pasted, /<b>there<\/b>/)
  assert.match(
    pasted,
    /href="https:\/\/ok\.example" target="_blank" rel="noopener noreferrer"/,
  )
  assert.match(pasted, /src="https:\/\/ok\.example\/a\.png"/)

  const loaded = cleanHtml(hostile, false)
  for (const bad of [
    'onclick',
    'onerror',
    'onload',
    '<script',
    'javascript:',
    '<iframe',
    '<svg',
    'url(',
  ])
    assert.ok(!loaded.includes(bad), `"${bad}" survived load: ${loaded}`)
  assert.match(loaded, /data-signature=""/)
  assert.match(
    cleanHtml(
      '<img src="/api/upload?id=0b5c6f2e-1f43-4a77-9c1d-9e2b2c0f6a11">',
      true,
    ),
    /\/api\/upload\?id=/,
  )
})

test('pasting drops page colours and Google Docs wrappers, keeps real formatting', async () => {
  const { window } = new JSDOM('<!doctype html><body></body>')
  for (const name of ['DOMParser', 'Node'] as const)
    Object.defineProperty(globalThis, name, {
      value: window[name],
      configurable: true,
    })
  const { cleanHtml } = await import('../src/ui/editor')
  // Light grey text on a dark background, as copied from a dark page.
  const dark = cleanHtml(
    '<span style="color:rgb(232,234,237);background-color:#202124">Hi</span> <span style="color:#000">black</span> <span style="background-color:rgba(0,0,0,0)">clear</span>',
    true,
  )
  assert.ok(!/color/.test(dark), `page colours survived: ${dark}`)
  // Chosen colours and highlights stay.
  const chosen = cleanHtml(
    '<span style="color:#c5221f">red</span><span style="background-color:#fff3a3">marked</span>',
    true,
  )
  assert.match(chosen, /color: ?rgb\(197, 34, 31\)/)
  assert.match(chosen, /background-color: ?rgb\(255, 243, 163\)/)
  // Google Docs wraps a whole copy in a bold tag that isn't bold.
  const docs = cleanHtml(
    '<b style="font-weight:normal" id="docs-internal-guid-1"><span>plain</span> <b>bold</b></b>',
    true,
  )
  assert.ok(!docs.startsWith('<b'), `Docs wrapper survived: ${docs}`)
  assert.match(docs, /<b>bold<\/b>/)
  // Loading a saved draft keeps its colours as they are.
  assert.match(
    cleanHtml('<span style="color:#000">kept</span>', false),
    /color/,
  )
})

test('link addresses are normalized and unsafe ones refused', async () => {
  const { normalizeUrl } = await import('../src/ui/editor')
  assert.equal(normalizeUrl('example.com'), 'https://example.com')
  assert.equal(
    normalizeUrl(' example.com/menu?x=1 '),
    'https://example.com/menu?x=1',
  )
  assert.equal(normalizeUrl('http://example.com'), 'http://example.com')
  assert.equal(normalizeUrl('maya@example.net'), 'mailto:maya@example.net')
  assert.equal(
    normalizeUrl('mailto:maya@example.net'),
    'mailto:maya@example.net',
  )
  assert.equal(normalizeUrl('tel:+15551234'), 'tel:+15551234')
  for (const bad of [
    '',
    'not a url',
    'javascript:alert(1)',
    'data:text/html,hi',
    'vbscript:x',
    'intranet',
  ])
    assert.equal(normalizeUrl(bad), null, `accepted ${bad}`)
})

test('reply quotes keep the markup mail apps fold and their proxied images', async () => {
  const { window } = new JSDOM('<!doctype html><body></body>')
  for (const name of ['DOMParser', 'Node'] as const)
    Object.defineProperty(globalThis, name, {
      value: window[name],
      configurable: true,
    })
  const { cleanHtml } = await import('../src/ui/editor')
  const quote =
    '<div class="gmail_quote"><div class="gmail_attr">On Sun wrote:<br></div>' +
    '<blockquote class="gmail_quote" style="margin:0 0 0 .8ex"><p class="MsoNormal x">hi</p>' +
    '<img src="/api/image?u=https%3A%2F%2Fimages.example%2Fa.png%3Fa%3D1%26b%3D2&amp;s=abc_-1">' +
    '<img src="/api/image?u=x&amp;s=abc&amp;evil=1"></blockquote></div>'
  const loaded = new window.DOMParser().parseFromString(
    cleanHtml(quote, false),
    'text/html',
  ).body
  assert.equal(loaded.querySelectorAll('.gmail_quote').length, 2)
  assert.equal(loaded.querySelectorAll('.gmail_attr').length, 1)
  assert.equal(loaded.querySelector('p')!.getAttribute('class'), null)
  const images = loaded.querySelectorAll('img')
  assert.equal(images.length, 1, 'only well-formed proxy addresses stay')
  assert.match(images[0].getAttribute('src')!, /^\/api\/image\?u=https%3A/)
  // Pasted content never brings classes along.
  assert.ok(!cleanHtml(quote, true).includes('class='))
})

test('tools that don’t fit one row move to More, the rarest first', async () => {
  const { shedTools } = await import('../src/ui/editor')
  assert.deepEqual([...shedTools(1000)], [])
  assert.deepEqual(
    [...shedTools(558)],
    ['align', 'strike', 'table', 'highlight', 'history'],
  )
  assert.ok(shedTools(300).has('lists'))
})
