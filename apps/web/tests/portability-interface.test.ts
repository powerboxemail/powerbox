import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { createElement as h } from 'react'
import { renderToString } from 'react-dom/server'
import { MailPortability } from '../src/ui/portability'
import type { Session } from '../src/model'

const session = (admin: boolean): Session => ({
  email: admin ? 'owner@example.com' : 'member@example.com',
  admin,
  send: true,
  addresses: ['me@example.com'],
  identities: [
    { address: 'me@example.com', display_name: null, source: 'manual', active: 1 },
  ],
  domains: [
    {
      name: 'example.com',
      zone: 'example.com',
      apex: true,
      simulated: true,
      catchAll: false,
      checkedAt: 1,
      account: 'home',
      receiving: 'ready',
      sending: 'ready',
      security: 'ready',
    },
  ],
  accounts: [],
  cloudflare: false,
  mainAccount: true,
  apps: false,
})

test('MailPortability offers .mbox download to everyone and .mbox/.eml import to admins only', () => {
  const adminDoc = new JSDOM(
    renderToString(h(MailPortability, { session: session(true) })),
  ).window.document
  const exportLink = adminDoc.querySelector('a[href="/api/export.mbox"]')
  assert.ok(exportLink, 'expected .mbox export link')
  assert.match(adminDoc.body.textContent ?? '', /Import \.mbox or \.eml/)

  const memberDoc = new JSDOM(
    renderToString(h(MailPortability, { session: session(false) })),
  ).window.document
  assert.ok(memberDoc.querySelector('a[href="/api/export.mbox"]'))
  assert.doesNotMatch(memberDoc.body.textContent ?? '', /Import \.mbox or \.eml/)
})
