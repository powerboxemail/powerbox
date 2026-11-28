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

/** Embeds texts for Vectorize. Returns null when Workers AI isn't bound. */
export async function embed(env: Settings, model: string, texts: string[]) {
  if (!env.AI || !texts.length) return null
  const out = (await (env.AI.run as (m: string, i: object) => Promise<unknown>)(model, {
    text: texts.map((t) => t.slice(0, 2000)),
  })) as { data?: number[][] }
  return out.data ?? null
}
