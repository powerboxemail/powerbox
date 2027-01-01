import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import {
  CLOUD_RELEASES,
  mergeReleases,
  parseGithubReleases,
} from '../src/releases'

test('parseGithubReleases parses GitHub Release payloads and merges with curated Cloud entries', () => {
  const parsed = parseGithubReleases([
    {
      tag_name: 'v0.4.0',
      name: 'v0.4.0 — Remote MCP & Inbox Rules',
      published_at: '2027-01-05T12:00:00Z',
      html_url: 'https://github.com/powerboxemail/powerbox/releases/tag/v0.4.0',
      draft: false,
      body: [
        '## Highlights',
        'Faster triage and remote MCP with OAuth 2.1.',
        '- Built-in **inbox rules** for auto-archiving and labels',
        '- Remote `MCP` OAuth 2.1 + PKCE support',
      ].join('\n'),
    },
    {
      tag_name: 'v0.5.0-draft',
      name: 'Draft release',
      draft: true,
      body: 'Should be skipped',
    },
  ])

  assert.equal(parsed.length, 1)
  assert.equal(parsed[0].version, 'v0.4.0')
  assert.equal(parsed[0].edition, 'oss')
  assert.equal(parsed[0].category, 'mcp')
  assert.equal(parsed[0].title, 'Remote MCP & Inbox Rules')
  assert.deepEqual(parsed[0].highlights, [
    'Built-in inbox rules for auto-archiving and labels',
    'Remote MCP OAuth 2.1 + PKCE support',
  ])
  assert.equal(
    parsed[0].url,
    'https://github.com/powerboxemail/powerbox/releases/tag/v0.4.0',
  )

  const merged = mergeReleases(parsed, CLOUD_RELEASES)
  assert.equal(merged[0].version, 'v0.4.0')
  assert.ok(merged.some((r) => r.edition === 'cloud'))
})

test('changelog renders releases and filters by edition and category via createAgent', async (t) => {
  const { window } = new JSDOM('', {
    url: 'https://powerbox.example/changelog',
    pretendToBeVisual: true,
  })
  for (const name of [
    'window',
    'document',
    'location',
    'history',
    'getComputedStyle',
    'requestAnimationFrame',
    'cancelAnimationFrame',
    'Element',
    'Node',
    'ShadowRoot',
    'HTMLSlotElement',
    'HTMLElement',
    'HTMLInputElement',
    'HTMLFormElement',
    'HTMLButtonElement',
    'HTMLFieldSetElement',
    'HTMLTextAreaElement',
    'HTMLSelectElement',
    'FormData',
    'MutationObserver',
    'Event',
    'CustomEvent',
    'MouseEvent',
  ] as const) {
    Object.defineProperty(globalThis, name, {
      value: window[name],
      configurable: true,
    })
  }
  window.Element.prototype.getAnimations = () => []
  window.Element.prototype.checkVisibility = () => true
  window.Element.prototype.scrollIntoView = () => {}

  const { render, cleanup, waitFor } = await import('@testing-library/react')
  const { createAgent } = await import('@ui-sdk/react/agent')
  const { Changelog, RELEASES } = await import('../src/Changelog')
  const agent = createAgent()
  t.after(() => {
    cleanup()
    window.close()
  })

  render(<Changelog />)

  assert.equal(
    document.querySelectorAll('.release-card').length,
    RELEASES.length,
  )
  assert.ok(document.querySelector('.release-version')?.textContent)

  const entries = agent
    .snapshot()
    .filter(({ offPage, component }) => !offPage && component !== 'more')
  for (const entry of entries) assert.ok(entry.label, entry.component)
  const filter = entries.find(
    (entry) => entry.label === 'Filter changelog by category',
  )
  assert.ok(filter, 'changelog category filter is discoverable by label')

  const cloudCount = RELEASES.filter((r) => r.edition === 'cloud').length
  const cloudRes = await agent.act({
    steps: [{ ref: filter.ref, action: 'setValue', args: ['cloud'] }],
  })
  assert.ok(cloudRes.ok, cloudRes.error?.message)
  await waitFor(() =>
    assert.equal(document.querySelectorAll('.release-card').length, cloudCount),
  )

  const mcpCount = RELEASES.filter((r) => r.category === 'mcp').length
  const mcpRes = await agent.act({
    steps: [{ ref: filter.ref, action: 'setValue', args: ['mcp'] }],
  })
  assert.ok(mcpRes.ok, mcpRes.error?.message)
  await waitFor(() =>
    assert.equal(document.querySelectorAll('.release-card').length, mcpCount),
  )
})
