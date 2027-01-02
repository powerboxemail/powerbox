import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Settings } from '../src/server/access'
import { appsAvailable } from '../src/server/apps/enabled'
import selfHosted from '../src/self-hosted'

const env = (vars: Partial<Settings>) => vars as Settings

test('apps are off unless APPS is on, or the edition decides', async () => {
  assert.equal(await appsAvailable(env({})), false)
  assert.equal(await appsAvailable(env({ APPS: 'off' })), false)
  assert.equal(await appsAvailable(env({ APPS: 'true' })), false)
  assert.equal(await appsAvailable(env({ APPS: 'on' })), true)

  // An edition's rule wins over the variable, either way.
  const before = selfHosted.apps
  try {
    selfHosted.apps = { enabled: (e) => e.WORKSPACE_ID === 'studio' }
    assert.equal(await appsAvailable(env({ WORKSPACE_ID: 'studio' })), true)
    assert.equal(
      await appsAvailable(env({ WORKSPACE_ID: 'other', APPS: 'on' })),
      false,
    )
    selfHosted.apps = { enabled: async () => true }
    assert.equal(await appsAvailable(env({})), true)
  } finally {
    selfHosted.apps = before
  }
})
