import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { islands } from '../src/islands'
import { WaitlistForm } from '../src/Waitlist'

const page = () => readFile(new URL('../index.html', import.meta.url), 'utf8')

test('index.html has an empty mount point for every pre-rendered island', async () => {
  const html = await page()
  for (const [id] of islands())
    assert.ok(html.includes(`<div id="${id}"></div>`), id)
})

test('the page head carries the metadata search engines and link previews need', async () => {
  const html = await page()
  for (const tag of [
    '<title>',
    'name="description"',
    'rel="canonical"',
    'property="og:title"',
    'property="og:image" content="__SITE_URL__/og.jpg"',
    'name="twitter:card" content="summary_large_image"',
    '<link rel="stylesheet" href="/src/waitlist.css"',
  ]) {
    assert.ok(html.includes(tag), tag)
  }
  assert.equal(html.match(/<h1\b/g)?.length, 1)
})

test('the waitlist form posts an email address without JavaScript too', () => {
  const html = renderToStaticMarkup(<WaitlistForm />)
  assert.match(html, /<form[^>]*action="\/api\/waitlist"[^>]*method="post"/)
  const input = html.match(/<input[^>]*>/)?.[0] ?? ''
  for (const attr of ['name="email"', 'type="email"', 'required'])
    assert.ok(input.includes(attr), attr)
  assert.match(html, /aria-label="Email address"/)
  assert.match(html, /type="submit"/)
})
