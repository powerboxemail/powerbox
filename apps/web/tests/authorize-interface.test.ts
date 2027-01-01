import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { createElement as h } from 'react'

function setupDom() {
  const { window } = new JSDOM('', {
    url: 'https://powerbox.example/authorize',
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
  return window
}

test('AuthorizeDevice validates redirect URIs and completes PKCE loopback approval via createAgent', async (t) => {
  const window = setupDom()
  const { render, cleanup, waitFor } = await import('@testing-library/react')
  const { createAgent } = await import('@ui-sdk/react/agent')
  const { AuthorizeDevice, isAllowedRedirect } = await import('../src/ui/authorize')
  const agent = createAgent()
  t.after(() => {
    cleanup()
    window.close()
  })

  assert.equal(isAllowedRedirect('http://127.0.0.1:41234/callback'), true)
  assert.equal(isAllowedRedirect('powerbox://auth'), true)
  assert.equal(isAllowedRedirect('urn:ietf:wg:oauth:2.0:oob'), true)
  assert.equal(isAllowedRedirect('https://evil.example/steal'), false)

  const requests: unknown[] = []
  const redirects: string[] = []
  const challenge = 'a'.repeat(43)

  render(
    h(AuthorizeDevice, {
      email: 'alex@acme.dev',
      params: {
        clientId: 'powerbox-macos',
        deviceName: "Alex's Mac",
        redirectUri: 'http://127.0.0.1:51234/callback',
        codeChallenge: challenge,
        state: 'csrf-123',
      },
      approveRequest: async (body) => {
        requests.push(body)
        return { code: 'pbc_approved_1', expiresAt: Date.now() + 60_000 }
      },
      onRedirect: (u) => redirects.push(u),
    }),
  )

  for (const entry of agent
    .snapshot()
    .filter(({ offPage, component }) => !offPage && component !== 'more')) {
    assert.ok(entry.label, entry.component)
  }

  const res = await agent.act({
    steps: [{ ref: 'Approve device', action: 'press' }],
  })
  assert.ok(res.ok, res.error?.message)
  await waitFor(() => assert.equal(redirects.length, 1))
  assert.equal(
    redirects[0],
    'http://127.0.0.1:51234/callback?code=pbc_approved_1&state=csrf-123',
  )
  assert.equal(requests.length, 1)
})

test('AuthorizeDevice supports dynamically registered HTTPS MCP OAuth clients', async (t) => {
  const window = setupDom()
  const { render, cleanup, waitFor } = await import('@testing-library/react')
  const { createAgent } = await import('@ui-sdk/react/agent')
  const { AuthorizeDevice } = await import('../src/ui/authorize')
  const agent = createAgent()
  t.after(() => {
    cleanup()
    window.close()
  })

  const redirects: string[] = []
  render(
    h(AuthorizeDevice, {
      email: 'alex@acme.dev',
      params: {
        clientId: 'pbo_claude_client',
        deviceName: '',
        redirectUri: 'https://claude.ai/api/mcp/auth_callback',
        codeChallenge: 'b'.repeat(43),
        state: 'mcp-xyz',
        scope: 'mcp',
      },
      lookupClient: async () => ({
        clientId: 'pbo_claude_client',
        clientName: 'Claude',
        redirectUris: ['https://claude.ai/api/mcp/auth_callback'],
      }),
      approveRequest: async () => ({
        code: 'pbc_mcp_code',
        expiresAt: Date.now() + 60_000,
      }),
      onRedirect: (u) => redirects.push(u),
    }),
  )

  await waitFor(() =>
    assert.ok(window.document.body.textContent?.includes('Approve MCP client')),
  )
  const res = await agent.act({
    steps: [{ ref: 'Approve MCP client', action: 'press' }],
  })
  assert.ok(res.ok, res.error?.message)
  await waitFor(() =>
    assert.equal(
      redirects[0],
      'https://claude.ai/api/mcp/auth_callback?code=pbc_mcp_code&state=mcp-xyz',
    ),
  )
})
