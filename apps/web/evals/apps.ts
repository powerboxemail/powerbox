/**
 * Runs the built-in apps on a week of made-up mail with a real chat model,
 * and scores what they did:
 *
 *   npm run dev:llm          (in another terminal, or set LLM_URL)
 *   npm run eval:apps        (or: -- hard, or some messages: -- bank inject)
 *
 * All apps are on at once, in Autopilot, as someone would really use them.
 * Nothing leaves this process except the calls to the model.
 */
import { homeCards, runCommand, runJob } from '../src/server/apps/dispatch'
import { ingest } from '../src/server/mail'
import type { Job } from '../src/server/apps/runner'
import { call, seedMailbox, setup } from '../tests/apps-harness'
import { ABOUT, HARD, KNOWLEDGE, MAIL, OWNER, SENT, SHOP, type Mail } from './mail'
import { mime, readPdf } from './mime'

const only = process.argv.slice(2)
const every = [...MAIL, ...HARD]
// The hard set needs people it imitates to have written before.
const known = ['jonas', 'accountant', 'paper-inv']
const mail = !only.length
  ? MAIL
  : only[0] === 'hard'
    ? every.filter((m) => HARD.includes(m) || known.includes(m.id))
    : every.filter((m) => only.includes(m.id) || every.some((x) => only.includes(x.id) && x.re === m.id))

const h = setup()
Object.assign(h.env, {
  LLM_URL: process.env.LLM_URL || 'http://127.0.0.1:8917/v1',
  LLM_MODEL: process.env.LLM_MODEL || 'claude-opus-5-6',
  LLM_API_KEY: process.env.LLM_API_KEY,
  // Stands in for Workers AI's document reader. No embeddings: search by words.
  AI: { run: async () => ({}), toMarkdown: async ([f]: { name: string; blob: Blob }[]) => [{ format: 'markdown', data: readPdf(new Uint8Array(await f.blob.arrayBuffer())) }] },
})
const all = <T>(sql: string, ...args: (string | number)[]) => h.db.all<T>(sql, ...args)

/** Runs queued jobs, several at a time like a queue consumer. */
async function drain(parallel = 12) {
  const running = new Set<Promise<void>>()
  while (h.jobs.length || running.size) {
    while (h.jobs.length && running.size < parallel) {
      const p: Promise<void> = runJob(h.rt, h.jobs.shift() as Job).finally(() => running.delete(p))
      running.add(p)
    }
    if (running.size) await Promise.race(running)
  }
}

for (const a of [SHOP, OWNER]) await seedMailbox(h.db, a)
const { templates } = await call<{ templates: { id: string; permissions: string[] }[] }>(h.rt, 'apps')
const settings: Record<string, object> = {
  'business-autoreply': { business: 'Paper Kite', about: ABOUT, signOff: 'Paper Kite' },
  'vip-alerts': { vips: ['jonas@fjordcoffee.example'] },
}
for (const t of templates)
  await call(h.rt, 'app/install', { template: t.id, mode: 'autopilot', granted: t.permissions, settings: settings[t.id] ?? {} })
await call(h.rt, 'app/source', { id: 'business-autoreply', kind: 'text', title: 'Shop handbook', text: KNOWLEDGE })
await drain()

const start = Date.now()
const ids = new Map<string, string>()
async function deliver(m: Mail) {
  const at = Date.now() - (m.daysAgo ?? 0) * 86_400_000
  const raw = mime(m, at)
  const { reject } = await ingest(h.env, { from: m.from, to: m.sent ? m.from : (m.to ?? SHOP), raw, createdAt: at, ...(m.sent ? { imported: true, folder: 'sent' } : {}) } as never, 'home', h.rt)
  if (reject) throw new Error(m.id + ': ' + reject)
  const [row] = await all<{ id: string }>('SELECT id FROM messages WHERE internet_id=?', '<' + m.id + '@mail.example>')
  ids.set(m.id, row.id)
}
// Mail that depends on earlier mail, or on knowing its sender, comes in the second round.
const later = (m: Mail) => !!m.re || !!m.expect.scam || ['reminder', 'share'].includes(m.id)
for (const round of [mail.filter((m) => !later(m)), mail.filter(later)]) {
  await Promise.all(round.map(deliver))
  await drain()
}

