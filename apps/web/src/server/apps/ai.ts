import type { AiRequest, ChatMessage } from '@powerbox/powerapps'
import { Problem, type Settings } from '../access'

export class AiUnavailable extends Problem {
  constructor(message = 'Workers AI isn’t available. Add the AI binding to the Worker.') {
    super(503, message)
  }
}

type ChatOutput = {
  choices?: { message?: { content?: string | null; reasoning_content?: string | null } }[]
  response?: string | object
  usage?: { total_tokens?: number }
}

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
    max_tokens: Math.max(16, Math.min(8192, request.maxTokens ?? 1024)),
    temperature: Math.max(0, Math.min(2, request.temperature ?? 0.4)),
  }
  if (request.json) inputs.response_format = { type: 'json_object' }
  if (/glm-5/.test(model)) inputs.reasoning_effort = 'low'
  let out: ChatOutput
  try {
    out = (await (env.AI.run as (m: string, i: object) => Promise<unknown>)(model, inputs)) as ChatOutput
  } catch (error) {
    // Not every model takes JSON mode; the prompt still asks for JSON.
    if (request.json && /response_format|json/i.test(String(error))) {
      delete inputs.response_format
      out = (await (env.AI.run as (m: string, i: object) => Promise<unknown>)(model, inputs)) as ChatOutput
    } else throw new Problem(502, 'Workers AI failed: ' + String(error instanceof Error ? error.message : error).slice(0, 200))
  }
  const text =
    out.choices?.[0]?.message?.content ??
    (typeof out.response === 'string' ? out.response : out.response ? JSON.stringify(out.response) : '')
  return { text: stripThinking(text ?? ''), tokens: out.usage?.total_tokens ?? 0 }
}

export type StreamChunk = { reasoning?: string; text?: string }

type StreamOutput = ChatOutput & {
  choices?: { delta?: { content?: string | null; reasoning_content?: string | null; reasoning?: string | null } }[]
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
    max_tokens: Math.max(16, Math.min(8192, request.maxTokens ?? 1024)),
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
      }
    }
    if (held) yield thinking ? { reasoning: held } : { text: held }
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
