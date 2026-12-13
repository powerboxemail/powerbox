import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { createElement as h, useState } from 'react'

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
  return window
}

test('Team UI controls (AssigneeMenu, PresencePill, AssignFilterBar) work cleanly with createAgent', async (t) => {
  const window = setupDom()
  const { render, cleanup, waitFor } = await import('@testing-library/react')
  const { createAgent } = await import('@ui-sdk/react/agent')
  const {
    AssigneeMenu,
    AssignFilterBar,
    PresencePill,
    applyAssignFilter,
    assignFilterOf,
  } = await import('../src/ui/team')
  const {
    announcePresence,
    applyPresenceNotice,
    clearPresence,
    registerPresenceSender,
    useThreadPresence,
  } = await import('../src/ui/presence')

  const agent = createAgent()
  t.after(() => {
    clearPresence()
    registerPresenceSender(null)
    cleanup()
    window.close()
  })

  // 1. Pure query helper checks.
  assert.equal(assignFilterOf('invoice'), 'all')
  assert.equal(assignFilterOf('invoice assigned:me'), 'me')
  assert.equal(assignFilterOf('assigned:unassigned from:a@b.com'), 'unassigned')
  assert.equal(applyAssignFilter('invoice', 'me'), 'invoice assigned:me')
  assert.equal(applyAssignFilter('invoice assigned:me', 'unassigned'), 'invoice assigned:unassigned')
  assert.equal(applyAssignFilter('invoice assigned:unassigned', 'all'), 'invoice')

  // 2. Render interactive AssigneeMenu + AssignFilterBar + live PresencePill.
  const sentPresence: [string | null, string][] = []
  registerPresenceSender((threadId, state) => sentPresence.push([threadId, state]))
  announcePresence('t1', 'viewing')
  assert.deepEqual(sentPresence, [['t1', 'viewing']])

  function Harness() {
    const [assignee, setAssignee] = useState<string | null>(null)
    const [query, setQuery] = useState('invoice')
    const presence = useThreadPresence('t1', 'alex@acme.com')
    return h(
      'div',
      null,
      h(AssignFilterBar, { query, onQueryChange: setQuery }),
      h(AssigneeMenu, {
        assignee,
        myEmail: 'alex@acme.com',
        teammates: [
          { email: 'alex@acme.com', name: 'Alex Chen' },
          { email: 'priya@acme.com', name: 'Priya Patel' },
        ],
        onAssign: (email) => setAssignee(email),
        onUnassign: () => setAssignee(null),
      }),
      h(PresencePill, { actors: presence.others }),
      h('output', { 'data-testid': 'query' }, query),
      h('output', { 'data-testid': 'assignee' }, assignee ?? 'none'),
    )
  }

  const view = render(h(Harness))

  // Every visible control is named.
  const entries = agent
    .snapshot()
    .filter(({ offPage, component }) => !offPage && component !== 'more')
  for (const entry of entries) assert.ok(entry.label, entry.component)

  // Switch AssignFilterBar via createAgent.
  const filter = agent
    .snapshot()
    .find((e) => e.label === 'Assignment filter')
  assert.ok(filter, 'expected Assignment filter segmented control')
  const setMe = await agent.act({
    steps: [{ ref: filter.ref, action: 'setValue', args: ['me'] }],
  })
  assert.ok(setMe.ok, setMe.error?.message)
  await waitFor(() =>
    assert.equal(view.getByTestId('query').textContent, 'invoice assigned:me'),
  )
  const setUnassigned = await agent.act({
    steps: [{ ref: filter.ref, action: 'setValue', args: ['unassigned'] }],
  })
  assert.ok(setUnassigned.ok, setUnassigned.error?.message)
  await waitFor(() =>
    assert.equal(
      view.getByTestId('query').textContent,
      'invoice assigned:unassigned',
    ),
  )

  // Open AssigneeMenu and assign to Priya Patel, then unassign.
  const menuEntry = agent
    .snapshot()
    .find((e) => e.label === 'Assign conversation')
  assert.ok(menuEntry, 'expected Assign conversation menu trigger')
  const assignPriya = await agent.act({
    steps: [{ ref: menuEntry.ref, action: 'press', args: ['Priya Patel'] }],
  })
  assert.ok(assignPriya.ok, assignPriya.error?.message)
  await waitFor(() =>
    assert.equal(view.getByTestId('assignee').textContent, 'priya@acme.com'),
  )

  const assignedMenu = agent
    .snapshot()
    .find((e) => e.label === 'Assigned to Priya')
  assert.ok(assignedMenu, 'expected trigger label updated to Assigned to Priya')
  const unassign = await agent.act({
    steps: [{ ref: assignedMenu.ref, action: 'press', args: ['Unassign'] }],
  })
  assert.ok(unassign.ok, unassign.error?.message)
  await waitFor(() =>
    assert.equal(view.getByTestId('assignee').textContent, 'none'),
  )

  // Presence updates filter out self and escalate to replying tone.
  applyPresenceNotice({
    threadId: 't1',
    actors: [
      { email: 'alex@acme.com', name: 'Alex', state: 'viewing' },
      { email: 'priya@acme.com', name: 'Priya Patel', state: 'viewing' },
    ],
  })
  await waitFor(() =>
    assert.match(view.container.textContent ?? '', /Priya is viewing/),
  )

  applyPresenceNotice({
    threadId: 't1',
    actors: [{ email: 'priya@acme.com', name: 'Priya Patel', state: 'replying' }],
  })
  await waitFor(() => {
    const pill = view.container.querySelector('.presencePill')
    assert.equal(pill?.getAttribute('data-tone'), 'warn')
    assert.match(pill?.textContent ?? '', /Priya is replying/)
  })
})
