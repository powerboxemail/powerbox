import assert from 'node:assert/strict'
import { test } from 'node:test'
import { recipientSuggestions } from '../src/ui/developers'
import { recipientMatches } from '../src/ui/recipient-input'
import { choose, matching } from '../src/ui/suggest-input'

const values = (items: { value: string }[]) => items.map((i) => i.value)

test('suggestions follow the part being typed, best matches first', () => {
  const all = [
    { value: 'team@acme.dev', note: 'Support' },
    { value: 'support@acme.dev' },
    { value: 'ceo@acme.dev' },
  ]
  assert.deepEqual(values(matching(all, 'supp', true)), [
    'support@acme.dev',
    'team@acme.dev',
  ])
  // One already in the list isn't offered again.
  assert.deepEqual(values(matching(all, 'Support@acme.dev, ', true)), [
    'team@acme.dev',
    'ceo@acme.dev',
  ])
  assert.deepEqual(matching(all, 'someone@else.dev', true), [])
  // A single value that's already a suggestion offers the others.
  const limits = [{ value: '10' }, { value: '50' }]
  assert.deepEqual(values(matching(limits, '50')), ['10'])

  assert.equal(choose('sup', 'support@acme.dev', true), 'support@acme.dev, ')
  assert.equal(
    choose('ceo@acme.dev,sup', 'support@acme.dev', true),
    'ceo@acme.dev, support@acme.dev, ',
  )
  assert.equal(choose('5', '50'), '50')
})

test('recipient suggestions name companies, never a whole public mail service', () => {
  const contact = (email: string) => ({ email, name: null })
  const found = values(
    recipientSuggestions(
      ['a@gmail.com', 'b@yahoo.co.uk', 'c@mail.partner.dev', 'd@acme.dev'].map(
        contact,
      ),
      ['acme.dev'],
    ),
  )
  assert.deepEqual(found, [
    '@acme.dev',
    '@mail.partner.dev',
    'a@gmail.com',
    'b@yahoo.co.uk',
    'c@mail.partner.dev',
    'd@acme.dev',
  ])
})

test('a draft offers people by name or address, and never swaps a whole address for a similar one', () => {
  const people = [
    { value: 'joann@acme.dev', note: 'Jo Ann Reyes' },
    { value: 'ann@acme.dev.uk' },
    { value: 'mail@reyes.dev', note: 'Marta Reyes' },
  ]
  const offered = (text: string) => values(recipientMatches(people, text))
  assert.deepEqual(offered(''), [], 'nothing before typing')
  assert.deepEqual(offered('joann@acme.dev, '), [], 'or after choosing')
  assert.deepEqual(offered('reyes'), ['joann@acme.dev', 'mail@reyes.dev'])
  assert.deepEqual(offered('ann'), ['ann@acme.dev.uk', 'joann@acme.dev'])
  assert.deepEqual(offered('ann@acme'), ['ann@acme.dev.uk'])
  assert.deepEqual(offered('ann@acme.dev'), [])
  assert.deepEqual(offered('joann@acme.dev'), [])
  assert.deepEqual(offered('joann@acme.dev, mar'), ['mail@reyes.dev'])
})
