import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chatStream } from '../src/server/apps/ai'
import { ReplyParser } from '../src/server/apps/builder'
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