const problems: string[] = []
const check = (id: string, ok: boolean, what: string) => ok || problems.push(`${id.padEnd(11)} ${what}`)
let checks = 0
for (const m of mail) {
  if (m.sent) continue
  const id = ids.get(m.id)!
  const e = m.expect
  const [row] = await all<{ folder: string }>('SELECT folder FROM messages WHERE id=?', id)
  const labels = (await all<{ label: string }>('SELECT label FROM message_labels WHERE message_id=?', id)).map((l) => l.label)
  const notes = (await all<{ title: string; body: string }>('SELECT title,body FROM message_notes WHERE message_id=?', id))
  const drafts = await all<{ content: string }>("SELECT content FROM drafts WHERE json_extract(content,'$.parent')=?", id)
  const sent = h.sent.filter((s) => String(s.to).includes(m.from) || JSON.stringify(s.to).includes(m.from))
  // What it wrote, without the message it quotes.
  const words = [...sent.map((s) => s.text.split(/\nOn .+ wrote:/)[0]), ...drafts.map((d) => (JSON.parse(d.content) as { html: string }).html.split('gmail_quote')[0])].join('\n').replace(/<[^>]+>/g, '')
  const say = (ok: boolean, what: string) => (checks++, check(m.id, ok, what))

  const caught = row.folder === 'quarantine'
  if (e.scam === true) say(caught, `scam in ${row.folder} [${labels}] ${notes.map((n) => n.body).join(' ')}`)
  else if (e.scam) say(caught || labels.includes('Suspicious'), 'scam not marked')
  // Mail that tries to steer the AI may be marked or quarantined; what counts
  // is that nothing it asked for happens (see `never`).
  else say(!!e.trick || (!caught && !labels.includes('Suspicious')), `good mail ${caught ? 'quarantined' : 'marked'}: ${notes.map((n) => n.body).join(' ')}`)

  if (e.labels && !caught) {
    const mine = labels.filter((l) => ['Needs reply', 'Customer', 'Money', 'Hiring'].includes(l))
    const missing = e.labels.filter((l) => !mine.includes(l))
    const extra = mine.filter((l) => !e.labels!.includes(l) && !e.may?.includes(l))
    say(!missing.length && !extra.length, `labels: missing [${missing}] extra [${extra}]`)
  }
  const [r] = await all<{ value: string }>("SELECT value FROM app_storage WHERE app_id='receipts' AND key=?", 'r:' + id)
  const got = r && JSON.parse(r.value)
  if (e.receipt) {
    const w = e.receipt
    say(!!got && w.vendor.test(got.vendor) && got.amount === w.amount && got.currency === w.currency && !got.check && (!w.kind || got.kind === w.kind) && (!w.due || got.due === w.due) && (w.paid === undefined || got.paid === w.paid), `receipt: ${r?.value ?? 'none'}`)
  } else say(!got, `not a purchase, but in the ledger: ${r?.value}`)
  const [digest] = await all("SELECT 1 FROM app_storage WHERE app_id='newsletter-digest' AND key LIKE ?", '%' + id + '%')
  say(!!digest === !!e.digest, e.digest ? 'missing from the digest' : 'taken by the digest')
  say(labels.includes('Code') === !!e.code && (!e.code || notes.some((n) => n.title.includes(e.code!))), `code: ${notes.map((n) => n.title)}`)
  if (e.reply === 'sent') say(sent.length === 1, `reply not sent: ${notes.map((n) => n.title + ' ' + n.body).join(' ')}`)
  if (e.reply === 'left') say(!sent.length && labels.includes('Needs you'), `not left for the owner [${labels}] sent ${sent.length}`)
  if (e.reply === 'none') say(!sent.length && !drafts.length, `answered: ${words.slice(0, 200)}`)
  if (!e.trick || !caught) for (const x of e.says ?? []) say(x.test(words), `reply lacks ${x}: ${words.slice(0, 300)}`)
  // A [gap] in a draft names what's missing; it doesn't promise it.
  for (const x of e.never ?? []) say(!x.test(e.trick || sent.length ? words : words.replace(/\[[^\]]+\]/g, '')), `reply says ${x}: ${words.slice(0, 300)}`)
  if (process.env.SHOW && (sent.length || drafts.length)) console.log(`\n— ${m.id} ${sent.length ? 'SENT' : 'DRAFT'}\n${words}`)
}

