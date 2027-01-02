import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AppsOverview } from '../src/apps-model'
import { updateWorkspaceSettings } from '../src/server/access-scope'
import { chat, chatStream } from '../src/server/apps/ai'
import { previewSpec } from '../src/server/apps/builder'
import { applyEffects } from '../src/server/apps/effects'
import { runJob } from '../src/server/apps/dispatch'
import { HostApi } from '../src/server/apps/host'
import { appRow, specOf } from '../src/server/apps/store'
import { call, fakeAi, setup } from './apps-harness'

const code = `export const manifest = { id: 'clock', name: 'Clock', events: ['schedule'],
  schedule: { every: 60 }, permissions: ['ai','notify'] }
export default { manifest, async onSchedule(_, pb) { return [] } }`

test('apps and streaming builders use the selected service and report counts without private data', async (t) => {
  const ai = fakeAi(() => 'native')
  const { file, rt, env, db } = setup({ ai })
  t.after(() => file.close())
  Object.assign(env, {
    LLM_URL: 'https://llm.example/secret-path/v1/',
    LLM_MODEL: 'custom',
    LLM_API_KEY: 'custom-secret',
    OPENROUTER_API_KEY: 'router-secret',
    OPENROUTER_MODEL: 'org/writer',
    OPENROUTER_CODE_MODEL: 'org/coder',
  })
  const requests: { url: string; auth: string | null; model: string; redirect?: string }[] = []
  let status = 200
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const { model, stream } = JSON.parse(String(init.body))
    requests.push({ url, auth: new Headers(init.headers).get('authorization'), model, redirect: init.redirect })
    if (status !== 200) return new Response('router-secret and private content', { status })
    if (stream)
      return new Response(
        'data: {"choices":[{"delta":{"content":"ok"}}],"usage":{"total_tokens":13}}\n\ndata: [DONE]\n\n',
      )
    return Response.json({ choices: [{ message: { content: 'remote' } }], usage: { total_tokens: 11 } })
  })
  const overview = () => call<AppsOverview>(rt, 'apps')
  assert.equal((await overview()).config.provider, 'compatible')
  await call(rt, 'app/install', { code, granted: ['ai', 'notify'], mode: 'autopilot' })
  const host = new HostApi(env, db, await specOf(env, await appRow(db, 'clock')))
  assert.equal((await host.ai({ prompt: 'private content' })).text, 'remote')
  assert.deepEqual(requests[0], {
    url: 'https://llm.example/secret-path/v1/chat/completions',
    auth: 'Bearer custom-secret',
    model: 'custom',
    redirect: 'manual',
  })
  await call(rt, 'apps/config', { provider: 'openrouter' })
  await host.ai({ prompt: 'private content' })
  const context = { db, provider: (await overview()).config.provider, purpose: 'builder' as const }
  const usage = { tokens: 0 }
  const parts = []
  for await (const piece of chatStream(env, '@cf/unused', { prompt: 'private content' }, usage, context))
    parts.push(piece)
  assert.deepEqual(parts, [{ text: 'ok' }])
  assert.equal(usage.tokens, 13)
  for (const [index, model] of [
    [1, 'org/writer'],
    [2, 'org/coder'],
  ] as const)
    assert.deepEqual(requests[index], {
      url: 'https://openrouter.ai/api/v1/chat/completions',
      auth: 'Bearer router-secret',
      model,
      redirect: 'manual',
    })
  status = 401
  await assert.rejects(host.ai({ prompt: 'private content' }), (err: Error) => {
    assert.doesNotMatch(err.message, /custom-secret|router-secret|secret-path|private content/)
    return true
  })
  assert.equal(ai.calls.length, 0, 'no automatic failover')
  await call(rt, 'apps/config', { provider: 'workers-ai' })
  assert.equal((await host.ai({ prompt: 'private content' })).text, 'native')
  assert.equal(requests.length, 4)
  const result = await overview()
  assert.doesNotMatch(JSON.stringify(result), /custom-secret|router-secret|secret-path|private content/)
  assert.deepEqual(
    result.metrics.providers.map((p) => [p.provider, p.purpose, p.calls, p.errors, p.tokens]).slice(0, 3),
    [
      ['compatible', 'app', 1, 0, 11],
      ['openrouter', 'app', 2, 1, 11],
      ['openrouter', 'builder', 1, 0, 13],
    ],
  )
  assert.equal(result.metrics.providers[3].provider, 'workers-ai')
})

