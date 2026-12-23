import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Users } from 'lucide-react'
import clientEdition from '#edition/client'

test('an edition can add pages to Settings, beside powerbox’s own', async () => {
  clientEdition.settings = {
    heading: 'Workspace',
    sections: [
      {
        id: 'team',
        label: 'Team',
        hint: 'People and roles',
        Icon: Users,
        Page: () => null,
      },
    ],
  }
  const { sectionOf } = await import('../src/ui/settings-sections')
  assert.equal(sectionOf('/settings/team'), 'team')
  assert.equal(sectionOf('/settings'), 'general')
  assert.equal(sectionOf('/settings/domains/new'), 'domains')
  assert.equal(sectionOf('/settings/accounts/1'), 'domains')
  assert.equal(sectionOf('/settings/nothing'), null)
})