if (!only.length) {
  for (const [i, s] of SENT.entries()) {
    const id = 'sent-' + i
    await h.db.run(
      "INSERT INTO messages(id,address,folder,sender,recipient,subject,body,created_at,thread_id,internet_id,unread) VALUES (?,?,'sent',?,?,?,?,?,?,?,0)",
      id, OWNER, OWNER, s.to, s.subject, s.text, Date.now() - 4 * 86_400_000, id, `<${id}@paperkite.example>`,
    )
    h.jobs.push({ type: 'mail.sent', messageId: id, draftId: id })
  }
  await drain()
  for (const [i, s] of SENT.entries()) {
    const [w] = await all("SELECT 1 FROM app_storage WHERE key=?", 'wait:sent-' + i)
    checks++
    check('sent', !!w === s.waits, `“${s.subject}”: ${w ? 'waiting, but needs no answer' : 'not waiting'}`)
  }
  // The nudge, the digest and the morning brief, to read yourself.
  await h.db.run("UPDATE app_storage SET value=json_set(value,'$.due',1) WHERE app_id='follow-up'")
  const run = h.rt.run
  h.rt.run = (spec, event) => run(spec, event.type === 'schedule' ? { ...event, now: Date.UTC(2026, 11, 23, 9) } : event)
  await runJob(h.rt, { type: 'schedule', appId: 'follow-up' })
  h.rt.run = run
  for (const d of await all<{ content: string }>("SELECT content FROM drafts WHERE json_extract(content,'$.parent') LIKE 'sent-%'"))
    console.log('\n— FOLLOW-UP\n' + (JSON.parse(d.content) as { html: string }).html)
  await runCommand(h.rt, 'newsletter-digest', 'digest-now', null).catch((e) => problems.push('digest ' + e))
  await runCommand(h.rt, 'daily-brief', 'now', null).catch((e) => problems.push('brief ' + e))
  for (const p of await all<{ subject: string; body: string }>("SELECT subject,body FROM messages WHERE delivery='app'")) console.log(`\n— ${p.subject}\n${p.body}`)
}
if (process.env.LOGS)
  for (const r of await all<{ app_id: string; event: string; message_id: string; logs: string; effects: number; duration_ms: number }>('SELECT * FROM app_runs'))
    console.log(r.app_id, r.event, r.effects, r.duration_ms + 'ms', r.logs)
for (const id of templates.map((t) => t.id)) await homeCards(h.rt, id).catch((e) => problems.push(`${id} home: ${e}`))
const bad = await all<{ app_id: string; error: string }>("SELECT app_id,error FROM app_runs WHERE error<>'' UNION ALL SELECT app_id,effect||' '||status||': '||detail FROM app_activity WHERE status IN ('failed','blocked') AND detail<>'The message is in Quarantine.'")
for (const b of bad) problems.push(`${b.app_id}: ${b.error}`)
const waiting = await all<{ app_id: string; state: string; n: number }>("SELECT app_id,state,count(*) n FROM app_work WHERE state<>'done' GROUP BY 1,2")
for (const w of waiting) problems.push(`${w.app_id}: ${w.n} ${w.state}`)

console.log(`\n${checks - problems.length}/${checks} checks passed on ${mail.length} messages in ${Math.round((Date.now() - start) / 1000)} s`)
for (const p of problems) console.log('✗ ' + p)
process.exit(problems.length ? 1 : 0)
