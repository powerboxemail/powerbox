import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { sqliteStore } from '@powerbox/storage/sqlite'
import { handle } from '@powerbox/powerapps/runtime'
import type { AppEvent, AppResult, RuntimeExtension } from '@powerbox/powerapps'
import { HostApi } from '../src/server/apps/host'
import type { AppsRuntime, Job, Runner } from '../src/server/apps/runner'
import { limiter } from '../src/server/apps/runner'
import type { Settings } from '../src/server/access'

// Node has no HTMLRewriter. These tests cover app behavior, not sanitizing
// (content.test.ts runs the real one in workerd), so HTML passes through.
if (!('HTMLRewriter' in globalThis))
  Object.assign(globalThis, {
    HTMLRewriter: class {
      on() {
        return this
      }
      onDocument() {
        return this
      }
      transform(response: Response) {
        return response
      }
    },
  })

/** An R2 bucket in memory, with the parts powerbox uses. */
export function memoryBucket() {
  const objects = new Map<string, { bytes: Uint8Array; type?: string }>()
  const toBytes = async (value: unknown) => {
    if (typeof value === 'string') return new TextEncoder().encode(value)
    if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0))
    if (value instanceof Uint8Array) return value.slice()
    if (value instanceof ReadableStream) return new Uint8Array(await new Response(value).arrayBuffer())
    throw new Error('Unsupported body')
  }
  return {
    objects,
    async put(key: string, value: unknown, options?: { httpMetadata?: { contentType?: string } }) {
      objects.set(key, { bytes: await toBytes(value), type: options?.httpMetadata?.contentType })
    },
    async get(key: string) {
      const o = objects.get(key)
      if (!o) return null
      return {
        httpMetadata: { contentType: o.type },
        body: new Response(o.bytes).body,
        arrayBuffer: async () => o.bytes.slice().buffer,
        text: async () => new TextDecoder().decode(o.bytes),
        json: async () => JSON.parse(new TextDecoder().decode(o.bytes)),
      }
    },
    async delete(keys: string | string[]) {
      for (const k of Array.isArray(keys) ? keys : [keys]) objects.delete(k)
    },
  }
}

/** Fake Workers AI: `answer` gets the model and the last user message. */
export function fakeAi(answer: (model: string, prompt: string, system: string) => string | object) {
  const calls: { model: string; prompt: string; system: string }[] = []
  return {
    calls,
    async run(model: string, inputs: { messages?: { role: string; content: string }[]; text?: string[] }) {
      if (inputs.text) return { data: inputs.text.map(() => [0.1, 0.2, 0.3]) }
      const messages = inputs.messages ?? []
      const prompt = [...messages].reverse().find((m) => m.role === 'user')?.content ?? ''
      const system = messages.find((m) => m.role === 'system')?.content ?? ''
      calls.push({ model, prompt, system })
      const out = answer(model, prompt, system)
      return { choices: [{ message: { content: typeof out === 'string' ? out : JSON.stringify(out) } }], usage: { total_tokens: 42 } }
    },
  }
}

/**
 * Runs apps in this process instead of a Dynamic Worker, through the same
 * runtime core and host API, with values cloned as RPC would.
 */
export function localRunner(env: Settings, db: ReturnType<typeof sqliteStore>, extension?: RuntimeExtension): Runner {
  const modules = new Map<string, Promise<{ default: Record<string, unknown> }>>()
  return async (spec, event: AppEvent): Promise<AppResult> => {
    let module = modules.get(spec.code)
    if (!module) {
      module = import('data:text/javascript;base64,' + Buffer.from(spec.code).toString('base64'))
      modules.set(spec.code, module)
    }
    const app = (await module).default
    const host = new HostApi(env, db, spec)
    const clone = <T>(v: T): T => (v === undefined ? v : structuredClone(v))
    const rpc = new Proxy(host, {
      get(target, key) {
        const value = Reflect.get(target, key) as unknown
        return typeof value === 'function'
          ? async (...args: unknown[]) => clone(await (value as (...a: unknown[]) => unknown).apply(target, args.map(clone)))
          : value
      },
    })
    return clone(await handle(app, clone(event), rpc as never, extension))
  }
}

