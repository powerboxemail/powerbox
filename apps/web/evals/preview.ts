/**
 * powerbox on localhost with apps on, a week of made-up mail and every
 * built-in app installed, using the model on LLM_URL:
 *
 *   npm run build && npm run dev:llm
 *   npm run preview:apps            http://localhost:3019, signed in
 *
 * PORT changes the port; EMPTY=1 starts without apps, and FEW=1 with
 * only the older mail. Everything is in
 * memory, and mail never leaves Miniflare.
 */
import { randomBytes } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import { convertV4MiniflareOptions, Miniflare } from 'miniflare'
import { migrate } from '../tests/migrate'
import { ABOUT, HARD, KNOWLEDGE, MAIL, OWNER, SHOP, type Mail } from './mail'
import { mime } from './mime'

const PORT = Number(process.env.PORT || 3019)
const B = `http://localhost:${PORT}`
const LLM = process.env.LLM_URL || 'http://127.0.0.1:8917/v1'
const dist = new URL('../dist/', import.meta.url).pathname
const modules = await Promise.all(
  ['index.js', ...(await readdir(dist + 'server/assets')).filter((f) => f.endsWith('.js')).map((f) => 'assets/' + f)].map(async (n) => ({
    type: 'ESModule' as const,
    path: dist + 'server/' + n,
    contents: await readFile(dist + 'server/' + n, 'utf8'),
  })),
)
const setup = randomBytes(24).toString('hex')

// Workers AI's document reader, for the PDFs in evals/mail.ts.
const AI = `import { WorkerEntrypoint } from 'cloudflare:workers'
export default class extends WorkerEntrypoint {
  async run() { return {} }
  async toMarkdown([file]) {
    const bytes = new Uint8Array(await file.blob.arrayBuffer())
    const text = new TextDecoder('latin1').decode(bytes)
    return [{ format: 'markdown', data: [...text.matchAll(/\\(((?:\\\\.|[^\\\\)])*)\\) Tj/g)].map((m) => m[1].replace(/\\\\(.)/g, '$1')).join('\\n') }]
  }
}`

const mf = new Miniflare(
  convertV4MiniflareOptions({
    unsafeTriggerHandlers: true,
    workers: [
      {
        name: 'powerbox',
        modulesRoot: dist + 'server',
        modules,
        compatibilityDate: '2026-11-27',
        compatibilityFlags: ['nodejs_compat'],
        d1Databases: ['DB'],
        r2Buckets: ['MAIL'],
        workerLoaders: { LOADER: {} },
        durableObjects: { LIVE: { className: 'LiveHub', useSQLite: true } },
        queueProducers: { APP_EVENTS: 'powerbox-apps' },
        queueConsumers: { 'powerbox-apps': { maxBatchSize: 5, maxBatchTimeout: 0 } },
        email: { send_email: [{ name: 'EMAIL' }] },
        serviceBindings: { AI: 'ai' },
        bindings: {
          BETTER_AUTH_URL: B,
          BETTER_AUTH_SECRET: randomBytes(48).toString('hex'),
          OWNER_EMAIL: OWNER,
          SETUP_KEY: setup,
          MAIL_DOMAINS: 'paperkite.example=local',
          APPS: 'on',
          LLM_URL: LLM,
          LLM_MODEL: process.env.LLM_MODEL || 'claude-opus-5-6',
          ...(process.env.LLM_API_KEY ? { LLM_API_KEY: process.env.LLM_API_KEY } : {}),
        },
        // Only the model is reachable.
        outboundService: async (request: Request) => {
          if (!request.url.startsWith(LLM)) return new Response(null, { status: 404 })
          return fetch(request.url, { method: request.method, headers: { 'Content-Type': 'application/json', ...(request.headers.get('authorization') ? { Authorization: request.headers.get('authorization')! } : {}) }, body: await request.text() })
        },
      },
      { name: 'ai', modules: true, compatibilityDate: '2026-11-27', script: AI },
    ],
  } as never),
)
await migrate(await mf.getD1Database('DB', 'powerbox'))

