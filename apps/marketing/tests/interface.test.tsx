import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'

test('visitors can watch the demo, explore the FAQ and use the waitlist', async (t) => {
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
    'FormData',
    'MutationObserver',
    'Event',
    'CustomEvent',
    'MouseEvent',
  ] as const) {
    Object.defineProperty(globalThis, name, { value: window[name], configurable: true })
  }
  window.Element.prototype.getAnimations = () => []
  window.Element.prototype.checkVisibility = () => true
  window.Element.prototype.scrollIntoView = () => {}
  ;(globalThis as Record<string, unknown>).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  const { render, cleanup, waitFor } = await import('@testing-library/react')
  const { createAgent } = await import('@ui-sdk/react/agent')
  const { islands } = await import('../src/islands')
  const agent = createAgent()
  t.after(() => {
    cleanup()
    window.close()
  })
  for (const [, node] of islands()) render(node)

  const entries = agent
    .snapshot()
    .filter(({ offPage, component }) => !offPage && component !== 'more')
  for (const entry of entries) assert.ok(entry.label, entry.component)
  for (const label of [
    'Email address',
    'Join waitlist',
    'Powerapps screens',
    'Powerapps categories',
    'Frequently asked questions',
  ])
    assert.ok(
      entries.some((entry) => entry.label === label),
      label,
    )

  const powerappsScreens = entries.find((entry) => entry.label === 'Powerapps screens')!
  assert.ok(powerappsScreens.items?.some((item) => item.label === 'Powerapps Studio'))
  const switchScreen = await agent.act({
    steps: [{ ref: powerappsScreens.ref, action: 'setValue', args: ['Powerapps Studio'] }],
  })
  assert.ok(switchScreen.ok, switchScreen.error?.message)
  assert.equal(
    document.querySelector('.powerapps-frame img')?.getAttribute('src'),
    '/powerapps-studio.png',
  )

  const powerappsTabs = entries.find((entry) => entry.label === 'Powerapps categories')!
  assert.ok(powerappsTabs.items?.some((item) => item.label === 'Write & reply'))
  const switchTab = await agent.act({
    steps: [{ ref: powerappsTabs.ref, action: 'setValue', args: ['Write & reply'] }],
  })
  assert.ok(switchTab.ok, switchTab.error?.message)
  const activePanel = document.querySelector('.powerapps-panel:not([hidden])')!
  assert.match(activePanel.textContent!, /Business Auto-reply/)
  assert.doesNotMatch(activePanel.textContent!, /Scam Shield/)

  // powerbox cloud is free during early access: no powerbox price may be shown but $0.
  const cloud = document.querySelector('.self-host[data-cloud]')!
  assert.match(cloud.textContent!, /\$0in early access/)
  assert.equal(cloud.querySelector('a')!.getAttribute('href'), '#waitlist-root')
  const own = [...document.querySelectorAll('.self-host, tr[data-highlight]')]
  assert.equal(own.length, 3)
  for (const { textContent } of own) assert.doesNotMatch(textContent!, /\$[1-9]/)

  assert.equal(document.querySelector('video'), null)
  assert.equal(document.querySelector('.demo-badge span')?.textContent, '1:30')
  const watch = await agent.act({ steps: [{ ref: 'Watch demo', action: 'press' }] })
  assert.ok(watch.ok, watch.error?.message)
  const video = document.querySelector('video')!
  assert.equal(video.getAttribute('src'), '/powerbox-demo.mp4')
  assert.ok(video.controls && video.playsInline && video.autoplay)
  const close = await agent.act({ steps: [{ ref: 'powerbox in action', action: 'close' }] })
  assert.ok(close.ok, close.error?.message)
  await waitFor(() => assert.equal(document.querySelector('video'), null))

  const faq = entries.find((entry) => entry.component === 'accordion')!
  const question = faq.items?.find(({ label }) => label === 'Is powerbox free?')
  assert.ok(question)
  const open = await agent.act({
    steps: [{ ref: faq.ref, action: 'open', args: [question.value] }],
  })
  assert.ok(open.ok, open.error?.message)
  assert.match(
    document.querySelector('[data-slot="accordion-panel"][data-open]')!.textContent,
    /Apache 2.0/,
  )

  const form = document.querySelector('form')!
  const post = t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: true }))
  form.requestSubmit()
  assert.equal(form.checkValidity(), false)
  assert.equal(post.mock.callCount(), 0)
  const result = await agent.act({
    steps: [
      { ref: 'Email address', action: 'setValue', args: ['reader@example.org'] },
      { ref: 'Join waitlist', action: 'press' },
    ],
  })
  assert.ok(result.ok, result.error?.message)
  await waitFor(() => assert.match(document.body.textContent!, /You’re on the list/))
  assert.equal(post.mock.callCount(), 1)
  const [url, request] = post.mock.calls[0].arguments
  assert.equal(url, '/api/waitlist')
  assert.ok(typeof request?.body === 'string')
  assert.equal(request.method, 'POST')
  assert.deepEqual(JSON.parse(request.body), { email: 'reader@example.org' })
  const reset = await agent.act({ steps: [{ ref: 'Use another email', action: 'press' }] })
  assert.ok(reset.ok, reset.error?.message)
  await waitFor(() => assert.equal(document.activeElement, document.querySelector('input')))
})
