import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chat, chatStream } from '../src/server/apps/ai'
import {
  ReplyParser,
  streamTurn,
  type BuildEvent,
} from '../src/server/apps/builder'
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
