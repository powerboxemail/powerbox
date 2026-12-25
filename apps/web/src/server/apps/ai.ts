import type { AiRequest, ChatMessage } from '@powerbox/powerapps'
import { Problem, type Settings } from '../access'
import { htmlToText } from '../html'

export class AiUnavailable extends Problem {
  constructor(message = 'AI isn’t set up. Add the Workers AI binding (AI), or LLM_URL and LLM_MODEL, to the Worker.') {
    super(503, message)
  }
}

/**
 * The model couldn't answer right now: it's overloaded, unreachable or too
 * slow. Not the app's fault, and worth trying again later.
 */
export class AiBusy extends Problem {
  constructor(message = 'The AI model is busy. Try again in a moment.') {
    super(503, message)
  }
}

/** Nothing more today: the account's or provider's allowance is used up. */
export class AiSpent extends Problem {
  constructor(message: string) {
    super(429, message)
  }
}

/** Whether this Worker can run a chat model at all. */
export const hasAi = (env: Settings) => !!env.AI || !!env.LLM_URL

/**
 * The chat model's own service, when one is set in place of Workers AI:
 * its host and model, for the owner to see where message text goes.
 */
export function outsideModel(env: Settings) {
  if (!env.LLM_URL) return null
  let host = env.LLM_URL
  try {
    host = new URL(env.LLM_URL).host
  } catch {}
  return { host, model: env.LLM_MODEL || 'default' }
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

/**
 * Some models (gpt-oss) put narrow or fixed spaces and hyphens inside
 * ordinary words and numbers, where search and people expect plain ones.
 */
export const plainText = (text: string) =>
  text.replace(/(?<=[\p{L}\p{N}])[\u00a0\u202f\u2007](?=[\p{L}\p{N}])/gu, ' ').replace(/(?<=[\p{L}\p{N}])\u2011(?=[\p{L}\p{N}])/gu, '-')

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

const DEFAULT_TIMEOUT_MS = 30_000
const MAX_TIMEOUT_MS = 60_000

/** What a service said went wrong, short enough to show: no markup, no stack. */
export function detailOf(text: string) {
  let said = text
  try {
    const parsed = JSON.parse(text) as { error?: { message?: unknown } | string; message?: unknown }
    const message = typeof parsed.error === 'string' ? parsed.error : (parsed.error?.message ?? parsed.message)
    if (typeof message === 'string') said = message
  } catch {}
  return said
    .replace(/<(style|script|title)\b[\s\S]*?<\/\1>|<[^>]+>/gi, ' ')
    .replace(/\s+at (?:async )?(?:[^\s()]+ \([^()]*(?::\d+)|(?:node|file|https?):)[\s\S]*/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200)
}

/** What a failed call means: try again, out of allowance, or a real error. */
function failure(status: number, text: string): Problem {
  const detail = detailOf(text)
  if (/daily free allocation|insufficient_quota|credit balance|billing/i.test(text))
    return new AiSpent('The AI allowance for this account is used up: ' + detail)
  if (
    [408, 409, 425, 429, 500, 502, 503, 504, 529].includes(status) ||
    /capacity|overloaded|rate.?limit|timed? ?out|temporar|unavailable|network|connection|\b(3040|3046)\b/i.test(text)
  )
    return new AiBusy('The AI model is busy: ' + (detail || status))
  return new Problem(502, 'The AI model failed: ' + (detail || status))
}

const LLM_HEADERS = (env: Settings) => ({
  'Content-Type': 'application/json',
  ...(env.LLM_API_KEY ? { Authorization: 'Bearer ' + env.LLM_API_KEY } : {}),
})

/** One request to the chat model, wherever it runs. Throws a Problem. */
async function send(env: Settings, model: string, inputs: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
  if (env.LLM_URL) {
    const response = await fetch(env.LLM_URL.replace(/\/+$/, '') + '/chat/completions', {
      method: 'POST',
      headers: LLM_HEADERS(env),
      body: JSON.stringify({ model: env.LLM_MODEL, ...inputs }),
      signal,
    }).catch((error) => {
      throw new AiBusy('The AI model couldn’t be reached: ' + detailOf(String(error instanceof Error ? error.message : error)))
    })
    if (!response.ok) throw failure(response.status, await response.text().catch(() => ''))
    return inputs.stream ? response.body : response.json()
  }
  if (!env.AI) throw new AiUnavailable()
  try {
    return await (env.AI.run as (m: string, i: object) => Promise<unknown>)(model, inputs)
  } catch (error) {
    throw failure(0, String(error instanceof Error ? error.message : error))
  }
}

/** Settings not every model takes. Without them it still answers. */
const OPTIONAL = ['response_format', 'temperature', 'reasoning_effort']

/** Sends, dropping an optional setting the model says it doesn't take. */
async function sendTolerant(env: Settings, model: string, inputs: Record<string, unknown>, signal?: AbortSignal) {
  for (;;)
    try {
      return await send(env, model, inputs, signal)
    } catch (error) {
      const text = String(error)
      const extra = OPTIONAL.find((k) => k in inputs && (text.includes(k) || (k === 'response_format' && /json/i.test(text))))
      if (!extra || error instanceof AiBusy || error instanceof AiSpent) throw error
      delete inputs[extra]
    }
}

/** Runs `work` until `deadline`, then gives up on it. */
async function until<T>(deadline: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const stop = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const running = work(stop.signal)
  // Once the race is lost, nobody is left to hear it fail.
  running.catch(() => {})
  try {
    return await Promise.race([
      running,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new AiBusy('The AI model took too long to answer.'))
          stop.abort()
        }, Math.max(0, deadline - Date.now()))
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Runs a chat model. Returns its text and how many tokens it used. A busy
 * model gets a second try when there's time left; past the deadline it throws
 * AiBusy.
 */
export async function chat(env: Settings, model: string, request: AiRequest) {
  if (!hasAi(env)) throw new AiUnavailable()
  const inputs: Record<string, unknown> = {
    messages: messagesOf(request),
    max_tokens: Math.max(16, Math.min(MAX_ANSWER_TOKENS, request.maxTokens ?? 1024)),
    temperature: Math.max(0, Math.min(2, request.temperature ?? 0.4)),
  }
  if (request.json) inputs.response_format = { type: 'json_object' }
  if (/glm-5/.test(model)) inputs.reasoning_effort = 'low'
  const deadline = Date.now() + Math.max(200, Math.min(MAX_TIMEOUT_MS, Number(request.timeoutMs) || DEFAULT_TIMEOUT_MS))
  const run = async () => {
    for (let attempt = 0; ; attempt++)
      try {
        return (await until(deadline, (signal) => sendTolerant(env, model, inputs, signal))) as ChatOutput
      } catch (error) {
        const wait = 400 + Math.random() * 600
        if (!(error instanceof AiBusy) || attempt > 0 || Date.now() + wait + 1000 > deadline) throw error
        await new Promise((resolve) => setTimeout(resolve, wait))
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
  const text = plainText(textOf(out))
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
  if (!hasAi(env)) throw new AiUnavailable()
  const inputs: Record<string, unknown> = {
    messages: messagesOf(request),
    max_tokens: Math.max(16, Math.min(MAX_STREAM_TOKENS, request.maxTokens ?? 1024)),
    temperature: Math.max(0, Math.min(2, request.temperature ?? 0.4)),
    stream: true,
  }
  // Left alone, these think for minutes before the first line of code. A
  // service at LLM_URL runs its own model, whatever this one is called.
  if (/glm-5|deepseek-v4/.test(model) && !env.LLM_URL) inputs.reasoning_effort = 'low'
  const stream = (await sendTolerant(env, model, inputs)) as ReadableStream<BufferSource>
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

/** Turns a document (PDF, Office, HTML…) into text. */
export async function documentText(env: Settings, name: string, type: string, bytes: Uint8Array) {
  if (/^text\/(plain|markdown|csv|calendar)|^application\/json/.test(type) || /\.(txt|md|csv|json|ics)$/i.test(name))
    return new TextDecoder().decode(bytes)
  if (/html/.test(type) || /\.html?$/i.test(name)) return htmlToText(new TextDecoder().decode(bytes))
  if (!env.AI) throw new Problem(503, 'Reading this kind of file needs Workers AI.')
  // A document it can't read comes back as a result; a throw is the service.
  const [result] = (await env.AI.toMarkdown([{ name, blob: new Blob([new Uint8Array(bytes)], { type }) }]).catch((error) => {
    throw new AiBusy('The document reader didn’t answer: ' + detailOf(String(error instanceof Error ? error.message : error)))
  })) as unknown as (
    | { format: 'markdown' | 'text'; data: string }
    | { format: 'error'; error: string }
  )[]
  if (!result || result.format === 'error')
    throw new Problem(422, 'Couldn’t read ' + name + (result && 'error' in result ? ': ' + result.error : '.'))
  return result.data
}

/** Embeds texts for Vectorize. Returns null when Workers AI isn't bound. */
export async function embed(env: Settings, model: string, texts: string[]) {
  if (!env.AI || !texts.length) return null
  const out = (await (env.AI.run as (m: string, i: object) => Promise<unknown>)(model, {
    text: texts.map((t) => t.slice(0, 2000)),
  })) as { data?: number[][] }
  return out.data ?? null
}
