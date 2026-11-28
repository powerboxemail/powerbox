import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'

test('mail menus offer what fits the folder, and dialogs answer blocks and snoozes', async () => {
  const dom = new JSDOM('<html><body></body></html>', { url: 'http://localhost:3000', pretendToBeVisual: true })
  const window = dom.window
  const names = new Set([
    'window',
    'document',
    'navigator',
    'getComputedStyle',
    'requestAnimationFrame',
    'cancelAnimationFrame',
    ...Object.getOwnPropertyNames(window).filter((n) =>
      /^(HTML|SVG)\w*Element$|Event$|^(Element|Node|Text|MutationObserver|DOMRect|NodeFilter|Range|Selection|DocumentFragment|AbortController|AbortSignal|EventTarget)$/.test(n),
    ),
  ])
  for (const prop of names)
    Object.defineProperty(globalThis, prop, {
      value: prop === 'window' ? window : (window as unknown as Record<string, unknown>)[prop],
      configurable: true,
    })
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
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (url: string) =>
    new Response(JSON.stringify(String(url).includes('labels') ? { items: ['Receipts'] } : {}), {
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = false

  const { createElement: h } = await import('react')
  const { render, cleanup, fireEvent, waitFor } = await import('@testing-library/react')
  const { Menu, MenuContent, MenuTrigger } = await import('@ui-sdk/react/menu')
  const { MailMenuItems, MailDialogs, askBlock, askSnooze, askDelete, rowsSubject, messageSubject, snoozeChoices, leavesFolder } =
    await import('../src/ui/mail-actions')

  const row = {
    id: 'm1',
    address: 'hello@example.com',
    folder: 'inbox',
    sender: 'ana@client.example',
    sender_name: 'Ana',
    recipient: 'hello@example.com',
    subject: 'Plans',
    body: 'Hi',
    created_at: Date.now(),
    unread: 1,
    starred: 0,
    delivery: 'received',
    thread_id: 't1',
    reply_to: null,
    attachments: '[]',
    count: 2,
    people: ['Ana', ''],
    files: 0,
    labels: ['Receipts'],
    muted: false,
  }
  const items = (subject: ReturnType<typeof rowsSubject>) => {
    const view = render(
      h(Menu, { defaultOpen: true }, h(MenuTrigger, null, 'Open'), h(MenuContent, null, h(MailMenuItems, { subject }))),
    )
    const texts = view.getAllByRole('menuitem').map((el) => el.textContent?.trim())
    view.unmount()
    return texts
  }
  try {
    const inbox = items(rowsSubject([row], 'inbox'))
    for (const name of ['Reply', 'Reply all', 'Forward', 'Mark as read', 'Star', 'Archive', 'Snooze', 'Mute', 'Label as', 'Report spam', 'Block Ana…', 'Print', 'Move to Trash'])
      assert.ok(inbox.includes(name), name + ' in ' + JSON.stringify(inbox))
    assert.ok(!inbox.includes('Delete forever'))

    const trash = items(rowsSubject([{ ...row, folder: 'trash' }], 'trash'))
    assert.ok(trash.includes('Restore') && trash.includes('Delete forever'))
    assert.ok(!trash.includes('Move to Trash') && !trash.includes('Report spam') && !trash.includes('Mute'))

    const spam = items(rowsSubject([{ ...row, folder: 'quarantine' }], 'quarantine'))
    assert.ok(spam.includes('Not spam') && !spam.includes('Report spam'))

    // Several rows: no reply, no single sender to block.
    const many = items(rowsSubject([row, { ...row, id: 'm2', thread_id: 't2', muted: true }], 'inbox'))
    assert.ok(!many.includes('Reply') && !many.some((t) => t?.startsWith('Block')))
    assert.ok(many.includes('Mute'), 'not every conversation is muted')

    // One message in a conversation: no archive or snooze; view source; blocked sender.
    const message = items(
      messageSubject({ ...row, unread: 0, outgoing: false, blocked: true } as never, 't1', true),
    )
    assert.ok(message.includes('Mark as unread') && message.includes('View source'))
    assert.ok(message.includes('Unblock Ana') && message.includes('Delete this message'))
    assert.ok(!message.includes('Archive') && !message.includes('Snooze') && !message.includes('Unmute'))

    // Snooze times are in the future and in order.
    const choices = snoozeChoices(new Date(2026, 10, 30, 9, 0)) // a Monday morning
    assert.deepEqual(choices.map((c) => c.label), ['Later today', 'Tomorrow', 'This weekend', 'Next week'])
    assert.equal(new Date(choices[2].until).getDay(), 6)
    assert.equal(new Date(choices[3].until).getDay(), 1)
    assert.ok(choices.every((c, i) => i === 0 || c.until > choices[i - 1].until))
    assert.deepEqual(snoozeChoices(new Date(2026, 11, 5, 20, 0)).map((c) => c.label), ['Tomorrow', 'Next week'])
    assert.equal(leavesFolder('archive', 'inbox'), true)
    assert.equal(leavesFolder('star', 'inbox'), false)

    // Dialogs: block a whole domain, keep their old mail.
    const dialogs = render(h(MailDialogs))
    const blocked = askBlock({ email: 'Ana@Client.example', name: 'Ana' })
    await waitFor(() => dialogs.getByRole('dialog'))
    assert.ok(dialogs.getByText('Block Ana?'))
    fireEvent.click(dialogs.getByRole('radio', { name: 'All of client.example' }))
    fireEvent.click(dialogs.getByRole('checkbox', { name: /Also move their mail/ }))
    fireEvent.click(dialogs.getByRole('button', { name: 'Block' }))
    assert.deepEqual(await blocked, { pattern: '@client.example', existing: false })

    // A snooze dialog answers a time; asking again cancels the first.
    const first = askSnooze()
    await waitFor(() => dialogs.getByLabelText('Date and time'))
    const second = askSnooze()
    assert.equal(await first, null)
    fireEvent.click(await waitFor(() => dialogs.getByRole('button', { name: 'Snooze' })))
    const until = await second
    assert.ok(until && until > Date.now())

    const sure = askDelete('this conversation')
    await waitFor(() => dialogs.getByText('Delete this conversation forever?'))
    fireEvent.click(dialogs.getByRole('button', { name: 'Delete forever' }))
    assert.equal(await sure, true)
  } catch (error) {
    if (error instanceof AggregateError) throw error.errors[0]
    throw error
  } finally {
    cleanup()
    globalThis.fetch = realFetch
    window.close()
  }
})
