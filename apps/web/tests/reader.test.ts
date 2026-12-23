import { test } from 'node:test'
import assert from 'node:assert/strict'

test('conversation titles drop reply and forward prefixes', async () => {
  const { threadSubject } = await import('../src/ui/data')
  assert.equal(threadSubject('Re: Q4 planning'), 'Q4 planning')
  assert.equal(threadSubject('RE: Fwd: re:  Q4 planning'), 'Q4 planning')
  assert.equal(threadSubject('Fw: AW: SV: Budget'), 'Budget')
  assert.equal(threadSubject('Re[2]: Budget'), 'Budget')
  // Words that only start like a prefix stay.
  assert.equal(threadSubject('Request: new laptop'), 'Request: new laptop')
  assert.equal(threadSubject('Revenue report'), 'Revenue report')
  assert.equal(threadSubject('Re:'), '')
})

test('relative times cover the past week only', async () => {
  const { relativeTime } = await import('../src/ui/data')
  const now = Date.UTC(2026, 10, 29, 12)
  assert.equal(relativeTime(now - 10_000, now), 'just now')
  assert.match(relativeTime(now - 5 * 60_000, now), /5 minutes ago/)
  assert.match(relativeTime(now - 3 * 3600_000, now), /3 hours ago/)
  assert.match(relativeTime(now - 2 * 86400_000, now), /2 days ago/)
  assert.equal(relativeTime(now - 10 * 86400_000, now), '')
})

test('file sizes read naturally', async () => {
  const { fileSize } = await import('../src/ui/data')
  assert.equal(fileSize(70), '70 B')
  assert.equal(fileSize(3400), '3 KB')
  assert.equal(fileSize(2.4 * 1024 * 1024), '2.4 MB')
})