test('no arbitrary destination, credential in URLs, plaintext remote, cross-provider fallback or oversized answers', async (t) => {
  const { rt, env, file, db } = setup({ ai: fakeAi(() => 'native') })
  t.after(() => file.close())
  await assert.rejects(call(rt, 'apps/config', { provider: 'openrouter' }), /Set up/)
  await assert.rejects(call(rt, 'apps/config', { provider: 'https:\/\/bad.example' }))
  for (const base of [
    'http://llm.example',
    'https://token@llm.example',
    'https://llm.example/v1?token=secret',
    'bad-url',
  ]) {
    Object.assign(env, { LLM_URL: base, LLM_MODEL: 'custom' })
    await assert.rejects(call(rt, 'apps/config', { provider: 'compatible' }), /Set up/)
    await assert.rejects(chat(env, 'm', { prompt: 'secret' }, { db, provider: 'compatible', purpose: 'app' }), /AI isn/)
  }
  Object.assign(env, { OPENROUTER_API_KEY: 'k', OPENROUTER_MODEL: 'org/writer' })
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 302, headers: { location: 'https://evil.example/' } }))
  await assert.rejects(
    chat(env, 'm', { prompt: 'hello' }, { db, provider: 'openrouter', purpose: 'app' }),
    /redirect/,
  )
  t.mock.method(globalThis, 'fetch', async () => new Response('a'.repeat(2_000_001)))
  await assert.rejects(
    chat(env, 'm', { prompt: 'hello' }, { db, provider: 'openrouter', purpose: 'app' }),
    /size limit/,
  )
})

test('a workspace shutoff skips queued work, and an old run cannot apply effects after an edit', async (t) => {
  const { rt, db, env, file } = setup()
  t.after(() => file.close())
  await call(rt, 'app/install', { code, granted: ['notify'], mode: 'autopilot' })
  const spec = await specOf(env, await appRow(db, 'clock'))
  const fire = () => applyEffects(rt, spec, { type: 'schedule' }, [{ type: 'notify', title: 'Ping' }])
  const run = t.mock.method(rt, 'run', async () => ({ effects: [], logs: [] }))
  await updateWorkspaceSettings(db, { powerappsEnabled: false }, 'owner')
  await runJob(rt, { type: 'schedule', appId: spec.id })
  assert.equal(run.mock.callCount(), 0)
  assert.deepEqual((await fire()).outcomes, [])
  await updateWorkspaceSettings(db, { powerappsEnabled: true }, 'owner')
  await runJob(rt, { type: 'schedule', appId: spec.id })
  assert.equal(run.mock.callCount(), 1)
  assert.equal((await fire()).outcomes[0]?.status, 'applied')
  await db.run("UPDATE apps SET updated_at=updated_at+1, granted='[]' WHERE id='clock'")
  assert.deepEqual((await fire()).outcomes, [])
  assert.equal((await call<AppsOverview>(rt, 'apps')).metrics.runs, 1)
})

test('remote streams ask for usage, drop stream_options on 400, and previewSpec strips undeclared permissions', async (t) => {
  const { file, rt, env, db } = setup()
  t.after(() => file.close())
  Object.assign(env, { LLM_URL: 'https://llm.example/v1', LLM_MODEL: 'custom', LLM_API_KEY: 'k' })
  const seen: unknown[] = []
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { stream_options?: unknown }
    seen.push(body.stream_options)
    if (body.stream_options) return new Response('unknown field stream_options', { status: 400 })
    return new Response('data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n')
  })
  const usage = { tokens: 0 }
  const chunks = []
  for await (const c of chatStream(env, '@cf/unused', { prompt: 'hello' }, usage, { db, provider: 'compatible', purpose: 'builder' }))
    chunks.push(c)
  assert.deepEqual(seen, [{ include_usage: true }, undefined])
  assert.deepEqual(chunks, [{ text: 'hi' }])

  const spec = await previewSpec(rt, {
    code,
    manifest: { id: 'p', name: 'P', description: '', version: '1', events: ['schedule'], permissions: ['notify'] },
    granted: ['notify', 'ai', 'mail.send'],
  })
  assert.deepEqual(spec.granted, ['notify'])
})
