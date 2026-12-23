import assert from 'node:assert/strict'
import { test } from 'node:test'
import { previewKind } from '../src/preview-kind'
import { Problem } from '../src/server/access'
import { preview, sniff } from '../src/server/preview'

const text = (s: string) => new TextEncoder().encode(s)
const PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0,
])
const open = (name: string, bytes: Uint8Array, type = '', range?: string) =>
  preview({ name, type, bytes }, range)
const refused = (name: string, bytes: Uint8Array, type = '') =>
  assert.throws(
    () => open(name, bytes, type),
    (e) => e instanceof Problem && e.status === 415,
    name,
  )

test('only files that can’t run code are previewed, by name before type', () => {
  assert.equal(previewKind('photo.JPG'), 'image')
  assert.equal(previewKind('report.pdf', 'application/octet-stream'), 'pdf')
  assert.equal(previewKind('page.html', 'text/html'), 'text')
  assert.equal(previewKind('setup.exe', 'image/png'), null)
  assert.equal(previewKind('invoice.pdf.exe', 'application/pdf'), null)
  assert.equal(previewKind('Attachment 1', 'application/pdf'), 'pdf')
  assert.equal(previewKind('doc.docx'), null)
  assert.equal(previewKind(''), null)
})

test('previews are sandboxed, and typed by their content', async () => {
  const res = open('photo.jpg', PNG, 'text/html')
  assert.equal(res.headers.get('content-type'), 'image/png')
  assert.match(
    res.headers.get('content-security-policy')!,
    /default-src 'none'.*sandbox/,
  )
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(res.headers.get('cross-origin-resource-policy'), 'same-origin')
  const page = open(
    'login.html',
    text('<script>alert(1)</script>'),
    'text/html',
  )
  assert.equal(page.headers.get('content-type'), 'text/plain; charset=utf-8')
  const svg = open(
    'logo.svg',
    text('<svg xmlns="http://www.w3.org/2000/svg"/>'),
  )
  assert.equal(svg.headers.get('content-type'), 'image/svg+xml')
})

test('a file that isn’t what its name says is refused', () => {
  refused('photo.png', text('<html><script>alert(1)</script></html>'))
  refused('photo.png', text('%PDF-1.7'))
  refused('report.pdf', text('<html></html>'))
  refused('notes.txt', Uint8Array.from([0x4d, 0x5a, 0x90, 0, 3, 0]))
  refused('song.mp3', PNG)
  refused('setup.exe', PNG)
  refused('empty.png', new Uint8Array())
})

test('text is decoded and long text is cut between characters', async () => {
  assert.equal(
    await open('a.txt', Uint8Array.from([0x63, 0x61, 0x66, 0xe9])).text(),
    'café',
  )
  assert.equal(
    await open('a.txt', Uint8Array.from([0xff, 0xfe, 0x68, 0, 0x69, 0])).text(),
    'hi',
  )
  assert.equal(await open('empty.txt', new Uint8Array()).text(), '')
  const long = open('a.txt', text('a' + 'é'.repeat(1024 * 1024)))
  assert.equal(long.headers.get('x-preview-truncated'), '1')
  assert.ok(!(await long.text()).includes('\ufffd'))
})

test('sound and video answer byte ranges', async () => {
  const mp4 = new Uint8Array(100)
  mp4.set(text('ftypisom'), 4)
  assert.equal(sniff(mp4), 'video/mp4')
  const all = open('clip.mp4', mp4)
  assert.equal(all.status, 200)
  assert.equal(all.headers.get('accept-ranges'), 'bytes')
  const range = async (value: string) => {
    const res = open('clip.mp4', mp4, '', value)
    return [
      res.status,
      res.headers.get('content-range'),
      (await res.arrayBuffer()).byteLength,
    ]
  }
  assert.deepEqual(await range('bytes=0-1'), [206, 'bytes 0-1/100', 2])
  assert.deepEqual(await range('bytes=90-'), [206, 'bytes 90-99/100', 10])
  assert.deepEqual(await range('bytes=-5'), [206, 'bytes 95-99/100', 5])
  assert.deepEqual(await range('bytes=90-500'), [206, 'bytes 90-99/100', 10])
  assert.deepEqual(await range('bytes=100-'), [416, 'bytes */100', 0])
})
