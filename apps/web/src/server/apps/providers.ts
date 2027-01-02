import type { Store } from '@powerbox/storage'
import { Problem, type Settings } from '../access'
import { today } from './config'

export const PROVIDERS = ['workers-ai', 'openrouter', 'compatible'] as const
type Provider = (typeof PROVIDERS)[number]
export type AiContext = { db: Store; provider: string; purpose: 'builder' | 'app' | 'learning' }

function endpoint(base?: string) {
  if (!base) return null
  try {
    const url = new URL(base)
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !(url.protocol === 'https:' || (local && url.protocol === 'http:'))
    )
      return null
    return url.href.replace(/\/+$/, '') + '/chat/completions'
  } catch {
    return null
  }
}

// Old deployments with LLM_URL keep their route until an admin explicitly changes it.
export function selectedProvider(env: Settings, choice = ''): Provider {
  if (!choice) return env.LLM_URL ? 'compatible' : 'workers-ai'
  const provider = PROVIDERS.find((p) => p === choice)
  if (!provider) throw new Problem(503, 'Unknown app AI provider.')
  return provider
}

export function providerOptions(env: Settings) {
  const url = endpoint(env.LLM_URL)
  return [
    { id: 'workers-ai', name: 'Cloudflare Workers AI', available: !!env.AI, host: null, model: null, code: null },
    {
      id: 'openrouter',
      name: 'OpenRouter',
      available: !!(env.OPENROUTER_API_KEY && env.OPENROUTER_MODEL),
      host: 'openrouter.ai',
      model: env.OPENROUTER_MODEL,
      code: env.OPENROUTER_CODE_MODEL || env.OPENROUTER_MODEL,
    },
    {
      id: 'compatible',
      name: 'OpenAI-compatible',
      available: !!(url && env.LLM_MODEL),
      host: url ? new URL(url).host : null,
      model: env.LLM_MODEL,
      code: env.LLM_CODE_MODEL || env.LLM_MODEL,
    },
  ]
}

export function providerInfo(env: Settings, choice?: string) {
  const id = selectedProvider(env, choice)
  return providerOptions(env).find((p) => id === p.id)!
}

export function externalChat(env: Settings, context?: AiContext) {
  const info = providerInfo(env, context?.provider)
  if (info.id === 'workers-ai') return null
  if (!info.available) throw new Problem(503, 'The selected AI provider is not configured.')
  const router = info.id === 'openrouter'
  return {
    url: router ? 'https://openrouter.ai/api/v1/chat/completions' : endpoint(env.LLM_URL)!,
    key: router ? env.OPENROUTER_API_KEY : env.LLM_API_KEY,
    model: context?.purpose === 'builder' ? info.code : info.model,
  }
}

export async function measureAi(
  env: Settings,
  context: AiContext | undefined,
  start: number,
  ok: boolean,
  tokens: number,
) {
  if (!context) return
  const elapsed = Date.now() - start
  try {
    const provider = selectedProvider(env, context.provider)
    await context.db.run(
      `INSERT INTO app_ai_usage(day,provider,purpose,calls,errors,duration_ms,tokens)
        VALUES (?,?,?,1,?,?,?) ON CONFLICT(day,provider,purpose) DO UPDATE SET
        calls=calls+1, errors=errors+excluded.errors, duration_ms=duration_ms+excluded.duration_ms,
        tokens=tokens+excluded.tokens`,
      today(start),
      provider,
      context.purpose,
      ok ? 0 : 1,
      elapsed,
      Number.isSafeInteger(tokens) && tokens >= 0 ? tokens : 0,
    )
  } catch {
    console.error({ event: 'powerapps.metrics_error', purpose: context.purpose })
  }
}
