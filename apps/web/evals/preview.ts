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
  // As someone who has settled in would have it.
  for (const id of ['daily-brief', 'follow-up', 'receipts', 'deals']) await post('app/places', { id, place: 'sidebar', shown: true })
  for (const [id, widget] of [
    ['daily-brief', 'today'],
    ['to-do', 'list'],
    ['deals', 'pipeline'],
    ['follow-up', 'waiting'],
    ['receipts', 'due'],
    ['receipts', 'spent'],
    ['mail-rhythm', 'week'],
  ])
    await post('app/on-home', { id, widget, shown: true })
  for (const text of ['Order boxes for the January subscriptions', 'Book the van for the Aarhus fair', 'Send Lea the new opening hours'])
    await post('app/command', { id: 'to-do', command: 'add', args: { text } })
  const draft = { id: crypto.randomUUID(), from: OWNER, to: '', cc: '', bcc: '', subject: '', selection: '', attachments: [], parent: null }
  for (const [text, written] of [
    ['Shipping abroad', '<div>Hi {name},</div><div><br></div><div>Yes, we ship all over Europe. Prints go out on Tuesdays and Fridays and take three to five working days. Shipping is €9, and free over €80.</div>'],
    ['Opening hours', '<div>Hi {name},</div><div><br></div><div>The shop is open Tuesday to Saturday, 10 to 17. You’re welcome to drop by and see the presses.</div>'],
    ['Riso price list', '<div>Hi {name},</div><div><br></div><div>I’ve attached our price list for riso printing. Tell me the size, the number of copies and how many colours, and I’ll send you an exact quote.</div>'],
  ])
    await post('app/command', { id: 'saved-replies', command: 'save', args: { text }, draft: { ...draft, written } })
}
const deliver = async (m: Mail) => {
  const query = new URLSearchParams({ from: m.from, to: m.to ?? SHOP })
  const res = await mf.dispatchFetch(B + '/cdn-cgi/local/email?' + query, { method: 'POST', body: mime(m, Date.now()) })
  if (!res.ok) throw new Error(m.id + ': ' + (await res.text()))
}
// Earlier mail with a few people, so People has something to say.
const HISTORY = [
  { from: 'jonas@fjordcoffee.example', name: 'Jonas Berg', subject: 'A label for our winter roast', text: 'Hi Maya,\n\nMira at Northloop sent me your way. Attached is the brief for our winter roast label.\n\nJonas', days: 97 },
  { from: 'jonas@fjordcoffee.example', name: 'Jonas Berg', subject: 'Paper samples arrived', text: 'The samples are here and the team likes the uncoated one best.\n\nJonas', days: 61 },
  { from: 'jonas@fjordcoffee.example', name: 'Jonas Berg', subject: 'Signed quote', text: 'The quote is signed. Looking forward to the first proofs.\n\nJonas', days: 24 },
  { from: 'mira@northloop.example', name: 'Mira Chen', subject: 'Photos from the opening', text: 'Here are the photos I promised. You look great in all of them.\n\nMira', days: 40 },
]
const mail = [...MAIL, ...HARD].filter((m) => !m.sent)
// Some mail is older than the apps, for “Run on mail you already have”.
const old = mail.filter((m) => ['paper-inv', 'cloud', 'refund-in', 'jonas', 'specimen', 'dinner', 'german'].includes(m.id))
for (const [i, h] of HISTORY.entries()) await deliver({ ...h, id: 'history-' + i, to: OWNER, expect: {} })
for (const m of old) await deliver(m)
const db = await mf.getD1Database('DB', 'powerbox')
const DAY = 86_400_000
for (const h of HISTORY) await db.prepare('UPDATE messages SET created_at=?, unread=0 WHERE subject=?').bind(Date.now() - h.days * DAY, h.subject).run()
// Two questions Maya sent that nobody has answered; the first is overdue.
const ask = async (to: string, subject: string, text: string) => {
  const { data: draft } = await post<{ id: string; version: number }>('draft/new', { from: OWNER, to, subject })
  await post('draft', { ...draft, from: OWNER, to, cc: '', bcc: '', subject, html: `<p>${text}</p>` })
  await post('send', { id: draft.id, force: true })
}
console.log(`${B}/__signin`)
if (!process.env.EMPTY) {
  await install()
  await ask('ingrid@holmaccounting.example', 'Which VAT rate for the workshop tickets?', 'Hi Ingrid, which VAT rate applies to the workshop tickets we sell in January? I need it to finish the invoices.')
  await ask('jonas@fjordcoffee.example', 'Proof for the 1 kg bags', 'Hi Jonas, here is the proof for the 1 kg bags. Can you approve it, or tell me what to change?')
  for (let i = 0; i < 60; i++) {
    const { results } = await db.prepare("SELECT key FROM app_storage WHERE app_id='follow-up' AND key LIKE 'wait:%'").all()
    if (results.length > 1) break
    await new Promise((r) => setTimeout(r, 1000))
  }
  await db.prepare("UPDATE app_storage SET value=json_set(value,'$.reminded',json('true'),'$.sent',?) WHERE app_id='follow-up' AND value LIKE '%VAT rate%'").bind(Date.now() - 6 * DAY).run()
  await db.prepare("UPDATE apps SET badge=1, badge_tone='warning' WHERE id='follow-up'").run()
  await db.prepare("DELETE FROM message_chips WHERE message_id IN (SELECT id FROM messages WHERE subject LIKE '%VAT rate%')").run()
  await db.prepare("INSERT INTO message_labels(message_id,label,app_id,created_at) SELECT id,'Follow up','follow-up',? FROM messages WHERE subject LIKE '%VAT rate%'").bind(Date.now()).run()
  // A few earlier purchases, so the chart has months to show.
  const months = [['Nordpapir', 2140], ['Ink Depot', 890.5], ['Nordpapir', 3310], ['Hostwell', 260], ['Ink Depot', 1475]] as const
  for (const [i, [vendor, amount]] of months.entries()) {
    const date = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 5 + i, 12)).toISOString().slice(0, 10)
    const item = { kind: 'receipt', vendor, amount, currency: 'EUR', date, description: 'Studio supplies', paid: true, messageId: 'earlier-' + i }
    await db.prepare("INSERT INTO app_storage(app_id,key,value,updated_at) VALUES ('receipts',?,?,?)").bind('r:earlier-' + i, JSON.stringify(item), Date.now()).run()
  }
  // Work in progress on the Deals board, one of them from a message.
  const store = (app: string, key: string, value: unknown) => db.prepare('INSERT OR REPLACE INTO app_storage(app_id,key,value,updated_at) VALUES (?,?,?,?)').bind(app, key, JSON.stringify(value), Date.now()).run()
  const label = await db.prepare("SELECT id,thread_id,created_at FROM messages WHERE subject='Signed quote'").first<{ id: string; thread_id: string; created_at: number }>()
  for (const [i, [title, who, amount, stage, days, closed]] of (
    [
      ['Winter roast label', 'Jonas Berg', 4200, 'Quote sent', 1, 0],
      ['Menus for Bistro Sol', 'Bistro Sol', 1850, 'Quote sent', 11, 0],
      ['Festival posters, 3 colours', 'Lea Holst', 6400, 'Talking', 2, 0],
      ['Wedding stationery', 'Amélie Tremblay', 980, 'Talking', 9, 0],
      ['School visit and workshop', 'Emil', null, 'New', 0, 0],
      ['Zine, 300 copies', 'Orbit Zine', 2300, 'New', 3, 0],
      ['Opening night flyers', 'Northloop', 1200, 'Won', 6, 1],
      ['Calendar 2027', 'Hostwell', 3000, 'Lost', 14, 1],
    ] as const
  ).entries()) {
    const last = Date.now() - days * DAY - 3_600_000
    const from = i === 0 && label ? { messageId: label.id, threadId: label.thread_id } : {}
    await store('deals', 'd:demo-' + i, { title, who, amount, stage, at: last, last, closed: closed ? last : null, ...from })
    if (i === 0 && label) await store('deals', 't:' + label.thread_id, 'demo-0')
  }
  await db.prepare("UPDATE apps SET badge=2, badge_tone='warning' WHERE id='deals'").run()
  // Four weeks of mail coming in, busiest on weekday mornings.
  const rhythm = []
  for (let day = 0; day < 28; day++) {
    const at = new Date(Date.now() - day * DAY)
    const weekday = (at.getUTCDay() + 6) % 7
    for (let hour = 0; hour < 24; hour++) {
      const usual = weekday > 4 ? (hour > 9 && hour < 20 ? 0.4 : 0.05) : hour < 6 ? 0.05 : hour < 12 ? 2.6 - Math.abs(hour - 9) * 0.6 : hour < 18 ? 1.3 - (hour === 14 ? 1 : 0) : 0.4
      for (let n = 0; n < Math.floor(usual + ((day * 7 + hour * 13) % 10) / 10); n++)
        rhythm.push(db.prepare("INSERT INTO app_storage(app_id,key,value,updated_at) VALUES ('mail-rhythm',?,'1',?)").bind(`m:${at.toISOString().slice(0, 10)}:${weekday}:${hour}:demo${n}`, Date.now()))
    }
  }
  await db.batch(rhythm)
  // The ledger covers the older mail too.
  await post('app/past', { id: 'receipts', days: 3650 })
}
if (!process.env.FEW) for (const m of mail.filter((m) => !old.includes(m))) await deliver(m)
if (!process.env.EMPTY && !process.env.FEW) {
  // The brief is written from today's mail, once the apps are through it.
  await post('app/command', { id: 'daily-brief', command: 'now' }).catch((e) => console.log('no brief:', String(e).slice(0, 200)))
}
console.log('all mail delivered')
