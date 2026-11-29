import { test } from 'node:test'
import assert from 'node:assert/strict'

test('after signing in, only pages in Powerbox are a destination', async () => {
  const { safeNext } = await import('../src/routes/login')
  assert.equal(safeNext('/settings/mail'), '/settings/mail')
  assert.equal(safeNext('/mail/inbox/abc?x=1'), '/mail/inbox/abc?x=1')
  for (const bad of [
    'https://evil.example',
    '//evil.example/x',
    '/\\evil.example',
    'javascript:alert(1)',
    '/login?next=/x',
    '',
    undefined,
    42,
  ])
    assert.equal(safeNext(bad), undefined, `allowed ${String(bad)}`)
})
