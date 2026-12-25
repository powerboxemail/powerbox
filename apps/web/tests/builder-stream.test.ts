import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chat, chatStream } from '../src/server/apps/ai'
import {
  ReplyParser,
  streamTurn,
  tryApp,
  type BuildEvent,
} from '../src/server/apps/builder'
import { defaults } from '../src/server/apps/config'
import { allTemplates } from '../src/server/apps/extensions'
import { setup } from './apps-harness'
import type { Settings } from '../src/server/access'

const ANSWER = [
  'I built an app that labels invoices.',
  'It also forwards them.',
  '```js',
  'export const manifest = { id: "x" }',
  '  export default { manifest }',
  '```',
  'Next: Forward to two people | Skip receipts',
].join('\n')

function parse(chunks: string[]) {
  const out: [string, string][] = []
  const reply = new ReplyParser((part, text) => out.push([part, text]))
  for (const chunk of chunks) reply.push(chunk)
  reply.end()
  return { reply, out }
}

/** Every way to cut the answer into two chunks, plus one character at a time. */
const cuts = [...Array(ANSWER.length).keys()]
  .map((i) => [ANSWER.slice(0, i), ANSWER.slice(i)])
  .concat([[...ANSWER]])

test('the reply parser splits message, code and Next however the text arrives', () => {
  for (const chunks of cuts) {
    const { reply, out } = parse(chunks)
    assert.equal(
      reply.message,
      'I built an app that labels invoices.\nIt also forwards them.',
    )
    assert.equal(
      reply.code,
      'export const manifest = { id: "x" }\n  export default { manifest }',
    )
    assert.deepEqual(reply.next, ['Forward to two people', 'Skip receipts'])
    // What streamed out matches, and no fence or Next line leaked into it.
    const streamed = (part: string) =>
      out
        .filter(([p]) => p === part)
        .map(([, t]) => t)
        .join('')
    assert.equal(streamed('message').trim(), reply.message)
    assert.equal(streamed('code').trim(), reply.code)
    assert.doesNotMatch(streamed('message') + streamed('code'), /```|Next:/)
  }
})

test('a reply that only asks a question has no code', () => {
  const { reply } = parse([
    'Which address should it watch?\nNice question',
    ' to ask.\nNext: hello@ | sales@',
  ])
  assert.equal(
    reply.message,
    'Which address should it watch?\nNice question to ask.',
  )
  assert.equal(reply.code, null)
  assert.deepEqual(reply.next, ['hello@', 'sales@'])
})

test('a reply in the old JSON shape still works', () => {
  const { reply } = parse([
    JSON.stringify({ message: 'Here it is.', code: 'export default {}' }),
  ])
  assert.equal(reply.message, 'Here it is.')
  assert.equal(reply.code, 'export default {}')
})

function fakeAi(chunks: object[]): Settings {
  const body =
    chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') +
    'data: [DONE]\n\n'
  return {
    AI: {
      run: async () =>
        new ReadableStream({
          start(controller) {
            // Uneven byte chunks, so lines split across reads.
            const bytes = new TextEncoder().encode(body)
            for (let i = 0; i < bytes.length; i += 7)
              controller.enqueue(bytes.slice(i, i + 7))
            controller.close()
          },
        }),
    },
  } as unknown as Settings
}

async function collect(env: Settings) {
  const usage = { tokens: 0 }
  let reasoning = ''
  let text = ''
  for await (const c of chatStream(env, 'm', { prompt: 'hi' }, usage)) {
    reasoning += c.reasoning ?? ''
    text += c.text ?? ''
  }
  return { reasoning, text, tokens: usage.tokens }
}

test('chatStream reads reasoning and answer from chat-completion chunks', async () => {
  const delta = (d: object) => ({
    choices: [{ delta: d }],
    usage: { total_tokens: 2 },
  })
  const r = await collect(
    fakeAi([
      delta({ reasoning_content: 'Hmm, ' }),
      delta({ reasoning_content: 'ok.' }),
      delta({ content: 'Hello ' }),
      delta({ content: 'there' }),
    ]),
  )
  assert.deepEqual(r, { reasoning: 'Hmm, ok.', text: 'Hello there', tokens: 8 })
})

test('chatStream moves <think> at the start of the answer into reasoning', async () => {
  const pieces = [
    '<thi',
    'nk>Let me ',
    'see.</th',
    'ink>\n',
    'Done',
    ' <think> stays',
  ]
  const r = await collect(fakeAi(pieces.map((p) => ({ response: p }))))
  assert.equal(r.reasoning, 'Let me see.')
  assert.equal(r.text, 'Done <think> stays')
})

test('chatStream says when the model stopped at the token limit', async () => {
  const usage = { tokens: 0 }
  const chunks = []
  for await (const c of chatStream(
    fakeAi([
      { choices: [{ delta: { content: 'export const a' } }] },
      { choices: [{ delta: { content: ' =' }, finish_reason: 'length' }] },
    ]),
    'm',
    { prompt: 'hi' },
    usage,
  ))
    chunks.push(c)
  assert.deepEqual(chunks.at(-1), { cut: true })
})

test('a builder reply cut off mid-code is written again, complete, not "fixed"', async () => {
  const code = allTemplates().find((t) => t.id === 'sign-in-codes')!.code
  const answers = [
    // Thinking, a message, then code that stops at the limit.
    [
      { choices: [{ delta: { reasoning_content: 'Planning…' } }] },
      {
        choices: [
          { delta: { content: 'Here it is.\n```js\n' + code.slice(0, 400) } },
        ],
      },
      { choices: [{ delta: {}, finish_reason: 'length' }] },
    ],
    [
      {
        choices: [
          {
            delta: {
              content:
                'Shorter now.\n```js\n' + code + '\n```\nNext: Add a label',
            },
          },
        ],
      },
    ],
  ]
  const prompts: string[] = []
  const ai = {
    async run(
      _model: string,
      inputs: { messages: { role: string; content: string }[] },
    ) {
      prompts.push(inputs.messages.at(-1)!.content)
      const chunks = answers.shift()!
      const body =
        chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') +
        'data: [DONE]\n\n'
      return new Response(body).body
    },
  }
  const h = setup({ ai: ai as never })
  const events: BuildEvent[] = []
  const turn = await streamTurn(
    h.rt,
    {
      messages: [{ role: 'user', content: 'Copy sign-in codes' }],
      code: null,
      owner: { addresses: [], domains: [] },
    },
    (e) => events.push(e),
    () => true,
  )
  assert.ok(turn)
  assert.equal(
    turn.fix?.problem,
    'The reply ran out of room before the code ended.',
  )
  assert.match(prompts[1], /cut off before the module ended/)
  assert.equal(turn.problem, null)
  assert.equal(turn.manifest?.id, 'sign-in-codes')
  assert.equal(turn.code, code.trim())
  assert.ok(events.some((e) => e.type === 'fix'))
})

