import assert from 'node:assert/strict'
import { test } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Tour, Phones, Everyday } from '../src/Tour'
import { Powerapps, apps } from '../src/Powerapps'
import { Faq, questions } from '../src/Faq'

const capture = (name: string) => '/' + name + '.png'

function headings(html: string, level: number) {
  return [...html.matchAll(new RegExp(`<h${level}\\b[^>]*>(.*?)</h${level}>`, 'g'))].map(
    (match) => match[1].replace(/<[^>]+>/g, '').replace(/&amp;/g, '&'),
  )
}

function page() {
  return [
    <Tour capture={capture} />,
    <Phones capture={capture} />,
    <Powerapps capture={capture} />,
    <Everyday capture={capture} />,
    <Faq />,
  ]
    .map((node) => renderToStaticMarkup(node))
    .join('')
}

test('the tour reads in order without interaction', () => {
  assert.deepEqual(headings(renderToStaticMarkup(<Tour capture={capture} />), 2), [
    'Every domain, one inbox',
    'Private by design',
    'No server to babysit',
    'Write the way you think.',
    'Connect a domain in minutes.',
  ])
  assert.deepEqual(headings(renderToStaticMarkup(<Phones capture={capture} />), 2), [
    'The whole inbox, in your pocket.',
  ])
})

test('the product screenshots are shown and each can be enlarged', () => {
  const html = page()
  for (const file of [
    'inbox-desktop',
    'compose-desktop',
    'domains-desktop',
    'settings-desktop',
    'inbox-mobile',
    'thread-mobile',
    'compose-mobile',
    'app-mobile',
  ]) {
    assert.ok(html.includes('src="/' + file + '.png"'), file)
  }
  const triggers = [...html.matchAll(/aria-label="Enlarge: ([^"]+)"/g)]
  assert.equal(triggers.length, 9)
  for (const [, label] of triggers) assert.ok(label.length > 20, label)
})

test('there is no eyebrow text above headings', () => {
  assert.doesNotMatch(page(), /eyebrow|badge/)
})

test('Powerapps shows every built-in app as a stamp, plus a blank one to build', () => {
  const html = renderToStaticMarkup(<Powerapps capture={capture} />)
  const stamps = headings(html, 3)
  assert.equal(apps.length, 8)
  for (const app of apps) assert.ok(stamps.includes(app.name), app.name)
  assert.ok(stamps.includes('Your idea here'))
})

test('Powerapps explains all four modes, starting on Dry run', () => {
  const html = renderToStaticMarkup(<Powerapps capture={capture} />)
  for (const mode of ['Off', 'Dry run', 'Draft', 'Autopilot']) {
    assert.match(html, new RegExp('class="mode-label">' + mode + '<'))
  }
  assert.match(html, /logs what it would have done/)
})

test('the FAQ renders every question', () => {
  const html = renderToStaticMarkup(<Faq />)
  for (const { q } of questions) assert.ok(html.includes(q), q)
})

test('index.html has an empty mount point for every pre-rendered island', async () => {
  const { readFile } = await import('node:fs/promises')
  const { islands } = await import('../src/islands')
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8')
  for (const [id] of islands(capture)) assert.ok(html.includes(`<div id="${id}"></div>`), id)
})

test('the page head carries the metadata search engines and link previews need', async () => {
  const { readFile } = await import('node:fs/promises')
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8')
  for (const tag of [
    '<title>',
    'name="description"',
    'rel="canonical"',
    'property="og:title"',
    'property="og:image" content="__SITE_URL__/og.jpg"',
    'name="twitter:card" content="summary_large_image"',
    '<link rel="stylesheet" href="/src/style.css"',
  ]) {
    assert.ok(html.includes(tag), tag)
  }
  assert.equal(html.match(/<h1\b/g)?.length, 1)
})

test('the FAQ structured data matches the questions on the page', async () => {
  const { faqStructuredData } = await import('../src/Faq')
  const data = faqStructuredData()
  assert.equal(data['@type'], 'FAQPage')
  assert.deepEqual(
    data.mainEntity.map((entry) => entry.name),
    questions.map(({ q }) => q),
  )
})
