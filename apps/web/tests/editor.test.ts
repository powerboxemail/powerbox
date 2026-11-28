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
