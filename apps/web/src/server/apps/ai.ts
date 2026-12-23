import type { AiRequest, ChatMessage } from '@powerbox/powerapps'
import { Problem, type Settings } from '../access'

export class AiUnavailable extends Problem {
  constructor(message = 'Workers AI isn’t available. Add the AI binding to the Worker.') {
    super(503, message)
  }
}

type ChatOutput = {
  choices?: { message?: { content?: string | null; reasoning_content?: string | null }; finish_reason?: string | null }[]
  response?: string | object
  usage?: { total_tokens?: number }
}

/** The most a pb.ai call may ask for. */
const MAX_ANSWER_TOKENS = 8192
/** Extra tokens for a reasoning model that ran out while thinking. */
const THINKING_ROOM = 2048
/** The most one streamed call may ask for: a whole app, after the thinking. */
const MAX_STREAM_TOKENS = 65_536

const stripThinking = (text: string) => text.replace(/<think>[\s\S]*?<\/think>/g, '').trim()

export function messagesOf(request: AiRequest): ChatMessage[] {
  const messages: ChatMessage[] = []
  if (request.system) messages.push({ role: 'system', content: request.system.slice(0, 60_000) })
  for (const m of request.messages ?? [])
    if (['system', 'user', 'assistant'].includes(m.role) && typeof m.content === 'string')
      messages.push({ role: m.role, content: m.content.slice(0, 60_000) })
  if (request.prompt) messages.push({ role: 'user', content: request.prompt.slice(0, 60_000) })
  if (!messages.some((m) => m.role === 'user')) throw new Problem(400, 'Give the model a prompt.')
  return messages
}

/** Runs a chat model. Returns its text and how many tokens it used. */
export async function chat(env: Settings, model: string, request: AiRequest) {
  if (!env.AI) throw new AiUnavailable()
  const inputs: Record<string, unknown> = {
    messages: messagesOf(request),
    max_tokens: Math.max(16, Math.min(MAX_ANSWER_TOKENS, request.maxTokens ?? 1024)),
    temperature: Math.max(0, Math.min(2, request.temperature ?? 0.4)),
  }
  if (request.json) inputs.response_format = { type: 'json_object' }
  if (/glm-5/.test(model)) inputs.reasoning_effort = 'low'
  const run = async () => {
    try {
      return (await (env.AI.run as (m: string, i: object) => Promise<unknown>)(model, inputs)) as ChatOutput
    } catch (error) {
      // Not every model takes JSON mode; the prompt still asks for JSON.
      if (request.json && inputs.response_format && /response_format|json/i.test(String(error))) {
        delete inputs.response_format
        return (await (env.AI.run as (m: string, i: object) => Promise<unknown>)(model, inputs)) as ChatOutput
      }
      throw new Problem(502, 'Workers AI failed: ' + String(error instanceof Error ? error.message : error).slice(0, 200))
    }
  }
  const textOf = (out: ChatOutput) =>
    stripThinking(
      out.choices?.[0]?.message?.content ??
        (typeof out.response === 'string' ? out.response : out.response ? JSON.stringify(out.response) : ''),
    )
  let out = await run()
  let tokens = out.usage?.total_tokens ?? 0
  // Reasoning models count their thinking in max_tokens, so a small limit
  // can run out before the answer starts. Give it room to answer once.
  if (!textOf(out) && out.choices?.[0]?.finish_reason === 'length' && (inputs.max_tokens as number) < MAX_ANSWER_TOKENS) {
    inputs.max_tokens = Math.min(MAX_ANSWER_TOKENS, (inputs.max_tokens as number) + THINKING_ROOM)
    out = await run()
    tokens += out.usage?.total_tokens ?? 0
  }
  const text = textOf(out)
  if (!text && out.choices?.[0]?.finish_reason === 'length')
    throw new Problem(502, 'The model used up maxTokens before it answered. Ask for more tokens.')
  return { text, tokens }
}