test('pb.ai gives a reasoning model that ran out while thinking room to answer', async () => {
  const limits: number[] = []
  const env = {
    AI: {
      async run(_m: string, inputs: { max_tokens: number }) {
        limits.push(inputs.max_tokens)
        return limits.length === 1
          ? {
              choices: [
                {
                  message: { content: null, reasoning_content: 'Thinking…' },
                  finish_reason: 'length',
                },
              ],
              usage: { total_tokens: 16 },
            }
          : {
              choices: [
                { message: { content: 'PONG' }, finish_reason: 'stop' },
              ],
              usage: { total_tokens: 90 },
            }
      },
    },
  } as unknown as Settings
  assert.deepEqual(
    await chat(env, 'm', { prompt: 'Say PONG', maxTokens: 10 }),
    { text: 'PONG', tokens: 106 },
  )
  assert.deepEqual(limits, [16, 16 + 2048])
  const stuck = {
    AI: {
      run: async () => ({
        choices: [{ message: { content: '' }, finish_reason: 'length' }],
      }),
    },
  } as unknown as Settings
  await assert.rejects(
    chat(stuck, 'm', { prompt: 'x', maxTokens: 10 }),
    /used up maxTokens/,
  )
})

/** A builder turn whose model gives these modules, one after the other. */
async function buildWith(...modules: string[]) {
  const prompts: string[] = []
  const ai = {
    async run(
      _model: string,
      inputs: { messages: { role: string; content: string }[] },
    ) {
      prompts.push(inputs.messages.at(-1)!.content)
      const content = 'Done.\n```js\n' + modules.shift() + '\n```\n'
      return new Response(
        `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`,
      ).body
    },
  }
  const turn = await streamTurn(
    setup({ ai: ai as never }).rt,
    {
      messages: [{ role: 'user', content: 'A calendar' }],
      code: null,
      owner: { addresses: [], domains: [] },
    },
    () => {},
    () => true,
  )
  assert.ok(turn)
  return { turn, prompts }
}
const calendar = (home: string, widget = 'return []') =>
  `export const manifest = { id: 'cal', name: 'Cal', version: '1.0.0', events: ['home', 'widget'], permissions: ['storage'], widgets: [{ id: 'month', title: 'Month' }] }
export default { manifest, onHome(pb) { ${home} }, onWidget(w, pb) { ${widget} } }`

