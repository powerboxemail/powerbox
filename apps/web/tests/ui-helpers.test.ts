import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { openAtFirst, isNews } from '../src/ui/arrivals'
import { actionName, dayStart, deviceName } from '../src/ui/audit-names'
import { parseCsv } from '../src/ui/csv'
import {
  editTable,
  nextCell,
  settleStyles,
  tableHtml,
  typedList,
  typedUrl,
} from '../src/ui/editor-dom'

const message = (id: string, extra = {}) => ({
  id,
  unread: 0,
  outgoing: 0,
  folder: 'inbox',
  sent_by: null,
  ...extra,
})
const editor = (html: string) => {
  const { window } = new JSDOM(`<div id="e">${html}</div>`)
  return window.document.getElementById('e')!
}

test('a conversation opens on what’s unread and the newest message', () => {
  const items = [message('3'), message('2', { unread: 1 }), message('1')]
  assert.deepEqual([...openAtFirst(items as never)].sort(), ['2', '3'])
  assert.deepEqual([...openAtFirst([])], [])
})

test('a message you sent isn’t marked new, and a teammate’s is', () => {
  const me = 'me@acme.example'
  assert.equal(isNews(message('1') as never, me), true)
  const sent = { outgoing: 1, folder: 'sent' }
  assert.equal(isNews(message('1', sent) as never, me), false)
  assert.equal(
    isNews(message('1', { ...sent, sent_by: 'ME@acme.example' }) as never, me),
    false,
  )
  assert.equal(
    isNews(message('1', { ...sent, sent_by: 'sam@acme.example' }) as never, me),
    true,
  )
})

test('CSV reads quotes, line breaks, semicolons and a byte-order mark', () => {
  assert.deepEqual(parseCsv('\ufeffa,b\r\n"x, ""y""","two\nlines"\r\n').rows, [
    ['a', 'b'],
    ['x, "y"', 'two\nlines'],
  ])
  assert.deepEqual(parseCsv('a;b\n1,5;2').rows, [
    ['a', 'b'],
    ['1,5', '2'],
  ])
  const long = parseCsv('a,b\n'.repeat(20), 5)
  assert.equal(long.rows.length, 5)
  assert.equal(long.more, true)
  assert.deepEqual(parseCsv('"never closed'), {
    rows: [['never closed']],
    more: false,
  })
})

test('typing links addresses and starts lists', () => {
  assert.equal(
    typedUrl('see https://acme.example/a?b=1.'),
    'https://acme.example/a?b=1',
  )
  assert.equal(typedUrl('(www.acme.example)'), 'www.acme.example')
  assert.equal(typedUrl('https://localhost'), null)
  assert.equal(typedUrl('mail me at sam@acme.example'), null)
  assert.equal(typedList('- '), 'insertUnorderedList')
  assert.equal(typedList('1. '), 'insertOrderedList')
  assert.equal(typedList('2. '), null)
  assert.equal(typedList('well - '), null)
})

test('stand-in styles become the size asked for, or nothing', () => {
  const el = editor(
    '<span style="font-size:xxx-large;color:red">a</span><span style="color:rgb(1, 2, 3)">b</span><font size="7">c</font>',
  )
  settleStyles(el, '18px')
  assert.equal(
    el.innerHTML,
    '<span style="font-size: 18px; color: red;">a</span><span>b</span><font style="font-size: 18px;">c</font>',
  )
})

test('tables grow, shrink and go away', () => {
  const el = editor(tableHtml(2, 2, true))
  const table = () => el.querySelector('table')
  const size = () => [...table()!.rows].map((r) => r.cells.length)
  assert.equal(table()!.rows[0]!.cells[0]!.tagName, 'TH')
  const cell = () => table()!.rows[0]!.cells[0]!
  assert.equal(editTable(cell(), 'row-below')!.tagName, 'TD')
  assert.deepEqual(size(), [2, 2, 2])
  editTable(cell(), 'column-right')
  assert.deepEqual(size(), [3, 3, 3])
  assert.equal(
    nextCell(table()!.rows[0]!.cells[2]!, false),
    table()!.rows[1]!.cells[0],
  )
  assert.equal(nextCell(cell(), true), null)
  for (let i = 0; i < 2; i++) assert.ok(editTable(cell(), 'delete-column'))
  for (let i = 0; i < 2; i++) assert.ok(editTable(cell(), 'delete-row'))
  assert.deepEqual(size(), [1])
  // The last row takes the table with it.
  assert.equal(editTable(cell(), 'delete-row'), null)
  assert.equal(table(), null)
})

test('the audit log puts actions, devices and days in words', () => {
  assert.equal(actionName('mail.send'), 'Sent a message')
  assert.equal(actionName('mcp:read_thread'), 'MCP: Read thread')
  assert.equal(actionName('api.action:archive'), 'API: Archive')
  assert.equal(actionName('something.new'), 'Something new')
  assert.equal(
    deviceName(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Version/26.0 Mobile/15E148 Safari/604.1',
    ),
    'Safari on iOS',
  )
  assert.equal(deviceName('curl/8.7.1'), 'curl/8.7.1')
  assert.equal(deviceName(null), null)
  assert.equal(dayStart('2026-12-31', 1), new Date(2027, 0, 1).getTime())
  assert.equal(dayStart(''), undefined)
})