/** `cut` is set once, when the model stopped at the token limit. */
export type StreamChunk = { reasoning?: string; text?: string; cut?: true }

type StreamOutput = ChatOutput & {
  choices?: {
    delta?: { content?: string | null; reasoning_content?: string | null; reasoning?: string | null }
    finish_reason?: string | null
  }[]
}

/**
 * Runs a chat model and yields its reasoning and answer as they arrive.
 * `usage.tokens` counts what it used so far.
 */
export async function* chatStream(
  env: Settings,
  model: string,
  request: AiRequest,
  usage: { tokens: number },
): AsyncGenerator<StreamChunk> {
  if (!env.AI) throw new AiUnavailable()
  const inputs: Record<string, unknown> = {
    messages: messagesOf(request),
    max_tokens: Math.max(16, Math.min(MAX_STREAM_TOKENS, request.maxTokens ?? 1024)),
    temperature: Math.max(0, Math.min(2, request.temperature ?? 0.4)),
    stream: true,
  }
  if (/glm-5/.test(model)) inputs.reasoning_effort = 'low'
  let stream: ReadableStream<BufferSource>
  try {
    stream = (await (env.AI.run as (m: string, i: object) => Promise<unknown>)(model, inputs)) as ReadableStream<BufferSource>
  } catch (error) {
    throw new Problem(502, 'Workers AI failed: ' + String(error instanceof Error ? error.message : error).slice(0, 200))
  }
  const reader = stream.pipeThrough(new TextDecoderStream()).getReader()
  // Models that think inside <think> tags put them first in the answer.
  let opening = true
  let thinking = false
  let held = ''
  const split = function* (text: string): Generator<StreamChunk> {
    held += text
    if (opening) {
      const start = held.trimStart()
      if ('<think>'.startsWith(start)) return
      opening = false
      if (start.startsWith('<think>')) {
        thinking = true
        held = start.slice('<think>'.length)
      }
    }
    if (thinking) {
      const end = held.indexOf('</think>')
      if (end < 0) {
        // Keep enough back to catch a closing tag split across chunks.
        const safe = Math.max(0, held.length - '</think>'.length)
        if (safe) yield { reasoning: held.slice(0, safe) }
        held = held.slice(safe)
        return
      }
      if (end) yield { reasoning: held.slice(0, end) }
      thinking = false
      held = held.slice(end + '</think>'.length).trimStart()
    }
    if (held) yield { text: held }
    held = ''
  }
  let buffer = ''
  let cut = false
  try {
    read: for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += value
      let newline
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        if (!line.startsWith('data:')) continue
        const data = line.slice(5).trim()
        if (data === '[DONE]') break read
        let chunk: StreamOutput
        try {
          chunk = JSON.parse(data)
        } catch {
          continue
        }
        // Chat-completion chunks report each chunk's own tokens; older
        // models report the running total.
        if (chunk.choices) usage.tokens += chunk.usage?.total_tokens ?? 0
        else usage.tokens = Math.max(usage.tokens, chunk.usage?.total_tokens ?? 0)
        const delta = chunk.choices?.[0]?.delta
        const reasoning = delta?.reasoning_content ?? delta?.reasoning
        if (reasoning) yield { reasoning }
        const text = delta?.content ?? (typeof chunk.response === 'string' ? chunk.response : '')
        if (text) yield* split(text)
        if (chunk.choices?.[0]?.finish_reason === 'length') cut = true
      }
    }
    if (held) yield thinking ? { reasoning: held } : { text: held }
    if (cut) yield { cut: true }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

/** Embeds texts for Vectorize. Returns null when Workers AI isn't bound. */
export async function embed(env: Settings, model: string, texts: string[]) {
  if (!env.AI || !texts.length) return null
  const out = (await (env.AI.run as (m: string, i: object) => Promise<unknown>)(model, {
    text: texts.map((t) => t.slice(0, 2000)),
  })) as { data?: number[][] }
  return out.data ?? null
}