export function setup(options: { ai?: ReturnType<typeof fakeAi>; loader?: boolean; extension?: RuntimeExtension } = {}) {
  const file = new DatabaseSync(':memory:')
  for (const name of readdirSync('migrations').sort()) file.exec(readFileSync('migrations/' + name, 'utf8'))
  const db = sqliteStore(file)
  const sent: { to: unknown; subject: string; text: string; headers?: Record<string, string> }[] = []
  const env = {
    DB: undefined as never,
    MAIL: memoryBucket(),
    EMAIL: {
      async send(message: { to: unknown; subject: string; text: string; headers?: Record<string, string> }) {
        sent.push(message)
        return { messageId: '<sent-' + sent.length + '@example.com>' }
      },
    },
    AI: options.ai,
    // Apps run through localRunner here; this only marks the loader as bound.
    // `loader: false` is an account on the Workers Free plan.
    LOADER: options.loader === false ? undefined : {},
    OWNER_EMAIL: 'owner@example.com',
    BETTER_AUTH_SECRET: 'x'.repeat(40),
  } as unknown as Settings
  const jobs: Job[] = []
  const slot = limiter(4)
  const run = localRunner(env, db, options.extension)
  const rt: AppsRuntime = {
    env,
    db,
    run: (spec, event) => slot(() => run(spec, event)),
    enqueue: async (job) => void jobs.push(job),
  }
  return { file, db, env, rt, sent, jobs }
}

export async function seedMailbox(db: ReturnType<typeof sqliteStore>, address = 'hello@example.com') {
  const domain = address.split('@')[1]
  await db.run('INSERT INTO domains(name,created_at) VALUES (?,?) ON CONFLICT DO NOTHING', domain, 1)
  await db.run(
    "INSERT INTO addresses(address,created_by,created_at,source,active) VALUES (?,'owner',1,'manual',1) ON CONFLICT DO NOTHING",
    address,
  )
}

export function rawMail(options: {
  from?: string
  fromName?: string
  to?: string
  subject?: string
  text?: string
  html?: string
  headers?: Record<string, string>
  messageId?: string
}) {
  const id = options.messageId ?? '<' + crypto.randomUUID() + '@sender.example>'
  const lines = [
    `From: ${options.fromName ? `"${options.fromName}" ` : ''}<${options.from ?? 'customer@client.example'}>`,
    `To: ${options.to ?? 'hello@example.com'}`,
    `Subject: ${options.subject ?? 'Question'}`,
    `Message-ID: ${id}`,
    'Date: Sat, 28 Nov 2026 10:00:00 +0000',
    ...Object.entries(options.headers ?? {}).map(([k, v]) => `${k}: ${v}`),
    'MIME-Version: 1.0',
  ]
  if (options.html)
    lines.push('Content-Type: text/html; charset=utf-8', '', options.html)
  else lines.push('Content-Type: text/plain; charset=utf-8', '', options.text ?? 'Hello')
  return new TextEncoder().encode(lines.join('\r\n') + '\r\n')
}

/** Calls an apps API route the way the dispatcher does, without auth. */
export async function call<T = Record<string, unknown>>(
  rt: AppsRuntime,
  path: string,
  data?: unknown,
  email = 'owner@example.com',
): Promise<T> {
  const { appsApi } = await import('../src/server/apps/routes')
  const request = new Request('https://powerbox.test/api/' + path, {
    method: data === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: data === undefined ? undefined : JSON.stringify(data),
  })
  const response = await appsApi(rt, request, { email, addresses: ['hello@example.com'], domains: ['example.com'] })
  if (!response) throw new Error('No route for ' + path)
  const body = (await response.json()) as T
  if (!response.ok) throw Object.assign(new Error((body as { error?: string }).error ?? 'Request failed'), { status: response.status })
  return body
}
