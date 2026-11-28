import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'

test('sign-in controls are named and the first-install form is reachable', async () => {
  const dom = new JSDOM('<html><body></body></html>', {
    url: 'http://localhost:3000',
  })
  const window = dom.window
  for (const prop of [
    'window',
    'document',
    'HTMLElement',
    'HTMLInputElement',
    'HTMLFieldSetElement',
    'HTMLFormElement',
    'HTMLSelectElement',
    'HTMLTextAreaElement',
    'HTMLButtonElement',
    'Element',
    'Node',
    'MutationObserver',
    'Event',
    'CustomEvent',
    'getComputedStyle',
  ]) {
    Object.defineProperty(globalThis, prop, {
      value: prop === 'window' ? window : window[prop],
      configurable: true,
    })
  }
  const { createElement } = await import('react')
  const { render, fireEvent, cleanup } = await import('@testing-library/react')
  const { createAgent } = await import('@ui-sdk/react/agent')
  const { Login } = await import('../src/Login')
  try {
    const agent = createAgent()
    const view = render(createElement(Login, { after: async () => {} }))
    const form = view.getByRole('button', { name: 'Sign in' }).closest('form')!
    assert.equal(form.checkValidity(), false)
    assert.ok(view.getByLabelText('Email address'))
    assert.ok(view.getByLabelText('Password'))
    assert.match(JSON.stringify(agent.snapshot()), /Sign in/)
    fireEvent.click(
      view.getByRole('button', { name: 'First install? Set up workspace' }),
    )
    assert.ok(view.getByLabelText('Installation setup key'))
    assert.ok(view.getByRole('button', { name: 'Create owner account' }))
  } catch (error) {
    if (error instanceof AggregateError) throw error.errors[0]
    throw error
  } finally {
    cleanup()
    window.close()
  }
})
