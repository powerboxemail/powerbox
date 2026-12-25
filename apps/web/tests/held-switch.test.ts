import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { createElement as h } from 'react'

function setupDom() {
  const { window } = new JSDOM('', {
    url: 'https://mail.example/mail/quarantine',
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
  return window
}

test('the sidebar has one entry for Quarantine and Trash, which stay folders of their own', async () => {
  const { folders, isFolder, sidebarFolders } = await import('../src/ui/data')
  const names = sidebarFolders.map((f) => f.name as string)
  assert.equal(names.at(-1), 'Quarantine & Trash')
  assert.ok(!names.includes('Quarantine') && !names.includes('Trash'))
  assert.equal(names.length, folders.length - 1)
  assert.ok(isFolder('quarantine') && isFolder('trash'))
})

test('the switch opens the other folder, and keeps the inbox and the search', async (t) => {
  const window = setupDom()
  const { render, cleanup, screen, fireEvent } =
    await import('@testing-library/react')
  const {
    RouterContextProvider,
    createMemoryHistory,
    createRootRoute,
    createRouter,
  } = await import('@tanstack/react-router')
  const { setCounts } = await import('../src/ui/counts')
  const { HeldSwitch } = await import('../src/ui/held-switch')
  t.after(() => {
    cleanup()
    window.close()
  })
  setCounts({ inbox: 0, outbox: 0, drafts: 0, quarantine: 11, byAddress: {} })
  const router = createRouter({
    routeTree: createRootRoute(),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  const opened: { params: unknown; search: unknown }[] = []
  router.navigate = (async (to: { params: unknown; search: unknown }) => {
    opened.push({ params: to.params, search: to.search })
  }) as never
  render(
    h(RouterContextProvider, {
      router,
      children: h(HeldSwitch, {
        folder: 'quarantine',
        scope: '@acme.example',
        query: 'invoice',
      }),
    } as never),
  )
  assert.ok(screen.getByRole('radiogroup', { name: 'Show' }))
  const chosen = screen.getByRole('radio', { name: /Quarantine/ })
  assert.equal(chosen.getAttribute('aria-checked'), 'true')
  assert.match(chosen.textContent ?? '', /11/)
  fireEvent.click(screen.getByRole('radio', { name: 'Trash' }))
  assert.deepEqual(opened, [
    {
      params: { folder: 'trash' },
      search: { in: '@acme.example', q: 'invoice' },
    },
  ])
})
