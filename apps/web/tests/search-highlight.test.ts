import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { findRanges, searchPattern } from '../src/ui/search-highlight'

/** What a search marks in a message. */
function marks(query: string, html: string) {
  const pattern = searchPattern(query)
  if (!pattern) return null
  const { document } = new JSDOM('<body>' + html).window
  return findRanges(document.body, pattern, 'style,details').map(String)
}

test('a search marks the words it matched in a message', () => {
  const html = '<p>Open meeting notes. Reopen the <b>MEETINGS</b> page.</p>'
  // From the start of a word, to its end, in any case.
  assert.deepEqual(marks('open meet', html), ['Open', 'meeting', 'MEETINGS'])
  assert.deepEqual(marks('"open meeting"', html), ['Open meeting'])
  assert.deepEqual(marks('"meet"', html), [], 'quoted words match whole')
  assert.deepEqual(marks('body:notes', html), ['notes'])
  // With or without accents.
  assert.deepEqual(marks('cafe', '<p>Café, CAFÉS</p>'), ['Café', 'CAFÉS'])
  assert.deepEqual(marks('résumé', '<p>my resume</p>'), ['resume'])
  // Punctuation inside a word is a phrase, as in the index.
  assert.deepEqual(marks('q4-plan', '<p>The Q4 planning</p>'), ['Q4 planning'])
  assert.deepEqual(marks('c++ (x', '<p>C++ x</p>'), ['C', 'x'])
})

test('matches cross inline markup but not separate blocks', () => {
  assert.deepEqual(marks('meeting', '<p>mee<b>ti</b>ng</p>'), ['meeting'])
  assert.deepEqual(marks('bar', '<td>foo</td><div>foo</div><div>bar</div>'), [
    'bar',
  ])
  assert.deepEqual(marks('two', 'one<br>two'), ['two'])
  assert.deepEqual(
    marks('red', '<style>.red{color:red}</style><details>red</details>red'),
    ['red'],
  )
})

test('filters, left-out words and empty searches mark nothing', () => {
  for (const query of [
    '',
    '   ',
    '-meeting',
    'from:ana subject:"open meeting"',
    'is:unread in:all newer_than:7d',
    '"',
    '***',
  ])
    assert.equal(searchPattern(query), null, query)
  assert.deepEqual(marks('from:open meeting -notes', '<p>open meeting notes'), [
    'meeting',
  ])
})
