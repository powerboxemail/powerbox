import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AppEvent, RuntimeExtension } from '@powerbox/powerapps'
import { handle } from '@powerbox/powerapps/runtime'
import { runtime } from '@powerbox/powerapps/bundle'
import { invoke } from '../src/server/apps/runner'
import {
  allPermissions,
  allTemplates,
  editionRuntime,
  fnv,
  runtimeTag,
} from '../src/server/apps/extensions'
import { appRow, parseManifest, specOf } from '../src/server/apps/store'
import { call, setup } from './apps-harness'

const app = (extra: Record<string, unknown> = {}) => ({
  manifest: {
    id: 'screens',
    name: 'Screens',
    events: ['command'],
    permissions: [],
  },
  async onCommand() {
    return []
  },
  async onView(input: { id: string }, pb: Record<string, unknown>) {
    return [
      { type: 'page', title: `View ${input.id}`, tag: pb.tag },
      { type: 'label', label: 'Seen' },
    ]
  },
  ...extra,
})

const base = {
  app: {
    id: 'screens',
    name: 'Screens',
    mode: 'autopilot',
    settings: {},
    addresses: ['*'],
  },
  now: 1,
  timezone: 'UTC',
} as const
const edition = (name: string, input: unknown = {}) =>
  ({ ...base, type: 'edition', name, input }) as AppEvent

const extension: RuntimeExtension = {
  handlers: { view: 'onView' },
  extend(pb) {
    pb.tag = 'extended'
  },
  result(value) {
    const list = Array.isArray(value) ? value : [value]
    return {
      output: list.find((v) => v?.type === 'page'),
      effects: list.filter((v) => v?.type !== 'page'),
    }
  },
}

test('the runtime hands edition events to the edition’s handlers, and only to those', async () => {
  const host = {} as never
  // Without an extension an edition event does nothing.
  assert.deepEqual(await handle(app(), edition('view', { id: 'a' }), host), {
    effects: [],
    logs: [],
  })
  const out = await handle(app(), edition('view', { id: 'a' }), host, extension)
  assert.deepEqual(out.output, {
    type: 'page',
    title: 'View a',
    tag: 'extended',
  })
  assert.deepEqual(out.effects, [{ type: 'label', label: 'Seen' }])
  // A name the extension doesn't map can't reach other exports, even inherited ones.
  for (const name of [
    'onCommand',
    'command',
    'constructor',
    'toString',
    '__proto__',
  ])
    assert.deepEqual(await handle(app(), edition(name), host, extension), {
      effects: [],
      logs: [],
    })
  // Errors are caught like any handler's.
  const failing = await handle(
    app({ onView: () => Promise.reject(new Error('broken view')) }),
    edition('view'),
    host,
    extension,
  )
  assert.equal(failing.error, 'broken view')
  // An extension that throws while extending pb fails the run, not the Worker.
  const bad = await handle(
    app(),
    { ...base, type: 'command', command: { id: 'x', mail: null } } as AppEvent,
    host,
    {
      extend() {
        throw new Error('extension broke')
      },
    },
  )
  assert.equal(bad.error, 'extension broke')
  // Inspecting lists the edition handlers an app exports.
  const inspected = await handle(
    app(),
    { ...base, type: 'inspect' } as AppEvent,
    host,
    extension,
  )
  assert.deepEqual(inspected.handlers, ['onCommand', 'onView'])
  // The default edition.js module adds nothing.
  assert.match(runtime['edition.js'], /export default \{\}/)
  assert.match(runtime['main.js'], /import extension from '\.\/edition\.js'/)
})

test('this edition adds no permissions, templates or runtime, and refuses contributions', () => {
  assert.equal(editionRuntime(), runtime['edition.js'])
  assert.match(runtimeTag(), /^[0-9a-f]{12}$/)
  assert.equal(fnv('a'), fnv('a'))
  assert.notEqual(fnv('a'), fnv('b'))
  assert.equal(allPermissions().length, 12)
  assert.equal(allTemplates().length, 10)
  assert.throws(
    () =>
      parseManifest({
        id: 'ui',
        name: 'UI',
        events: ['command'],
        commands: [{ id: 'a', label: 'A', context: 'global' }],
        permissions: [],
        contributes: { views: [] },
      }),
    /doesn’t support/,
  )
  assert.throws(
    () =>
      parseManifest({ id: 'none', name: 'None', events: [], permissions: [] }),
    /at least one event/,
  )
  assert.throws(
    () =>
      parseManifest({
        id: 'perm',
        name: 'Perm',
        events: ['schedule'],
        schedule: { every: 5 },
        permissions: ['ui.views'],
      }),
    /Unknown permission/,
  )
  const ok = parseManifest({
    id: 'fine',
    name: 'Fine',
    events: ['schedule'],
    schedule: { every: 5 },
    permissions: ['storage'],
  })
  assert.equal(ok.contributes, undefined)
})

test('edition events run through invoke with their own time limit, and are recorded by name', async () => {
  const h = setup({ extension })
  try {
    await call(h.rt, 'app/install', {
      code: `export const manifest = { id: 'screens', name: 'Screens', events: ['schedule'], schedule: { every: 60 }, permissions: ['storage'] }
export default { manifest, onSchedule() { return [] }, onView(input, pb) { return { type: 'page', title: 'Hello ' + input.id, tag: pb.tag } } }`,
      granted: ['storage'],
      mode: 'autopilot',
    })
    const spec = await specOf(h.env, await appRow(h.db, 'screens'))
    const result = await invoke(h.rt, spec, {
      type: 'edition',
      name: 'view',
      input: { id: 'home' },
    })
    assert.equal(result.error, undefined)
    assert.deepEqual(result.output, {
      type: 'page',
      title: 'Hello home',
      tag: 'extended',
    })
    const runs = await h.db.all<{ event: string }>(
      'SELECT event FROM app_runs WHERE app_id=?',
      'screens',
    )
    assert.deepEqual(
      runs.map((r) => r.event),
      ['view'],
    )
  } finally {
    h.file.close()
  }
})
