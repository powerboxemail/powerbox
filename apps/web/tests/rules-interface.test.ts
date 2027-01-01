import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { createElement as h } from 'react'
import type { InboxRuleItem, RulesTransport } from '../src/ui/inbox-rules'

function setupDom() {
  const { window } = new JSDOM('', {
    url: 'https://mail.example/settings/mail',
    pretendToBeVisual: true,
  })
  for (const name of Object.getOwnPropertyNames(window)) {
    if (
      name in globalThis &&
      !/Event|Abort|^(navigator|localStorage)$/.test(name)
    )
      continue
    Object.defineProperty(globalThis, name, {
      value: window[name as keyof typeof window],
      configurable: true,
      writable: true,
    })
  }
  Object.defineProperty(globalThis, 'window', {
    value: window,
    configurable: true,
  })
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
  window.matchMedia = matchMedia
  globalThis.matchMedia = matchMedia
  window.scrollTo = () => {}
  window.Element.prototype.getAnimations = () => []
  window.Element.prototype.checkVisibility = () => true
  window.Element.prototype.scrollIntoView = () => {}
  return window
}

test('InboxRules creates, toggles, runs, and deletes rules via createAgent', async (t) => {
  const window = setupDom()
  const { render, cleanup, waitFor, fireEvent } = await import(
    '@testing-library/react'
  )
  const { createAgent } = await import('@ui-sdk/react/agent')
  const { InboxRules } = await import('../src/ui/inbox-rules')
  const agent = createAgent()
  t.after(() => {
    cleanup()
    window.close()
  })

  const rules: InboxRuleItem[] = []
  let ranId = ''
  const transport: RulesTransport = {
    list: async () => ({ items: [...rules] }),
    create: async (body) => {
      const rule: InboxRuleItem = {
        id: 'rule-1',
        name: body.name,
        enabled: true,
        position: rules.length,
        address: body.address ?? null,
        matchFrom: body.matchFrom ?? null,
        matchTo: null,
        matchSubject: body.matchSubject ?? null,
        matchHasAttachment: !!body.matchHasAttachment,
        actionFolder: body.actionFolder ?? null,
        actionLabel: body.actionLabel ?? null,
        actionMarkRead: !!body.actionMarkRead,
        actionStar: !!body.actionStar,
        actionMute: !!body.actionMute,
        actionAssign: null,
        stopProcessing: !!body.stopProcessing,
      }
      rules.push(rule)
      return { rule }
    },
    update: async (body) => {
      const idx = rules.findIndex((r) => r.id === body.id)
      rules[idx] = { ...rules[idx], ...body }
      return { rule: rules[idx] }
    },
    remove: async ({ id }) => {
      const idx = rules.findIndex((r) => r.id === id)
      if (idx >= 0) rules.splice(idx, 1)
      return { ok: true }
    },
    run: async ({ id }) => {
      ranId = id
      return { matched: 3 }
    },
  }

  const { getByLabelText, getByText } = render(
    h(InboxRules, {
      session: { admin: true, addresses: ['hi@acme.example'] },
      transport,
    }),
  )

  await waitFor(() => assert.ok(getByText(/No inbox rules yet/)))

  for (const entry of agent
    .snapshot()
    .filter(({ offPage, component }) => !offPage && component !== 'more')) {
    assert.ok(entry.label, entry.component)
  }

  const fillRes = await agent.act({
    steps: [
      { ref: 'Rule name', action: 'setValue', args: ['Stripe receipts'] },
      { ref: 'From contains', action: 'setValue', args: ['@stripe.com'] },
      { ref: 'Apply label', action: 'setValue', args: ['receipts'] },
      { ref: 'Mark as read', action: 'toggle' },
    ],
  })
  assert.ok(fillRes.ok, fillRes.error?.message)

  const createRes = await agent.act({
    steps: [{ ref: 'Create rule', action: 'press' }],
  })
  assert.ok(createRes.ok, createRes.error?.message)

  await waitFor(() => assert.ok(getByText('Stripe receipts')))
  assert.equal(rules.length, 1)
  assert.equal(rules[0].matchFrom, '@stripe.com')
  assert.equal(rules[0].actionLabel, 'receipts')
  assert.equal(rules[0].actionMarkRead, true)

  const toggleRes = await agent.act({
    steps: [{ ref: 'Enable Stripe receipts', action: 'toggle' }],
  })
  assert.ok(toggleRes.ok, toggleRes.error?.message)
  await waitFor(() => assert.equal(rules[0].enabled, false))

  const runRes = await agent.act({
    steps: [{ ref: 'Run Stripe receipts now', action: 'press' }],
  })
  assert.ok(runRes.ok, runRes.error?.message)
  await waitFor(() => assert.equal(ranId, 'rule-1'))

  const delRes = await agent.act({
    steps: [{ ref: 'Delete Stripe receipts', action: 'press' }],
  })
  assert.ok(delRes.ok, delRes.error?.message)
  await waitFor(() => assert.equal(rules.length, 0))
})
