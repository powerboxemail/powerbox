import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { createElement as h } from 'react'
import { renderToString } from 'react-dom/server'
import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from '@tanstack/react-router'
import { DomainList } from '../src/ui/domains'
import type { Session } from '../src/model'

const session = (admin: boolean, mainAccount = true): Session => ({
  email: admin ? 'owner@example.com' : 'member@example.com',
  admin,
  send: true,
  addresses: [],
  identities: [],
  domains: [],
  accounts: [],
  cloudflare: false,
  mainAccount,
})

/** Renders the domain list as the server would (Node gets TanStack Router's server build). */
async function domainList(s: Session) {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => h(DomainList, { session: s }) }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  await router.load()
  const html = renderToString(h(RouterProvider, { router } as never))
  return new JSDOM(html).window.document
}

const links = (doc: Document) => [...doc.querySelectorAll('a')].map((a) => [a.textContent?.trim(), a.getAttribute('href')])

test('members see domains without the controls only admins can use', async () => {
  const owner = await domainList(session(true))
  assert.deepEqual(links(owner), [
    ['Connect', '/settings/domains/new'],
    ['Add that account', '/settings/accounts/new'],
  ])

  const member = await domainList(session(false))
  assert.deepEqual(links(member), [])
  assert.match(member.body.textContent ?? '', /An admin of this workspace connects its domains\./)
})

test('without a main account, admins are sent to add their own Cloudflare account first', async () => {
  const owner = await domainList(session(true, false))
  assert.deepEqual(links(owner), [
    ['Connect', '/settings/domains/new'],
    ['Add your account', '/settings/accounts/new'],
  ])
  assert.match(owner.body.textContent ?? '', /Domains connect through the Cloudflare account they’re on\./)
})
