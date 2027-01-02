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
    ...Object.getOwnPropertyNames(window).filter((n) => /^(HTML|SVG)\w*Element$|Event$|^(Element|Node|Text|ShadowRoot|MutationObserver|DOMRect|NodeFilter|Range|Selection|DocumentFragment|AbortController|AbortSignal|EventTarget)$/.test(n)),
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
  const { WaitingWork } = await import('../src/ui/app-home')
  const { CodeEditor } = await import('../src/ui/code-editor')
  const { HomeCustomizeDialog, HomeLayoutMenu } = await import('../src/ui/home-customize')
  const { PowerappsSwitch, ProviderPicker } = await import('../src/ui/powerapps-controls')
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
  let latest: { mode: string; granted: string[]; addresses: string[]; settings: Record<string, unknown>; code: string; homeActive: string[]; homeEditing: boolean } | null = null
  const demoWidgets = [
    { app: 'daily-brief', name: 'Daily Brief', id: 'brief', title: 'Needs you today', size: 'wide' as const },
    { app: 'deals', name: 'Deals', id: 'open', title: 'Open deals', size: 'wide' as const },
    { app: 'deals', name: 'Deals', id: 'quiet', title: 'Deals gone quiet', size: 'small' as const },
    { app: 'receipts', name: 'Receipts', id: 'due', title: 'Money due', size: 'small' as const },
    { app: 'to-do', name: 'To-do', id: 'list', title: 'To-do', size: 'small' as const },
  ]
  function Setup() {
    const [on, setOn] = useState(true)
    const [provider, setProvider] = useState('workers-ai')
    const [code, setCode] = useState('export const manifest = { id: "demo" }')
    const [mode, setMode] = useState('dry-run')
    const [granted, setGranted] = useState<string[]>(autoreply.permissions)
    const [addresses, setAddresses] = useState(['*'])
    const [settings, setSettings] = useState(defaultsOf(autoreply.settings ?? []))
    const [homeOpen, setHomeOpen] = useState(false)
    const [homeEditing, setHomeEditing] = useState(false)
    const [homeActive, setHomeActive] = useState(['daily-brief/brief', 'to-do/list'])
    latest = { mode, granted, addresses, settings, code, homeActive, homeEditing }
    const demoWork = Array.from({ length: 5 }, (_, i) => ({
      event: 'mail.received',
      messageId: `m-${i}`,
      threadId: null,
      folder: null,
      subject: `Msg ${i}`,
      state: 'failed' as const,
      attempts: 1,
      at: Date.now(),
      error: `Error ${i}`,
    }))
    return h(
      'div',
      null,
      h(PowerappsSwitch, { enabled: on, busy: false, onChange: setOn }),
      h(ProviderPicker, { value: provider, busy: false, onChange: setProvider, providers: [
        { id: 'workers-ai', name: 'Cloudflare Workers AI', available: true },
        { id: 'openrouter', name: 'OpenRouter', host: 'openrouter.ai', model: 'test', available: true },
      ] }),
      h(CodeEditor, { value: code, onChange: setCode, label: 'app.js' }),
      h(CodeEditor, { value: 'export const manifest = { id: "ro" }', readOnly: true, label: 'Business Auto-reply code' }),
      h(WaitingWork, {
        app: { id: 'business-autoreply', name: 'Business Auto-reply' } as never,
        work: demoWork,
        admin: false,
        onRetried: () => {},
      }),
      h(PermissionPicker, { requested: autoreply.permissions, granted: granted as never, onChange: setGranted as never }),
      h(AddressPicker, { session, value: addresses, onChange: setAddresses }),
      h(SettingsForm, { fields: autoreply.settings ?? [], values: settings, onChange: setSettings, session }),
      h(ModePicker, { value: mode as never, onChange: setMode, app: autoreply }),
      h(HomeLayoutMenu, {
        editing: homeEditing,
        canCustomize: true,
        canArrange: true,
        onCustomize: () => setHomeOpen(true),
        onArrange: setHomeEditing,
      }),
      h(HomeCustomizeDialog, {
        open: homeOpen,
        onOpenChange: setHomeOpen,
        widgets: demoWidgets,
        activeKeys: new Set(homeActive),
        onToggle: (app, widget, enabled) => {
          const key = `${app}/${widget}`
          setHomeActive((prev) => (enabled ? [...prev, key] : prev.filter((k) => k !== key)))
        },
      }),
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
    const off = { steps: [{ ref: 'Powerapps', action: 'setChecked', args: [false] }] }
    assert.equal((await agent.act(off)).ok, false)
    approve = true
    const stopped = await agent.act(off)
    assert.equal(stopped.ok, true, stopped.error?.message)
    const provider = await agent.act({ steps: [
      { ref: 'AI for apps and the builder', action: 'setValue', args: ['OpenRouter'] },
    ] })
    assert.equal(provider.ok, true, provider.error?.message)
    assert.match(window.document.body.textContent, /openrouter.ai/)
    assert.equal((await agent.act(autopilot)).ok, true)
    assert.equal(latest!.mode, 'autopilot')
    const edited = await agent.act({ steps: [{ ref: 'app.js', action: 'setValue', args: ['export default {}'] }] })
    assert.equal(edited.ok, true, edited.error?.message)
    assert.equal(latest!.code, 'export default {}')
    assert.ok(window.document.querySelector('.tok-keyword'), 'syntax highlighting renders tokens')
    assert.doesNotMatch(window.document.body.textContent, /Error 4/)
    const expandQueue = await agent.act({ steps: [{ ref: 'Show 2 more', action: 'toggle' }] })
    assert.equal(expandQueue.ok, true, expandQueue.error?.message)
    assert.match(window.document.body.textContent, /Error 4/)
    const panel = window.document.querySelector('[data-slot="collapsible-panel"]')
    const trigger = window.document.querySelector('[data-slot="collapsible-trigger"]')
    assert.ok(panel && trigger && (panel.compareDocumentPosition(trigger) & 4) !== 0, 'queue toggle sits below expanded items')
    const openCustomize = await agent.act({
      steps: [{ ref: 'Home layout', action: 'press', args: ['Customize widgets'] }],
    })
    assert.equal(openCustomize.ok, true, openCustomize.error?.message)
    const dialogControls = agent.snapshot().filter((e) => !e.offPage && e.component !== 'more')
    for (const entry of dialogControls) assert.ok(entry.label, `${entry.component} ${entry.ref} has no name`)
    const filterAndToggle = await agent.act({
      steps: [
        { ref: 'Filter widgets', action: 'setValue', args: ['quiet'] },
        { ref: 'Deals gone quiet', action: 'setChecked', args: [true] },
        { ref: 'Customize Home', action: 'close' },
        { ref: 'Home layout', action: 'press', args: ['Arrange layout'] },
      ],
    })
    assert.equal(filterAndToggle.ok, true, filterAndToggle.error?.message)
    assert.equal(latest!.homeActive.includes('deals/quiet'), true)
    assert.equal(latest!.homeEditing, true)
  } catch (error) {
    if (error instanceof AggregateError) throw error.errors[0]
    throw error
  } finally {
    cleanup()
    window.close()
  }
})
