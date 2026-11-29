import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'

test('sign-in, setup and recovery forms are named and separate', async () => {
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
  const { Login, Setup, ResetPassword } = await import('../src/Login')
  try {
    const agent = createAgent()
    const view = render(createElement(Login, { after: async () => {} }))
    const form = view.getByRole('button', { name: 'Sign in' }).closest('form')!
    assert.equal(form.checkValidity(), false)
    assert.ok(view.getByLabelText('Email address'))
    assert.ok(view.getByLabelText('Password'))
    assert.match(JSON.stringify(agent.snapshot()), /Sign in/)
    // Setup lives at /setup, not behind a link on the sign-in page.
    assert.equal(view.queryByText(/set up/i), null)
    assert.equal(
      view.getByRole('link', { name: 'Forgot password?' }).getAttribute('href'),
      '/reset-password',
    )
    cleanup()

    // With no answer from the server, setup shows its form; the server
    // refuses a second owner either way.
    const setup = render(createElement(Setup, { after: async () => {} }))
    assert.ok(await setup.findByLabelText('Installation setup key'))
    assert.ok(setup.getByRole('button', { name: 'Create owner account' }))
    cleanup()

    const reset = render(createElement(ResetPassword))
    assert.ok(reset.getByLabelText('Owner email'))
    assert.ok(reset.getByLabelText('Installation setup key'))
    assert.ok(reset.getByLabelText('New password'))
    assert.ok(reset.getByLabelText('Confirm new password'))
    fireEvent.click(reset.getByRole('button', { name: 'Reset password' }))
    // Native validation stops an empty form before it reaches the server.
    assert.equal(
      reset
        .getByRole('button', { name: 'Reset password' })
        .closest('form')!
        .checkValidity(),
      false,
    )
  } catch (error) {
    if (error instanceof AggregateError) throw error.errors[0]
    throw error
  } finally {
    cleanup()
    window.close()
  }
})