test('the builder opens a new app’s page and widgets, and has a crash fixed', async () => {
  const good = calendar("return pb.card({ title: 'December' })")
  const crash = await buildWith(
    calendar('const { year } = pb.local(); return year.slice(0, 4)'),
    good,
  )
  assert.match(
    crash.turn.fix?.problem ?? '',
    /^The app’s page stopped with an error: .*slice/,
  )
  assert.match(crash.prompts[1], /loads, but I tried it/)
  assert.equal(crash.turn.code, good)
  assert.equal(crash.turn.problem, null)

  const widget = await buildWith(
    calendar('return []', 'return missing.thing'),
    good,
  )
  assert.match(widget.turn.fix?.problem ?? '', /^The “Month” widget stopped/)

  const blank = await buildWith(
    calendar(
      'return pb.card({ title: \'Days\', view: pb.html`<button data-command="add"></button>` })',
    ),
    good,
  )
  assert.match(blank.turn.fix?.problem ?? '', /a button with nothing on it/)

  const denied = await buildWith(
    calendar("return pb.notify('Hi', '')"),
    calendar("return pb.can('notify') ? pb.notify('Hi', '') : []"),
  )
  assert.match(denied.turn.fix?.problem ?? '', /missing notify/)
  assert.equal(denied.turn.fix?.message, 'Done.', 'checking first is fine')

  for (const [view, problem] of [
    [
      'pb.html`<ul>${"<li>One</li>"}</ul>`',
      /shows HTML tags as text, like <li>/,
    ],
    ['pb.html`<p>${String({})}</p>`', /\[object Object\]/],
    [
      'pb.html`<p>${[].map((x) => `<b>${x}</b>`)}</p>`',
      /plain template string/,
    ],
  ] as const) {
    const wrong = await buildWith(
      calendar(`return pb.card({ title: 'Days', view: ${view} })`),
      good,
    )
    assert.match(wrong.turn.fix?.problem ?? '', problem)
  }

  // Everything at once, since there's one fix.
  const several = await buildWith(
    calendar(
      'return [pb.chip("Hi"), pb.card({ title: \'Days\', view: pb.html`<form><button data-command="add">Add</button></form>` })]',
      'return missing.thing',
    ),
    good,
  )
  for (const part of [/run “add”/, /chips: true/, /“Month” widget stopped/])
    assert.match(several.turn.fix?.problem ?? '', part)

  const fine = await buildWith(good)
  assert.equal(fine.turn.fix, null)
  assert.equal(fine.prompts.length, 1)
})

test('a fix that doesn’t load leaves the app that did, and one that still crashes says so', async () => {
  const crashing = calendar('return missing.thing')
  const worse = await buildWith(crashing, 'export default {')
  assert.equal(worse.turn.code, crashing)
  assert.equal(worse.turn.manifest?.id, 'cal')
  assert.equal(worse.turn.problem, null)

  const still = await buildWith(crashing, calendar('return other.thing'))
  assert.match(
    still.turn.fix?.message ?? '',
    /One thing is still wrong\. .*other/,
  )
})

test('the builder’s look-over finds nothing wrong with the built-in apps', async () => {
  const h = setup()
  for (const { id, code, manifest } of allTemplates())
    assert.equal(
      await tryApp(h.rt, { code, manifest, owner: { addresses: [] } }),
      null,
      id,
    )
})

test('the builder’s model thinks briefly on Workers AI', async () => {
  const efforts: unknown[] = []
  const AI = {
    async run(_m: string, inputs: { reasoning_effort?: string }) {
      efforts.push(inputs.reasoning_effort)
      return new Response('data: [DONE]\n\n').body
    },
  }
  const { 'model.code': model } = defaults()
  for await (const _ of chatStream(
    { AI } as unknown as Settings,
    model,
    { prompt: 'x' },
    { tokens: 0 },
  ));
  assert.deepEqual(efforts, ['low'])
})
