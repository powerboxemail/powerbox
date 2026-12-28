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

test('a frame joins the request that started before it, and images don’t hold up its size', async (t) => {
  const window = setupDom()
  const { render, cleanup, waitFor } = await import('@testing-library/react')
  const { MessageFrame } = await import('../src/ui/message-frame')
  const { prefetchMail } = await import('../src/ui/rendered-mail')
  const requests: string[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (path: string) => {
    requests.push(path)
    return Response.json({
      html: 'Hi',
      blocked: 0,
      trackers: 0,
      remote: false,
      trusted: false,
      adaptive: true,
    })
  }) as never
  t.after(() => {
    cleanup()
    globalThis.fetch = realFetch
    window.close()
  })
  // A document that's parsed but still waiting for an image: no load event.
  const doc = window.document.implementation.createHTMLDocument('')
  doc.body.getBoundingClientRect = () => ({ height: 123 }) as DOMRect
  Object.defineProperties(doc, {
    URL: { value: 'about:srcdoc' },
    readyState: { value: 'interactive' },
  })
  Object.defineProperty(window.HTMLIFrameElement.prototype, 'contentDocument', {
    get: () => doc,
  })
  // jsdom would load the frame straight away; an image keeps a real one busy.
  let waiting = true
  window.document.addEventListener(
    'load',
    (e) => waiting && e.stopPropagation(),
    true,
  )
  const message = {
    id: 'early',
    folder: 'inbox',
    sender: 'a@b.example',
    subject: 'Hello',
    body: '',
  } as Mail
  prefetchMail(message)
  let ready = 0
  render(h(MessageFrame, { message, onReady: () => ready++ }))
  await waitFor(() =>
    assert.equal(
      window.document.querySelector('iframe')?.style.height,
      '123px',
    ),
  )
  assert.deepEqual(requests, ['/api/message?id=early'])
  // Printing still waits for everything.
  assert.equal(ready, 0)
  waiting = false
  window.document
    .querySelector('iframe')!
    .dispatchEvent(new window.Event('load'))
  await waitFor(() => assert.equal(ready, 1))
})
