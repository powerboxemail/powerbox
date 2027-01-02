import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appsRuntime } from '../src/server/apps/runtime'
import { loaderRunner, type Queued } from '../src/server/apps/runner'
import type { AppSpec } from '../src/server/apps/store'
import type { Settings } from '../src/server/access'
import { hasMainAccount } from '../src/server/accounts'
import selfHosted from '../src/self-hosted'

const ctx = (exports: object = {}) =>
  ({ waitUntil() {}, passThroughOnException() {}, props: {}, exports }) as unknown as ExecutionContext

test('the self-hosted edition is the Worker itself, as its one workspace', async () => {
  const env = { OWNER_EMAIL: 'owner@example.com' } as unknown as Env
  const request = new Request('https://powerbox.example/api/messages')
  assert.equal(await selfHosted.workspace({ request }, env), env)
  assert.equal(await selfHosted.workspace({ email: { from: 'a@b.example', to: 'me@example.com' } }, env), env)
  assert.equal(await selfHosted.workspace({ id: undefined }, env), env)
  const all = []
  for await (const workspace of selfHosted.workspaces(env)) all.push(workspace)
  assert.deepEqual(all, [env])
})

test('an edition decides whether a workspace has a main account, for all of them or per workspace', () => {
  const house = { WORKSPACE_ID: 'hq' } as unknown as Settings
  const other = { WORKSPACE_ID: 'acme' } as unknown as Settings
  const before = selfHosted.mainAccount
  try {
    assert.equal(hasMainAccount(other), true)
    selfHosted.mainAccount = false
    assert.equal(hasMainAccount(other), false)
    selfHosted.mainAccount = (env) => env.WORKSPACE_ID === 'hq'
    assert.equal(hasMainAccount(house), true)
    assert.equal(hasMainAccount(other), false)
  } finally {
    selfHosted.mainAccount = before
  }
})

test('queued jobs carry the workspace they came from, and only when it has an ID', async () => {
  const sent: Queued[] = []
  const queue = { send: async (job: Queued) => void sent.push(job) }
  const job = { type: 'knowledge', sourceId: 's1' } as const
  await appsRuntime({ APP_EVENTS: queue } as unknown as Settings, ctx()).enqueue(job)
  await appsRuntime({ APP_EVENTS: queue, WORKSPACE_ID: 'acme' } as unknown as Settings, ctx()).enqueue(job)
  assert.deepEqual(sent, [job, { ...job, workspace: 'acme' }])
})

test('app Workers are loaded per workspace and told which workspace loaded them', async () => {
  const loaded: { id: string; props: object; egress: object }[] = []
  const exports = {
    AppHost: ({ props }: { props: object }) => ({ host: props }),
    AppEgress: ({ props }: { props: object }) => ({ egress: props }),
  }
  const loader = {
    get(id: string, code: () => { env: { POWERBOX: { host: object } }; globalOutbound: { egress: object } }) {
      const { env, globalOutbound } = code()
      loaded.push({ id, props: env.POWERBOX.host, egress: globalOutbound.egress })
      return {
        getEntrypoint: () => ({
          fetch: async () => Response.json({ effects: [], logs: [] }),
        }),
      }
    },
  }
  const spec = { id: 'scam-shield', hash: 'h1', revision: 42, code: '', network: ['api.example.com'], preview: false } as unknown as AppSpec
  const event = { type: 'command' } as never
  for (const workspace of ['acme', 'globex', undefined])
    await loaderRunner({ LOADER: loader, WORKSPACE_ID: workspace } as unknown as Settings, ctx(exports))(spec, event)
  await loaderRunner({ LOADER: loader, WORKSPACE_ID: 'acme' } as unknown as Settings, ctx(exports))(
    { ...spec, revision: 43 }, event,
  )
  const [acme, globex, single, revised] = loaded
  assert.notEqual(acme.id, revised.id)
  assert.match(acme.id, /^acme:scam-shield:h1:/)
  assert.match(globex.id, /^globex:scam-shield:h1:/)
  assert.match(single.id, /^scam-shield:h1:/)
  assert.deepEqual(acme.props, { workspace: 'acme', app: 'scam-shield', revision: 42 })
  assert.deepEqual(globex.egress, { workspace: 'globex', app: 'scam-shield', revision: 42 })
  assert.deepEqual(single.props, { workspace: undefined, app: 'scam-shield', revision: 42 })
})