const types: Record<string, string> = { js: 'text/javascript', css: 'text/css', woff2: 'font/woff2', svg: 'image/svg+xml', png: 'image/png', wasm: 'application/wasm', webmanifest: 'application/manifest+json' }
let cookie = ''
createServer(async (q, r) => {
  try {
    const path = q.url!.split('?')[0]
    const chunks: Buffer[] = []
    for await (const c of q) chunks.push(c as Buffer)
    if (path === '/__signin') {
      r.writeHead(302, { Location: '/apps', 'Set-Cookie': cookie.split('; ').map((c) => c + '; Path=/; HttpOnly; SameSite=Lax') })
      return void r.end()
    }
    if (/\.\w+$/.test(path) && !path.startsWith('/api/')) {
      const file = await readFile(dist + 'client' + path).catch(() => null)
      if (file) {
        r.setHeader('content-type', types[path.split('.').pop()!] ?? 'application/octet-stream')
        return void r.end(file)
      }
    }
    const headers = new Headers()
    for (const [k, v] of Object.entries(q.headers)) if (v && !/^(host|connection|upgrade|content-length|transfer-encoding|accept-encoding)$/.test(k)) headers.set(k, String(v))
    const body = Buffer.concat(chunks)
    const res = await mf.dispatchFetch(B + q.url, { method: q.method, headers, body: body.length ? body : undefined, redirect: 'manual' } as never)
    r.statusCode = res.status
    for (const [k, v] of res.headers) if (!/^(set-cookie|content-encoding|content-length|transfer-encoding)$/.test(k)) r.setHeader(k, v)
    if (res.headers.getSetCookie().length) r.setHeader('set-cookie', res.headers.getSetCookie())
    if (res.body) for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) r.write(chunk)
    r.end()
  } catch (error) {
    r.statusCode = 500
    r.end(String(error))
  }
}).listen(PORT, 'localhost')

async function post<T = Record<string, unknown>>(path: string, body: unknown, headers: Record<string, string> = {}) {
  const res = await mf.dispatchFetch(B + '/api/' + path, { method: 'POST', headers: { origin: B, cookie, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
  const text = await res.text()
  if (!res.ok) throw new Error(`${path}: ${res.status} ${text.slice(0, 300)}`)
  return { data: JSON.parse(text) as T, res }
}
const password = randomBytes(18).toString('hex')
await post('auth/sign-up/email', { email: OWNER, name: 'Maya Lindqvist', password }, { 'x-powerbox-setup': setup })
cookie = (await post('auth/sign-in/email', { email: OWNER, password })).res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
for (const address of [OWNER, SHOP]) await post('address', { address })

const settings: Record<string, object> = {
  'business-autoreply': { business: 'Paper Kite', about: ABOUT, signOff: 'Paper Kite' },
  'vip-alerts': { vips: ['jonas@fjordcoffee.example'] },
}
const install = async () => {
  const { templates } = (await (await mf.dispatchFetch(B + '/api/apps', { headers: { cookie } })).json()) as { templates: { id: string; permissions: string[] }[] }
  for (const t of templates) await post('app/install', { template: t.id, mode: 'autopilot', granted: t.permissions, settings: settings[t.id] ?? {} })
  await post('app/source', { id: 'business-autoreply', kind: 'text', title: 'Shop handbook', text: KNOWLEDGE })
}
const deliver = async (m: Mail) => {
  const query = new URLSearchParams({ from: m.from, to: m.to ?? SHOP })
  const res = await mf.dispatchFetch(B + '/cdn-cgi/local/email?' + query, { method: 'POST', body: mime(m, Date.now()) })
  if (!res.ok) throw new Error(m.id + ': ' + (await res.text()))
}
const mail = [...MAIL, ...HARD].filter((m) => !m.sent)
// Some mail is older than the apps, for “Run on mail you already have”.
const old = mail.filter((m) => ['paper-inv', 'cloud', 'refund-in', 'jonas', 'specimen', 'dinner', 'german'].includes(m.id))
for (const m of old) await deliver(m)
if (!process.env.EMPTY) await install()
console.log(`${B}/__signin`)
if (!process.env.FEW) for (const m of mail.filter((m) => !old.includes(m))) await deliver(m)
console.log('all mail delivered')
