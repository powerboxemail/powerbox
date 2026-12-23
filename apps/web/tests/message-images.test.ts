import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { createElement as h } from 'react'
import type { Mail } from '../src/model'

function setupDom() {
  const { window } = new JSDOM('', {
    url: 'https://mail.example/mail/inbox',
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
  window.matchMedia = (() => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  })) as never
  globalThis.matchMedia = window.matchMedia
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as never
  return window
}

test('remote images wait to be asked for, unless set to always show', async (t) => {
  const window = setupDom()
  const { render, cleanup, waitFor, screen, fireEvent, act } =
    await import('@testing-library/react')
  const { MessageFrame } = await import('../src/ui/message-frame')
  const { remoteImages } = await import('../src/ui/preferences')

  // The server's side: images show when asked, or from a trusted sender.
  const requests: string[] = []
  const trustedSender = 'friend@example.net'
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (path: string) => {
    requests.push(path)
    const query = new URL(path, 'https://mail.example').searchParams
    const trusted = query.get('id')!.startsWith('trusted')
    const remote = query.get('images') === '1' || trusted
    return Response.json({
      html: remote ? '<img src="/api/image?u=x&amp;s=y">' : '<img>',
      blocked: remote ? 0 : 1,
      trackers: 0,
      remote,
      trusted,
      adaptive: true,
    })
  }) as never
  t.after(() => {
    cleanup()
    globalThis.fetch = realFetch
    window.close()
  })
  const open = async (id: string, folder: Mail['folder'] = 'inbox') => {
    cleanup()
    requests.length = 0
    const sender = id.startsWith('trusted') ? trustedSender : 'shop@example.org'
    const message = { id, folder, sender, subject: 'Hello', body: '' } as Mail
    render(h(MessageFrame, { message }))
    await waitFor(() => assert.ok(window.document.querySelector('iframe')))
  }
  const bar = () => window.document.querySelector('.privacyBar')
  const shown = () =>
    window.document
      .querySelector('iframe')!
      .getAttribute('srcdoc')!
      .includes('/api/image?')

  // Asking is the default, and answers for one message.
  await open('one')
  assert.ok(!shown())
  assert.deepEqual(requests, ['/api/message?id=one'])
  fireEvent.click(screen.getByText('Show images'))
  await waitFor(() => assert.ok(shown()))
  assert.equal(bar(), null)
  await open('two')
  assert.ok(!shown())

  // Turning the setting on reaches the message that's open.
  act(() => remoteImages.set('always'))
  await waitFor(() => assert.ok(shown()))
  assert.equal(bar(), null)

  // From then on images load at once, without fetching the message twice.
  await open('three')
  assert.ok(shown())
  assert.deepEqual(requests, ['/api/message?id=three&images=1'])

  // "Stop" for a trusted sender would change nothing, so it isn't offered.
  await open('trusted-1')
  assert.ok(shown())
  assert.equal(bar(), null)

  // Mail held as spam still asks.
  await open('four', 'quarantine')
  assert.ok(!shown())
  assert.deepEqual(requests, ['/api/message?id=four'])
  assert.ok(screen.getByText('Show images'))

  act(() => remoteImages.set('ask'))
  await open('five')
  assert.ok(!shown())
  await open('trusted-2')
  assert.ok(shown())
  assert.ok(screen.getByText('Stop'))
})
