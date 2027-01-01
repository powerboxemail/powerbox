import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { createElement as h } from 'react'
import type { ApiKeyItem, DevelopersTransport, WebhookItem } from '../src/ui/developers'

function setupDom() {
  const { window } = new JSDOM('', {
    url: 'https://mail.acme.dev/settings/developers',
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
  window.Element.prototype.getClientRects = () => [] as unknown as DOMRectList
  window.HTMLElement.prototype.showPopover = function () {}
  window.HTMLElement.prototype.hidePopover = function () {}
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

test('DevelopersSettings lets admins mint/revoke API keys and create webhooks via createAgent', async (t) => {
  const window = setupDom()
  const { render, cleanup, waitFor, fireEvent } = await import('@testing-library/react')
  const { createAgent } = await import('@ui-sdk/react/agent')
  const { DevelopersSettings } = await import('../src/ui/developers')
  const agent = createAgent()
  t.after(() => {
    cleanup()
    window.close()
  })

  const keys: ApiKeyItem[] = []
  const hooks: WebhookItem[] = []
  let mcpSettings = {
    enabled: true,
    allowAttachments: true,
    allowTriage: true,
    allowDestructive: false,
    allowOtp: true,
    allowKnowledge: true,
  }
  const transport: DevelopersTransport = {
    listKeys: async () => ({ items: [...keys] }),
    createKey: async (body) => {
      const key: ApiKeyItem = {
        id: 'key-1',
        name: body.name,
        prefix: 'pb_live_12345678',
        mode: body.mode,
        addresses: body.addresses ?? null,
        recipientAllowlist: body.recipientAllowlist ?? null,
        maxSendsPerDay: body.maxSendsPerDay ?? null,
        mcpPermissions: body.mcpPermissions ?? null,
        lastUsedAt: null,
        createdAt: Date.now(),
      }
      keys.push(key)
      return { key, secret: 'pb_live_12345678_full_secret' }
    },
    revokeKey: async (id) => {
      const idx = keys.findIndex((k) => k.id === id)
      if (idx >= 0) keys.splice(idx, 1)
      return { ok: true }
    },
    updateKeyPermissions: async (id, permissions) => {
      const target = keys.find((k) => k.id === id)
      if (!target) throw new Error('Key not found')
      target.mcpPermissions = { ...(target.mcpPermissions ?? {}), ...permissions }
      return { ok: true, key: { ...target } }
    },
    listWebhooks: async () => ({ items: [...hooks] }),
    createWebhook: async (body) => {
      const webhook: WebhookItem = {
        id: 'wh-1',
        url: body.url,
        events: body.events,
        addressFilter: body.addressFilter ?? null,
        domainFilter: body.domainFilter ?? null,
        createdAt: Date.now(),
      }
      hooks.push(webhook)
      return { webhook, secret: 'whsec_test_999' }
    },
    deleteWebhook: async (id) => {
      const idx = hooks.findIndex((w) => w.id === id)
      if (idx >= 0) hooks.splice(idx, 1)
      return { ok: true }
    },
    getMcpSettings: async () => ({ ...mcpSettings }),
    updateMcpSettings: async (patch) => {
      mcpSettings = { ...mcpSettings, ...patch }
      return { ...mcpSettings }
    },
  }

  const { getByLabelText } = render(
    h(DevelopersSettings, { admin: true, origin: 'https://mail.acme.dev', transport }),
  )

  for (const entry of agent
    .snapshot()
    .filter(({ offPage, component }) => !offPage && component !== 'more')) {
    assert.ok(entry.label, entry.component)
  }

  // Toggle workspace MCP permissions via createAgent.
  const toggleRes = await agent.act({
    steps: [
      { ref: 'Trash and draft deletion', action: 'toggle' },
      { ref: 'Attachment reading', action: 'toggle' },
    ],
  })
  assert.ok(toggleRes.ok, toggleRes.error?.message)
  await waitFor(() => {
    assert.equal(mcpSettings.allowDestructive, true)
    assert.equal(mcpSettings.allowAttachments, false)
  })

  // Customize per-key MCP capability checkbox before minting the key.
  const capRes = await agent.act({
    steps: [{ ref: 'Read attachments', action: 'toggle' }],
  })
  assert.ok(capRes.ok, capRes.error?.message)

  fireEvent.change(getByLabelText('Key name'), { target: { value: 'CI Bot' } })
  fireEvent.change(getByLabelText('Address scope'), { target: { value: 'agent@acme.dev' } })

  const createRes = await agent.act({
    steps: [{ ref: 'Create API key', action: 'press' }],
  })
  assert.ok(createRes.ok, createRes.error?.message)

  // Hidden until it's asked for, in the MCP config too.
  await waitFor(() => assert.ok(getByLabelText('New API key')))
  const secret = 'pb_live_12345678_full_secret'
  const page = () => window.document.body.textContent!
  assert.equal(getByLabelText('New API key').textContent, 'pb_live_' + '•'.repeat(24))
  assert.ok(!page().includes(secret))
  const reveal = await agent.act({
    steps: [{ ref: 'Reveal New API key', action: 'press' }],
  })
  assert.ok(reveal.ok, reveal.error?.message)
  await waitFor(() => assert.equal(getByLabelText('New API key').textContent, secret))
  assert.ok(!getByLabelText('MCP config').textContent!.includes(secret))
  // Straight to this server: there's no package to install.
  const config = JSON.parse(getByLabelText('MCP config').textContent!)
  assert.equal(config.mcpServers.powerbox.url, 'https://mail.acme.dev/api/v1/mcp')
  assert.match(config.mcpServers.powerbox.headers.Authorization, /^Bearer /)
  assert.equal(keys.length, 1)
  assert.deepEqual(keys[0].addresses, ['agent@acme.dev'])
  assert.equal(keys[0].mcpPermissions?.attachments, false)
  assert.equal(keys[0].mcpPermissions?.drafts, true)
  assert.equal(keys[0].mcpPermissions?.destructive, false)
  assert.equal(getByLabelText('MCP server URL').textContent, 'https://mail.acme.dev/api/v1/mcp')

  // Edit existing key MCP permissions inline via Popover.
  const editRes = await agent.act({
    steps: [
      { ref: 'Edit permissions for CI Bot', action: 'press' },
      { ref: 'Key attachments', action: 'toggle' },
      { ref: 'Key triage', action: 'toggle' },
      { ref: 'Save permissions', action: 'press' },
    ],
  })
  assert.ok(editRes.ok, editRes.error?.message)
  await waitFor(() => {
    assert.equal(keys[0].mcpPermissions?.attachments, true)
    assert.equal(keys[0].mcpPermissions?.triage, false)
  })

  const revokeRes = await agent.act({
    steps: [{ ref: 'Revoke CI Bot', action: 'press' }],
  })
  assert.ok(revokeRes.ok, revokeRes.error?.message)
  await waitFor(() => assert.equal(keys.length, 0))

  fireEvent.change(getByLabelText('Webhook URL'), {
    target: { value: 'https://hooks.example.com/mail' },
  })
  const hookRes = await agent.act({
    steps: [{ ref: 'Add webhook', action: 'press' }],
  })
  assert.ok(hookRes.ok, hookRes.error?.message)
  const signing = () => getByLabelText('Webhook signing secret').textContent
  await waitFor(() => assert.equal(signing(), 'whsec_' + '•'.repeat(24)))
  await agent.act({
    steps: [{ ref: 'Reveal Webhook signing secret', action: 'press' }],
  })
  await waitFor(() => assert.equal(signing(), 'whsec_test_999'))
  assert.equal(hooks.length, 1)
})
