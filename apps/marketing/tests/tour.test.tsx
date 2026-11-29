import assert from 'node:assert/strict'
import { test } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Tour } from '../src/Tour'

test('all product views appear in reading order without interaction', () => {
  const html = renderToStaticMarkup(
    <Tour capture={(name) => '/' + name + '.png'} />,
  )
  assert.deepEqual(
    [...html.matchAll(/<h2\b[^>]*>(.*?)<\/h2>/g)].map((match) =>
      match[1].replace(/<[^>]+>/g, ''),
    ),
    [
      'Two addresses. One inbox.',
      'Your inbox, in your pocket.',
      'From a note to an agenda.',
      'Let an app follow up.',
      'Choose your colors.',
      'Bring your domains.',
    ],
  )
  for (const file of ['inbox-mobile', 'thread-mobile', 'compose-mobile']) {
    assert.ok(html.includes('src="/' + file + '.png"'))
  }
  assert.ok(html.includes('href="#mobile-demo"'))
  assert.doesNotMatch(html, /role="tab/)
})
