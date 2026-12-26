import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { Users } from 'lucide-react'
import { createElement as h } from 'react'
import clientEdition from '#edition/client'
import type { Session } from '../src/model'

const session = (admin: boolean): Session => ({
  email: 'owner@example.com',
  admin,
  send: true,
  addresses: ['hi@acme.example'],
  identities: [{ address: 'hi@acme.example', name: 'Acme' }] as never,
  domains: [],
  accounts: [],
  cloudflare: false,
  mainAccount: true,
})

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
  window.scrollTo = () => {}
  window.Element.prototype.getAnimations = () => []
  window.Element.prototype.checkVisibility = () => true
  window.Element.prototype.scrollIntoView = () => {}
  return window
}

test('quick actions open from the button and the keyboard, and run what is chosen', async (t) => {
  const window = setupDom()
  clientEdition.settings = {
    heading: 'Workspace',
    sections: [
      {
        id: 'team',
        label: 'Team',
        hint: 'Members and roles',
        keywords: ['colleagues'],
        Icon: Users,
        Page: () => null,
      },
    ],
  }
  const { render, cleanup, waitFor, screen, fireEvent, act } =
    await import('@testing-library/react')
  const {
    RouterContextProvider,
    createMemoryHistory,
    createRootRoute,
    createRouter,
  } = await import('@tanstack/react-router')
  const { AppHotkeys } = await import('../src/ui/hotkeys')
  const { QuickActions, QuickActionsBar } =
    await import('../src/ui/quick-actions')
  const { RichEditor } = await import('../src/ui/editor')
  t.after(() => {
    cleanup()
    delete clientEdition.settings
    window.close()
  })

  // Node gets TanStack Router's server build, which can't mount routes in a
  // page, so the parts get a router without any.
  const show = (admin: boolean) => {
    const router = createRouter({
      routeTree: createRootRoute(),
      history: createMemoryHistory({ initialEntries: ['/'] }),
    })
    const opened: unknown[] = []
    router.navigate = (async (to: { to: string; params: unknown }) => {
      opened.push([to.to, to.params])
    }) as never
    const page = h(
      AppHotkeys,
      null,
      h(QuickActions, { rail: false }),
      h(QuickActionsBar, { session: session(admin) }),
      h(RichEditor, { initial: '', onChange() {} }),
    )
    render(h(RouterContextProvider, { router, children: page } as never))
    return opened
  }
  const press = (target: Element, key: string) =>
    act(() => {
      fireEvent.keyDown(target, {
        key,
        code: 'Key' + key.toUpperCase(),
        ctrlKey: true,
      })
      fireEvent.keyUp(target, {
        key,
        code: 'Key' + key.toUpperCase(),
        ctrlKey: true,
      })
    })
  const search = () =>
    document.querySelector<HTMLInputElement>('[data-slot="command-input"]')
  const options = () =>
    [...document.querySelectorAll('[data-slot="command-item-text"]')]
      .filter((e) => !e.closest('[hidden]'))
      .map((e) => e.textContent)

  const opened = show(true)
  const button = await screen.findByRole('button', { name: /^Quick actions/ })
  assert.equal(button.getAttribute('aria-expanded'), 'false')

  // Typing the moment the box appears: opening must not clear it afterwards.
  const typed = new window.MutationObserver(() => {
    if (!search()) return
    typed.disconnect()
    fireEvent.change(search()!, { target: { value: 'audit' } })
  })
  typed.observe(document.body, { childList: true, subtree: true })
  fireEvent.click(button)
  await waitFor(() => assert.deepEqual(options(), ['Audit log']))
  await act(async () => fireEvent.change(search()!, { target: { value: '' } }))
  assert.equal(button.getAttribute('aria-expanded'), 'true')
  for (const name of ['New message', 'Inbox', 'Team', 'Audit log'])
    assert.ok(options().includes(name), name)
  assert.ok(!options().includes('Apps'), 'apps are off')

  // An edition's page is found by its own keywords, and opens in Settings.
  await act(async () =>
    fireEvent.change(search()!, { target: { value: 'colleagues' } }),
  )
  await waitFor(() => assert.deepEqual(options(), ['Team']))
  await act(async () => fireEvent.keyDown(search()!, { key: 'Enter' }))
  await waitFor(() =>
    assert.deepEqual(opened, [['/settings/$section', { section: 'team' }]]),
  )
  await waitFor(() =>
    assert.equal(button.getAttribute('aria-expanded'), 'false'),
  )

  await press(document.body, 'k')
  assert.equal(button.getAttribute('aria-expanded'), 'true')
  await press(document.body, 'k')
  assert.equal(button.getAttribute('aria-expanded'), 'false')

  // In a message, the same keys add a link.
  const editor = document.querySelector('[contenteditable="true"]')!
  await press(editor, 'k')
  assert.equal(button.getAttribute('aria-expanded'), 'false')

  cleanup()
  show(false)
  await act(async () =>
    fireEvent.click(screen.getByRole('button', { name: /^Quick actions/ })),
  )
  await waitFor(() => assert.ok(options().includes('General')))
  assert.ok(!options().includes('Audit log'), 'only admins see the audit log')
})
