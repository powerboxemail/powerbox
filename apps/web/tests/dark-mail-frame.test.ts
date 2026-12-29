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

test('styled mail adapts to dark mode, respects originalLight, and stays paper when printing', async (t) => {
  const window = setupDom()
  const { render, cleanup, waitFor, act } = await import(
    '@testing-library/react'
  )
  const { MessageFrame } = await import('../src/ui/message-frame')
  const { forgetRendered } = await import('../src/ui/rendered-mail')
  const realFetch = globalThis.fetch
  globalThis.fetch = (async () =>
    Response.json({
      html: '<div id="box" style="background-color: rgb(255, 255, 255); color: rgb(34, 34, 34)">Newsletter</div>',
      blocked: 0,
      trackers: 0,
      remote: false,
      trusted: false,
      adaptive: false,
    })) as never
  t.after(() => {
    forgetRendered()
    cleanup()
    globalThis.fetch = realFetch
    window.close()
  })

  window.document.documentElement.setAttribute('data-color-scheme', 'dark')
  const message = {
    id: 'styled-dark',
    folder: 'inbox',
    sender: 'news@example.com',
    subject: 'Newsletter',
    body: '',
  } as Mail
  const states: boolean[] = []
  const view = render(
    h(MessageFrame, {
      message,
      onDarkAdaptable: (can) => states.push(can),
    }),
  )

  await waitFor(() =>
    assert.ok(window.document.querySelector('.mailFrame[data-dark]')),
  )
  assert.equal(states.at(-1), true)
  assert.match(
    window.document.querySelector('iframe')!.getAttribute('srcdoc')!,
    /<meta name="color-scheme" content="dark">/,
  )

  // Toggling originalLight restores white paper without losing toggle availability.
  view.rerender(
    h(MessageFrame, {
      message,
      originalLight: true,
      onDarkAdaptable: (can) => states.push(can),
    }),
  )
  await waitFor(() =>
    assert.ok(!window.document.querySelector('.mailFrame[data-dark]')),
  )
  assert.match(
    window.document.querySelector('iframe')!.getAttribute('srcdoc')!,
    /<meta name="color-scheme" content="light">/,
  )
  assert.equal(states.at(-1), true)

  // Switching the app to light mode updates the frame and hides the dark toggle.
  view.rerender(
    h(MessageFrame, {
      message,
      originalLight: false,
      onDarkAdaptable: (can) => states.push(can),
    }),
  )
  await waitFor(() =>
    assert.ok(window.document.querySelector('.mailFrame[data-dark]')),
  )
  act(() => {
    window.document.documentElement.setAttribute('data-color-scheme', 'light')
  })
  await waitFor(() =>
    assert.ok(!window.document.querySelector('.mailFrame[data-dark]')),
  )
  assert.equal(states.at(-1), false)

  // Print mode stays on white paper even when the app is in dark mode.
  act(() => {
    window.document.documentElement.setAttribute('data-color-scheme', 'dark')
  })
  view.rerender(h(MessageFrame, { message, paper: true }))
  await waitFor(() =>
    assert.ok(!window.document.querySelector('.mailFrame[data-dark]')),
  )
  assert.match(
    window.document.querySelector('iframe')!.getAttribute('srcdoc')!,
    /<meta name="color-scheme" content="light">/,
  )
})
