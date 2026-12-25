import assert from 'node:assert/strict'
import { test } from 'node:test'
import { inScope, oneAddress, toggleScope } from '../src/inbox-scope'
import { unreadIn } from '../src/ui/counts'
import { scopeLabel } from '../src/ui/data'

const kite = '@kite.example'
const hello = 'hello@kite.example'
const maya = 'maya@kite.example'
const shop = 'hi@shop.example'
const groups = [
  { domain: 'kite.example', addresses: [hello, maya] },
  { domain: 'shop.example', addresses: [shop] },
]

test('ticking builds up a mix of inboxes, and unticking the last shows all', () => {
  assert.equal(toggleScope(undefined, maya, groups), maya)
  assert.equal(
    toggleScope(maya, '@shop.example', groups),
    maya + ',@shop.example',
  )
  assert.equal(toggleScope(maya, maya, groups), undefined)
  // The menu's order, whichever was ticked first.
  assert.equal(
    toggleScope('@shop.example', maya, groups),
    maya + ',@shop.example',
  )
})

test('a domain stands for all its addresses', () => {
  assert.equal(toggleScope(maya, kite, groups), kite)
  assert.equal(toggleScope(maya, hello, groups), kite)
  assert.equal(toggleScope(kite, hello, groups), maya)
  assert.equal(toggleScope(kite, kite, groups), undefined)
  // An address the menu doesn't list stays as it was.
  assert.equal(
    toggleScope('old@gone.example', maya, groups),
    maya + ',old@gone.example',
  )
})

test('counts, labels and the From address follow the choice', () => {
  const counts = {
    inbox: 52,
    outbox: 0,
    drafts: 0,
    byAddress: { [hello]: 39, [maya]: 10, [shop]: 3 },
  }
  assert.equal(unreadIn(counts), 52)
  assert.equal(unreadIn(counts, kite), 49)
  assert.equal(unreadIn(counts, `${maya},${shop}`), 13)
  assert.equal(unreadIn(counts, `${maya},${kite}`), 49, 'never counted twice')
  assert.ok(inScope(undefined, hello) && !inScope(maya, hello))
  assert.equal(scopeLabel(), 'All inboxes')
  assert.equal(scopeLabel(kite), 'kite.example')
  assert.equal(scopeLabel(`${maya},${shop}`), '2 inboxes')
  assert.equal(oneAddress(maya), maya)
  assert.equal(oneAddress(kite), undefined)
  assert.equal(oneAddress(`${maya},${shop}`), undefined)
})
