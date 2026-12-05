import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'

test('app setup controls are named, and an agent can configure an app but needs a person for Autopilot', async () => {
  const dom = new JSDOM('<html><body></body></html>', { url: 'http://localhost:3000', pretendToBeVisual: true })
  const window = dom.window
  const names = new Set([
    'window',
    'document',
    'navigator',
    'getComputedStyle',
    'requestAnimationFrame',
    'cancelAnimationFrame',
    ...Object.getOwnPropertyNames(window).filter((n) => /^(HTML|SVG)\w*Element$|Event$|^(Element|Node|Text|MutationObserver|DOMRect|NodeFilter|Range|Selection|DocumentFragment|AbortController|AbortSignal|EventTarget)$/.test(n)),
  ])
  for (const prop of names) {
    const value = prop === 'window' ? window : (window as unknown as Record<string, unknown>)[prop]
    Object.defineProperty(globalThis, prop, {
      value,
      configurable: true,
    })
  }
  const W = window as unknown as typeof globalThis
  W.HTMLElement.prototype.showPopover = function () {}
  W.HTMLElement.prototype.hidePopover = function () {}
  W.Element.prototype.getAnimations = () => []
  W.Element.prototype.scrollIntoView = function () {}
  W.Element.prototype.checkVisibility = () => true
  W.Element.prototype.getClientRects = () => [] as unknown as DOMRectList
  W.document.elementFromPoint = () => null
  W.document.elementsFromPoint = () => []
  ;(globalThis as Record<string, unknown>).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  W.document.head.append(Object.assign(W.document.createElement('style'), { textContent: '[popover] { display: block !important }' }))

  const { createElement: h, useState } = await import('react')
  const { render, cleanup } = await import('@testing-library/react')
  // The agent checks each change after it renders, so let React render normally.
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = false
  const { createAgent } = await import('@ui-sdk/react/agent')
  const { ModePicker, PermissionPicker, AddressPicker, SettingsForm, defaultsOf } = await import('../src/ui/apps')
  const { templates } = await import('@powerbox/powerapps/bundle')
  const autoreply = templates.find((t) => t.id === 'business-autoreply')!.manifest

  const session = {
    email: 'owner@example.com',
    admin: true,
    send: true,
    addresses: ['hello@acme.example', 'me@acme.example'],
    identities: [],
    domains: [{ name: 'acme.example' }],
    accounts: [],
    cloudflare: false,
    mainAccount: true,
  } as never
  let latest: { mode: string; granted: string[]; addresses: string[]; settings: Record<string, unknown> } | null = null
  function Setup() {
    const [mode, setMode] = useState('dry-run')
    const [granted, setGranted] = useState<string[]>(autoreply.permissions)
    const [addresses, setAddresses] = useState(['*'])
    const [settings, setSettings] = useState(defaultsOf(autoreply.settings ?? []))
    latest = { mode, granted, addresses, settings }
    return h(
      'div',
      null,
      h(PermissionPicker, { requested: autoreply.permissions, granted: granted as never, onChange: setGranted as never }),
      h(AddressPicker, { session, value: addresses, onChange: setAddresses }),
      h(SettingsForm, { fields: autoreply.settings ?? [], values: settings, onChange: setSettings, session }),
      h(ModePicker, { value: mode as never, onChange: setMode, app: autoreply }),
    )
  }

  let approve = false
  const agent = createAgent({ allow: (step) => !step.confirm || approve })
  try {
    render(h(Setup))
    const components = agent.snapshot().filter((e) => !e.offPage && e.component !== 'more')
    for (const entry of components) assert.ok(entry.label, `${entry.component} ${entry.ref} has no name`)
    const labels = components.map((e) => e.label)
    for (const label of ['Send replies', 'Business name', 'Tone', 'Always leave these to me', 'Mode'])
      assert.ok(labels.some((l) => l?.includes(label)), `${label} is missing from the snapshot: ${labels.join(' | ')}`)

    const configure = await agent.act({
      steps: [
        { ref: 'Business name', action: 'setValue', args: ['Acme'] },
        { ref: 'Tone', action: 'setValue', args: ['Formal'] },
        { ref: 'Send replies', action: 'setChecked', args: [false] },
        { ref: 'Mode', action: 'setValue', args: ['Drafts'] },
      ],
    })
    assert.equal(configure.ok, true, configure.error?.message)
    assert.equal(latest!.settings.business, 'Acme')
    assert.equal(latest!.settings.tone, 'formal')
    assert.equal(latest!.granted.includes('mail.send'), false)
    assert.equal(latest!.mode, 'draft')

    const autopilot = { steps: [{ ref: 'Mode', action: 'setValue', args: ['Autopilot'] }] }
    assert.equal((await agent.act(autopilot)).ok, false, 'Autopilot needs a person')
    assert.equal(latest!.mode, 'draft')
    approve = true
    assert.equal((await agent.act(autopilot)).ok, true)
    assert.equal(latest!.mode, 'autopilot')
  } catch (error) {
    if (error instanceof AggregateError) throw error.errors[0]
    throw error
  } finally {
    cleanup()
    window.close()
  }
})
