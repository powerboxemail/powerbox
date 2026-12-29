import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { createElement as h, useState } from 'react'
import {
  RouterContextProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from '@tanstack/react-router'
import type { Session } from '../src/model'
import type { AddressMemberRow } from '../src/ui/address-access'

function setupDom() {
  const { window } = new JSDOM('', {
    url: 'https://powerbox.example/',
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
    'HTMLMeterElement',
    'HTMLOutputElement',
    'HTMLProgressElement',
    'HTMLLabelElement',
    'NodeFilter',
    'FormData',
    'MutationObserver',
    'Event',
    'CustomEvent',
    'MouseEvent',
    'KeyboardEvent',
    'AbortController',
    'AbortSignal',
  ] as const) {
    Object.defineProperty(globalThis, name, {
      value: window[name],
      configurable: true,
    })
  }
  window.Element.prototype.getAnimations = () => []
  window.Element.prototype.checkVisibility = () => true
  window.Element.prototype.scrollIntoView = () => {}
  const matchMedia = () =>
    ({
      matches: false,
      media: '',
      onchange: null,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
      dispatchEvent: () => false,
    }) as MediaQueryList
  Object.defineProperty(window, 'matchMedia', {
    value: matchMedia,
    configurable: true,
  })
  Object.defineProperty(globalThis, 'matchMedia', {
    value: matchMedia,
    configurable: true,
  })
  return window
}

test('AddressAccessPopover lets admins switch mailbox type and assign, toggle, and remove members via createAgent', async (t) => {
  const window = setupDom()
  const { render, cleanup, waitFor } = await import('@testing-library/react')
  const { createAgent } = await import('@ui-sdk/react/agent')
  const { AddressAccessPopover } = await import('../src/ui/address-access')

  const agent = createAgent()
  t.after(() => {
    cleanup()
    window.close()
  })

  function Harness() {
    const [kind, setKind] = useState<'personal' | 'shared'>('shared')
    const [members, setMembers] = useState<AddressMemberRow[]>([
      {
        address: 'support@acme.dev',
        userEmail: 'alice@acme.dev',
        access: 'full',
        isPrimary: false,
      },
    ])
    return h(
      'div',
      null,
      h(AddressAccessPopover, {
        address: 'support@acme.dev',
        kind,
        members,
        teammates: [
          { email: 'alice@acme.dev', name: 'Alice' },
          { email: 'bob@acme.dev', name: 'Bob' },
        ],
        readOnly: false,
        onKindChange: (next) => setKind(next),
        onAdd: ({ userEmail, access }) =>
          setMembers((prev) => {
            const rest = prev.filter((m) => m.userEmail !== userEmail)
            return [
              ...rest,
              {
                address: 'support@acme.dev',
                userEmail,
                access,
                isPrimary: false,
              },
            ]
          }),
        onRemove: (userEmail) =>
          setMembers((prev) => prev.filter((m) => m.userEmail !== userEmail)),
      }),
      h('output', { 'data-testid': 'kind' }, kind),
      h(
        'output',
        { 'data-testid': 'members' },
        members.map((m) => `${m.userEmail}:${m.access}`).join(','),
      ),
    )
  }

  const view = render(h(Harness))

  // Open the popover via createAgent.
  const triggerEntry = agent
    .snapshot()
    .find((e) => /Manage access for support@acme\.dev/i.test(e.label ?? ''))
  assert.ok(triggerEntry, 'expected access popover trigger')
  const openRes = await agent.act({
    steps: [{ ref: triggerEntry.ref, action: 'open' }],
  })
  assert.ok(openRes.ok, openRes.error?.message)

  await waitFor(() => {
    assert.ok(view.getByText('Assigned members'))
  })

  // Every visible control inside the popover is named.
  for (const entry of agent
    .snapshot()
    .filter(({ offPage, component }) => !offPage && component !== 'more')) {
    assert.ok(entry.label, `missing label on ${entry.component}`)
  }

  // Switch mailbox type to Personal via createAgent.
  const kindControl = agent
    .snapshot()
    .find((e) => e.label === 'Mailbox type')
  assert.ok(kindControl, 'expected Mailbox type segmented control')
  const setPersonal = await agent.act({
    steps: [{ ref: kindControl.ref, action: 'setValue', args: ['personal'] }],
  })
  assert.ok(setPersonal.ok, setPersonal.error?.message)
  await waitFor(() => {
    assert.equal(view.getByTestId('kind').textContent, 'personal')
  })

  // Quick-assign Bob via suggestion button.
  const addBob = agent.snapshot().find((e) => e.label === '+ Bob')
  assert.ok(addBob, 'expected + Bob suggestion button')
  assert.ok((await agent.act({ steps: [{ ref: addBob.ref, action: 'press' }] })).ok)
  await waitFor(() => {
    assert.equal(
      view.getByTestId('members').textContent,
      'alice@acme.dev:full,bob@acme.dev:full',
    )
  })

  // Toggle Alice from full -> read-only.
  const toggleAlice = agent
    .snapshot()
    .find(
      (e) =>
        e.label === 'Switch alice@acme.dev on support@acme.dev to read-only',
    )
  assert.ok(toggleAlice, 'expected Alice access toggle button')
  assert.ok(
    (await agent.act({ steps: [{ ref: toggleAlice.ref, action: 'press' }] })).ok,
  )
  await waitFor(() => {
    assert.equal(
      view.getByTestId('members').textContent,
      'bob@acme.dev:full,alice@acme.dev:read_only',
    )
  })

  // Remove Bob.
  const removeBob = agent
    .snapshot()
    .find((e) => e.label === 'Remove bob@acme.dev from support@acme.dev')
  assert.ok(removeBob, 'expected Remove Bob button')
  assert.ok(
    (await agent.act({ steps: [{ ref: removeBob.ref, action: 'press' }] })).ok,
  )
  await waitFor(() => {
    assert.equal(
      view.getByTestId('members').textContent,
      'alice@acme.dev:read_only',
    )
  })
})

test('ScopeMenu groups My mailboxes and Shared inboxes when a team member has both', async (t) => {
  const window = setupDom()
  const { render, cleanup, waitFor } = await import('@testing-library/react')
  const { createAgent } = await import('@ui-sdk/react/agent')
  const { ScopeMenu } = await import('../src/ui/scope')

  const agent = createAgent()
  t.after(() => {
    cleanup()
    window.close()
  })

  const teamSession: Session = {
    email: 'alice@acme.dev',
    admin: false,
    send: true,
    addresses: ['alice@acme.dev', 'support@acme.dev'],
    identities: [
      {
        address: 'alice@acme.dev',
        display_name: 'Alice',
        source: 'manual',
        active: 1,
        kind: 'personal',
        canSend: true,
        memberCount: 1,
      },
      {
        address: 'support@acme.dev',
        display_name: 'Support',
        source: 'manual',
        active: 1,
        kind: 'shared',
        canSend: false,
        memberCount: 3,
      },
    ],
    domains: [
      {
        name: 'acme.dev',
        zone: 'acme.dev',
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
    team: true,
  }

  const router = createRouter({
    routeTree: createRootRoute(),
    history: createMemoryHistory({ initialEntries: ['/mail/inbox'] }),
  })

  const view = render(
    h(
      RouterContextProvider,
      { router: router as never },
      h(ScopeMenu, { session: teamSession, folder: 'inbox' }),
    ),
  )
  const menuTrigger = agent
    .snapshot()
    .find((e) => /Inboxes: All inboxes/i.test(e.label ?? ''))
  assert.ok(menuTrigger, 'expected Inboxes menu trigger')
  const openMenu = await agent.act({
    steps: [{ ref: menuTrigger.ref, action: 'open' }],
  })
  assert.ok(openMenu.ok, openMenu.error?.message)

  await waitFor(() => {
    assert.ok(view.getByText('My mailboxes'))
    assert.ok(view.getByText('Shared inboxes'))
    assert.ok(view.getByText('alice@acme.dev'))
    assert.ok(view.getByText('support@acme.dev'))
    assert.ok(view.getByText('read-only'))
  })
})
