import type { Card, CommandArgs, EventName, MailEvent, OutgoingDraft, WritingDraft } from '@powerbox/powerapps'
import { Problem } from '../access'
import { purgeMessages } from '../actions'
import { getDraft, recipients, type DraftRecord } from '../drafts'
import { htmlToText } from '../html'
import { announce } from '../live'
import { ownPart } from '../../own-part'
import type { Writing } from '../../apps-model'
import { countAiCall } from '../limits'
import { stillCurrent, programEnabled } from './enabled'
import { chat, hasAi } from './ai'
import { config, countUsage } from './config'
import { applyEffects, effectSchema, type Outcome } from './effects'
import { loadMailEvents } from './events'
import { indexSource } from './knowledge'
import { resumePast, stepPast } from './past'
import { GATE_MS, invoke, type AppsRuntime, type Job } from './runner'
import { hiddenIn } from './places'
import { messagesIn } from './view'
import { claim, dueWork, finish, pruneWork } from './work'
import { appRow, enabledApps, has, inScope, specOf, type AppSpec } from './store'

/** Apps that handle `event` for mail to `address`, unless Powerapps are paused. */
export async function appsFor(rt: AppsRuntime, event: EventName, address?: string) {
  const settings = await config(rt.db)
  // Without the Worker Loader (Workers Free plan) apps can't run, so mail
  // carries on as if none were installed.
  if (settings.paused === '1' || !rt.env.LOADER) return { apps: [] as AppSpec[], settings }
  const apps = (await enabledApps(rt.env, rt.db)).filter(
    (a) => a.manifest.events.includes(event) && (!address || inScope(a.addresses, address)),
  )
  return { apps, settings }
}

async function mailFor(rt: AppsRuntime, spec: AppSpec, messageId: string) {
  return (await loadMailEvents(rt.db, 'm.id=?', [messageId], has(spec, 'mail.read'), 1))[0] ?? null
}

/** A copy of the event without body text, for apps without mail.read. */
export const forApp = (spec: AppSpec, mail: MailEvent): MailEvent =>
  has(spec, 'mail.read') ? mail : { ...mail, text: '', links: [] }

export type GateDecision = {
  folder: 'inbox' | 'archive' | 'quarantine'
  results: { spec: AppSpec; effects: unknown[] }[]
  /** Whether apps that don't gate still need to see the message. */
  more: boolean
}

/**
 * Runs gate apps on a message that isn't stored yet. Each gets GATE_MS; a
 * slow or failing app is skipped, so mail is never held up or lost. Returns
 * the folder the message should be stored in.
 */
export async function runGate(rt: AppsRuntime, mail: MailEvent): Promise<GateDecision> {
  const { apps, settings } = await appsFor(rt, 'mail.received', mail.address)
  const gates = apps.filter((a) => a.manifest.gate)
  const results = await Promise.all(
    gates.map(async (spec) => {
      const result = await invoke(
        rt,
        spec,
        { type: 'mail.received', mail: forApp(spec, mail) },
        { timeoutMs: GATE_MS, messageId: mail.id, timezone: settings.timezone },
      )
      return { spec, effects: result.effects }
    }),
  )
  let folder: GateDecision['folder'] = 'inbox'
  for (const { spec, effects } of results) {
    if (spec.mode === 'dry-run' || !has(spec, 'mail.organize') || !effects.length) continue
    if (!(await stillCurrent(rt.db, spec))) continue
    for (const raw of effects) {
      const parsed = effectSchema.safeParse(raw)
      if (!parsed.success) continue
      const e = parsed.data
      if (e.type !== 'move' || (e.messageId && e.messageId !== mail.id)) continue
      if (e.folder === 'quarantine') folder = 'quarantine'
      else if (e.folder === 'archive' && folder === 'inbox') folder = 'archive'
    }
  }
  return { folder, results, more: apps.some((a) => !a.manifest.gate) }
}

/** Whether any enabled app handles `event`, or learns from this draft. */
export async function wants(rt: AppsRuntime, event: EventName, draftId?: string) {
  if (draftId) {
    const [drafted] = await rt.db.all('SELECT 1 FROM app_drafts WHERE draft_id=?', draftId)
    if (drafted) return true
  }
  const { apps } = await appsFor(rt, event)
  return apps.length > 0
}

/** Applies gate apps' effects once the message is stored. */
export async function finishGate(rt: AppsRuntime, mail: MailEvent, decision: GateDecision) {
  for (const { spec, effects } of decision.results)
    if (effects.length) await applyEffects(rt, spec, { type: 'mail.received', mail }, effects, { initialFolder: 'inbox' })
}

/** Runs apps on one event. Work on a message is claimed, so it's done once. */
async function runEach(
  rt: AppsRuntime,
  apps: AppSpec[],
  type: EventName,
  messageId: string | null,
  build: (spec: AppSpec) => Promise<Record<string, unknown> | null>,
  timezone: string,
) {
  let changed = false
  await Promise.all(
    // One app's failure must not make the job retry, which would run every
    // app again and repeat their replies and notifications.
    apps.map(async (spec) => {
      try {
        const event = await build(spec)
        if (!event) return
        const work = messageId ? { app: spec.id, event: type, message: messageId } : null
        if (work && !(await claim(rt.db, work))) return
        const result = await invoke(rt, spec, { type, ...event } as never, { messageId, timezone })
        // Settled before the effects apply: if this Worker stops halfway, a
        // reply may be missing, but it's never sent twice.
        if (work) await finish(rt, spec, work, result)
        const mail = (event.mail as MailEvent | undefined) ?? null
        if (!result.effects.length) return
        const { outcomes } = await applyEffects(rt, spec, { type, mail }, result.effects)
        changed ||= outcomes.some((o) => o.status === 'applied' || o.status === 'downgraded')
      } catch {
        console.error('powerbox app run failed', spec.id, type)
      }
    }),
  )
  // Labels and drafts show up in open tabs now, instead of on their next refresh.
  if (changed) await announce(rt.env, 'change')
}

/** Background work, from the queue or after a response. */
export async function runJob(rt: AppsRuntime, job: Job) {
  if (!(await programEnabled(rt.db))) return
  switch (job.type) {
    case 'mail.received':
    case 'mail.review':
    case 'mail.sent': {
      const [row] = await rt.db.all<{ address: string; folder: string }>(
        'SELECT address,folder FROM messages WHERE id=?',
        job.messageId,
      )
      if (!row) return
      // Quarantined mail is held back from every app but the gate apps that
      // checked it, so nothing drafts or replies to a likely scam.
      if (job.type !== 'mail.sent' && row.folder === 'quarantine') return
      const { apps, settings } = await appsFor(rt, job.type, row.address)
      const targets = apps.filter(
        (a) => (job.type !== 'mail.received' || !a.manifest.gate) && (!job.appId || a.id === job.appId),
      )
      await runEach(rt, targets, job.type, job.messageId, async (spec) => {
        const mail = await mailFor(rt, spec, job.messageId)
        // A second try doesn't know the draft any more (see work.ts).
        if (mail && job.type === 'mail.sent' && job.draftId !== job.messageId) mail.draftId = job.draftId
        return mail ? { mail } : null
      }, settings.timezone)
      if (job.type === 'mail.sent' && !job.appId)
        await learnFromSend(rt, job.draftId, job.messageId).catch(() => console.error('powerbox could not learn from a sent draft'))
      return
    }
    case 'schedule': {
      const { apps, settings } = await appsFor(rt, 'schedule')
      const spec = apps.find((a) => a.id === job.appId)
      if (!spec) return
      await runEach(rt, [spec], 'schedule', null, async () => ({}), settings.timezone)
      return
    }
    case 'past':
      await stepPast(rt, job.id)
      return
    case 'knowledge':
      await indexSource(rt.env, rt.db, job.sourceId)
      return
    case 'learn':
      await learn(rt, job.draftId, job.sent)
      return
  }
}

/** Queues learning when the owner sends a draft an app wrote. */
async function learnFromSend(rt: AppsRuntime, draftId: string, messageId: string) {
  const [row] = await rt.db.all<{ body: string }>('SELECT body FROM messages WHERE id=?', messageId)
  if (row) await learn(rt, draftId, row.body)
}

const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []

/** Share of words that changed between two texts, from 0 to 1. */
export function changeRatio(before: string, after: string) {
  const a = words(before)
  const b = words(after)
  if (!a.length && !b.length) return 0
  const counts = new Map<string, number>()
  for (const w of a) counts.set(w, (counts.get(w) ?? 0) + 1)
  let common = 0
  for (const w of b) {
    const n = counts.get(w) ?? 0
    if (n > 0) {
      common++
      counts.set(w, n - 1)
    }
  }
  return 1 - (2 * common) / (a.length + b.length)
}

/**
 * Compares an app's draft with what the owner actually sent and keeps up to
 * three lessons, so the app's next drafts need fewer edits.
 */
export async function learn(rt: AppsRuntime, draftId: string, sent: string) {
  const { db } = rt
  const [draft] = await db.all<{ app_id: string; original: string; message_id: string }>(
    'SELECT app_id,original,message_id FROM app_drafts WHERE draft_id=?',
    draftId,
  )
  if (!draft) return
  await db.run('DELETE FROM app_drafts WHERE draft_id=?', draftId)
  // The quoted original follows the reply; only the owner's part matters.
  const final = sent.split(/\n\s*On .{5,120} wrote:\s*\n/)[0].trim()
  if (changeRatio(draft.original, final) < 0.08) return
  const row = await appRow(db, draft.app_id).catch(() => null)
  if (!row || row.mode === 'off') return
  const spec = await specOf(rt.env, row)
  if (!has(spec, 'ai')) return
  const { 'model.text': model, provider, paused } = await config(db)
  if (paused === '1' || !hasAi(rt.env, provider)) return
  const known = await db.all<{ fact: string }>('SELECT fact FROM app_memory WHERE app_id=? ORDER BY created_at DESC LIMIT 50', spec.id)
  try {
    await countAiCall(rt.env, db, spec.id, spec.aiDailyLimit)
  } catch {
    // Past the workspace's AI limit, this edit isn't learned from.
    return
  }
  const result = await chat(rt.env, model, {
    system:
      'An assistant drafted an email reply and the owner edited it before sending. Find durable lessons for future drafts: facts the owner corrected, rules about what to say or avoid, and style preferences. Skip one-off details about this customer. Answer only with JSON {"lessons": ["short imperative sentence", ...]} with at most 3 lessons, or an empty list.',
    prompt: `Lessons already known:\n${known.map((k) => '- ' + k.fact).join('\n') || '(none)'}\n\nDraft:\n${draft.original.slice(0, 6000)}\n\nSent:\n${final.slice(0, 6000)}`,
    json: true,
    maxTokens: 400,
    temperature: 0,
  }, { db, provider, purpose: 'learning' }).catch(() => null)
  if (!result || !(await stillCurrent(db, spec))) return
  await countUsage(db, spec.id, { tokens: result.tokens })
  let lessons: unknown[] = []
  try {
    const parsed = JSON.parse(result.text.replace(/^[^{]*/, '').replace(/[^}]*$/, '')) as { lessons?: unknown[] }
    lessons = Array.isArray(parsed.lessons) ? parsed.lessons : []
  } catch {
    return
  }
  const seen = new Set(known.map((k) => k.fact.toLowerCase()))
  for (const lesson of lessons.slice(0, 3)) {
    const fact = String(lesson ?? '').trim().slice(0, 500)
    if (!fact || seen.has(fact.toLowerCase())) continue
    seen.add(fact.toLowerCase())
    await db.run(
      "INSERT INTO app_memory(id,app_id,fact,origin,source,created_at) VALUES (?,?,?,'learned',?,?)",
      crypto.randomUUID(),
      spec.id,
      fact,
      draft.message_id,
      Date.now(),
    )
  }
}

/** Addresses in a field, leaving out ones still being typed. */
const typedRecipients = (field: string) => [
  ...new Set(
    field.split(/[,;]/).flatMap((part) => {
      try {
        return recipients(part)
      } catch {
        return []
      }
    }),
  ),
]

/**
 * A draft as an app sees it: its text only with `mail.read`, and the message
 * it answers only when that's in the app's addresses. `strict` refuses
 * addresses that aren't valid, as sending does; otherwise they're left out.
 */
async function outgoingFor(
  rt: AppsRuntime,
  spec: AppSpec,
  draft: DraftRecord,
  draftId: string,
  strict: boolean,
): Promise<OutgoingDraft> {
  const found = draft.parent ? await mailFor(rt, spec, draft.parent) : null
  const parent = found && inScope(spec.addresses, found.address) ? found : null
  const list = strict ? recipients : typedRecipients
  const reads = has(spec, 'mail.read')
  return {
    draftId,
    from: draft.from,
    to: list(draft.to),
    cc: list(draft.cc),
    bcc: list(draft.bcc),
    subject: draft.subject,
    text: reads ? htmlToText(draft.html).slice(0, 20_000) : '',
    written: reads ? htmlToText(ownPart(draft.html)).slice(0, 20_000) : '',
    attachments: draft.attachments.map((a) => a.name),
    parent: parent ? forApp(spec, parent) : null,
  }
}

/** One of `owner`'s drafts as `spec` sees it, while it's still being written. */
export async function appDraft(rt: AppsRuntime, spec: AppSpec, owner: string, draftId: string) {
  return outgoingFor(rt, spec, await getDraft(rt.db, owner, draftId), draftId, false)
}

/** What `spec` sees of a message on screen: its text only with `mail.read`. */
async function writingFor(rt: AppsRuntime, spec: AppSpec, w: Writing): Promise<WritingDraft> {
  const found = w.parent ? await mailFor(rt, spec, w.parent) : null
  const reads = has(spec, 'mail.read')
  return {
    draftId: w.id,
    from: w.from,
    to: typedRecipients(w.to),
    cc: typedRecipients(w.cc),
    bcc: typedRecipients(w.bcc),
    subject: w.subject,
    written: reads ? htmlToText(ownPart(w.written)).slice(0, 20_000) : '',
    selection: reads ? htmlToText(w.selection).slice(0, 20_000) : '',
    attachments: w.attachments,
    parent: found && inScope(spec.addresses, found.address) ? found : null,
  }
}

/** Runs beforeSend apps on a draft. Returns warnings that should stop the send. */
export async function beforeSend(rt: AppsRuntime, owner: string, draftId: string) {
  const draft = await getDraft(rt.db, owner, draftId)
  const { apps, settings } = await appsFor(rt, 'mail.beforeSend', draft.from.toLowerCase())
  if (!apps.length) return []
  const warnings: { app: string; name: string; message: string }[] = []
  await Promise.all(
    apps.map(async (spec) => {
      const outgoing = await outgoingFor(rt, spec, draft, draftId, true)
      const result = await invoke(rt, spec, { type: 'mail.beforeSend', draft: outgoing }, { timezone: settings.timezone })
      const applied = await applyEffects(rt, spec, { type: 'mail.beforeSend' }, result.effects)
      for (const message of applied.warnings) warnings.push({ app: spec.id, name: spec.name, message })
    }),
  )
  return warnings
}

/**
 * Queues what's due: apps' schedules, work to try again, and runs on past
 * mail that paused. Called by the cron trigger.
 */
export async function dueSchedules(rt: AppsRuntime, now = Date.now()) {
  const { apps, settings } = await appsFor(rt, 'schedule')
  if (settings.paused !== '1' && rt.env.LOADER) {
    await dueWork(rt, now)
    await resumePast(rt, now)
  }
  for (const spec of apps) {
    const every = (spec.manifest.schedule?.every ?? 60) * 60_000
    const [row] = await rt.db.all<{ at: number | null }>(
      "SELECT max(at) at FROM app_runs WHERE app_id=? AND event='schedule'",
      spec.id,
    )
    // Started a little early so a 5-minute cron doesn't drift past the slot.
    if (row?.at && now - row.at < every - 60_000) continue
    await rt.enqueue({ type: 'schedule', appId: spec.id })
  }
}

/** Runs one command. Effects apply; cards come back for the owner to see. */
export async function runCommand(
  rt: AppsRuntime,
  appId: string,
  commandId: string,
  messageId: string | null,
  args: CommandArgs = {},
  writing: Writing | null = null,
) {
  const spec = await specOf(rt.env, await appRow(rt.db, appId))
  if (spec.mode === 'off') throw new Problem(409, `${spec.name} is off. Turn it on to use its commands.`)
  const command = spec.manifest.commands?.find((c) => c.id === commandId)
  if (!command) throw new Problem(404, 'Unknown command.')
  let mail: MailEvent | null = null
  if (messageId) {
    mail = await mailFor(rt, spec, messageId)
    if (!mail || !inScope(spec.addresses, mail.address)) throw new Problem(403, `${spec.name} can’t act on this address.`)
  } else if (command.context === 'message') throw new Problem(400, 'Open a conversation to run this command.')
  if (writing && !inScope(spec.addresses, writing.from)) throw new Problem(403, `${spec.name} isn’t set up for ${writing.from || 'this address'}.`)
  if (!writing && command.context === 'compose') throw new Problem(400, 'Run this from a message you’re writing.')
  const draft = writing && (await writingFor(rt, spec, writing))
  const { timezone } = await config(rt.db)
  const result = await invoke(rt, spec, { type: 'command', command: { id: commandId, mail, args, draft } }, { messageId, timezone })
  const applied = await applyEffects(rt, spec, { type: 'command', mail, writing: !!draft }, result.effects)
  // Commands may also write to storage as they run.
  await rt.db.run('DELETE FROM app_panel_cache WHERE app_id=?', spec.id)
  return { cards: applied.cards, outcomes: applied.outcomes.map(summarize), writes: applied.writes, error: result.error ?? null }
}

export const summarize = (o: Outcome) => ({ type: o.effect.type, status: o.status, detail: o.detail })

type Links = Record<string, { threadId: string; folder: string }>

/**
 * Where the rows of an app's cards lead: the conversation of each message
 * that's still there and in the app's addresses.
 */
async function linksOf(rt: AppsRuntime, spec: AppSpec, cards: Card[]) {
  const links: Links = {}
  const ids = [
    ...new Set(
      cards.flatMap((c) => [...[...(c.table?.rows ?? []), ...(c.list?.items ?? [])].flatMap((r) => (r.messageId ? [r.messageId] : [])), ...(c.view ? messagesIn(c.view.html) : [])]),
    ),
  ]
  for (let i = 0; i < ids.length; i += 80) {
    const batch = ids.slice(i, i + 80)
    for (const m of await rt.db.all<{ id: string; thread_id: string; folder: string; address: string }>(
      `SELECT id,thread_id,folder,address FROM messages WHERE id IN (${batch.map(() => '?').join(',')})`,
      ...batch,
    ))
      if (inScope(spec.addresses, m.address)) links[m.id] = { threadId: m.thread_id, folder: m.folder }
  }
  return links
}

/** What one of the app's widgets shows, on Home or floating. */
export async function widgetCards(rt: AppsRuntime, appId: string, widget: string) {
  const spec = await specOf(rt.env, await appRow(rt.db, appId))
  if (!spec.manifest.widgets?.some((w) => w.id === widget)) throw new Problem(404, `${spec.name} doesn’t have this widget any more.`)
  if (spec.mode === 'off') throw new Problem(409, `${spec.name} is off.`)
  if (!rt.env.LOADER) return { cards: [] as Card[], links: {}, error: null }
  const { timezone } = await config(rt.db)
  const result = await invoke(rt, spec, { type: 'widget', widget: { id: widget } }, { timezone, quiet: true })
  const { cards } = await applyEffects(rt, spec, { type: 'widget' }, result.effects, { record: false, dryRun: true })
  return { cards, links: await linksOf(rt, spec, cards), error: result.error ?? null }
}

/**
 * What apps show while someone writes. They only see the message once its
 * Apps menu is opened, not while it's typed.
 */
export async function composeCards(rt: AppsRuntime, writing: Writing, email: string) {
  const [{ apps, settings }, hidden] = await Promise.all([appsFor(rt, 'compose', writing.from.toLowerCase()), hiddenIn(rt.db, email, 'compose')])
  const items = await Promise.all(
    apps
      .filter((spec) => !hidden.has(spec.id))
      .map(async (spec): Promise<PanelItem> => {
        const draft = await writingFor(rt, spec, writing)
        const result = await invoke(rt, spec, { type: 'compose', draft }, { timezone: settings.timezone, quiet: true })
        const { cards } = await applyEffects(rt, spec, { type: 'compose' }, result.effects, { record: false, dryRun: true })
        return { ...about(spec), cards, links: await linksOf(rt, spec, cards), error: result.error ?? null }
      }),
  )
  return items.filter((i) => i.cards.length || i.error)
}

/** What the app shows on its own page. */
export async function homeCards(rt: AppsRuntime, appId: string) {
  const spec = await specOf(rt.env, await appRow(rt.db, appId))
  if (!spec.manifest.events.includes('home') || spec.mode === 'off' || !rt.env.LOADER) return { cards: [] as Card[], links: {}, error: null }
  const { timezone } = await config(rt.db)
  const result = await invoke(rt, spec, { type: 'home' }, { timezone, quiet: true })
  const { cards } = await applyEffects(rt, spec, { type: 'home' }, result.effects, { record: false, dryRun: true })
  return { cards, links: await linksOf(rt, spec, cards), error: result.error ?? null }
}

const PANEL_TTL_MS = 10 * 60_000

/** Who a panel group is from, as the reader shows it. */
const about = (spec: AppSpec) => ({ app: spec.id, name: spec.name, icon: spec.manifest.icon ?? null, gate: !!spec.manifest.gate })

type PanelItem = ReturnType<typeof about> & { cards: Card[]; links: Links; error: string | null }

/**
 * Cards apps show beside a message, cached briefly. Apps `email` hid there
 * don't run.
 */
export async function panelCards(rt: AppsRuntime, messageId: string, email?: string) {
  const [row] = await rt.db.all<{ address: string }>('SELECT address FROM messages WHERE id=?', messageId)
  if (!row) throw new Problem(404, 'Message unavailable.')
  const [{ apps, settings }, hidden] = await Promise.all([
    appsFor(rt, 'panel', row.address),
    email ? hiddenIn(rt.db, email, 'side') : new Set<string>(),
  ])
  const out: PanelItem[] = []
  await Promise.all(
    apps.map(async (spec) => {
      if (hidden.has(spec.id)) return
      const add = async (cards: Card[], error: string | null) => {
        if (cards.length || error) out.push({ ...about(spec), cards, links: await linksOf(rt, spec, cards), error })
      }
      const [cached] = await rt.db.all<{ cards: string; hash: string; at: number }>(
        'SELECT cards,hash,at FROM app_panel_cache WHERE app_id=? AND message_id=?',
        spec.id,
        messageId,
      )
      if (cached && cached.hash === spec.hash && Date.now() - cached.at < PANEL_TTL_MS) return add(JSON.parse(cached.cards) as Card[], null)
      const mail = await mailFor(rt, spec, messageId)
      if (!mail) return
      const result = await invoke(rt, spec, { type: 'panel', mail }, { messageId, timezone: settings.timezone })
      const applied = await applyEffects(rt, spec, { type: 'panel', mail }, result.effects, { record: false, dryRun: true })
      await rt.db.run(
        `INSERT INTO app_panel_cache(app_id,message_id,hash,cards,at) VALUES (?,?,?,?,?)
        ON CONFLICT(app_id,message_id) DO UPDATE SET hash=excluded.hash, cards=excluded.cards, at=excluded.at`,
        spec.id,
        messageId,
        spec.hash,
        JSON.stringify(result.error ? [] : applied.cards),
        Date.now(),
      )
      await add(applied.cards, result.error ?? null)
    }),
  )
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

/** Daily housekeeping: expired quarantine, old logs, stale caches, refreshes. */
export async function housekeeping(rt: AppsRuntime, now = Date.now(), refresh = true) {
  const { db, env } = rt
  const settings = await config(db)
  const days = Math.max(1, Number(settings['quarantine.days']) || 30)
  // Counted from when mail entered Quarantine (older rows: from arrival).
  const expired = await db.all<{ id: string; raw_key: string | null; content_key: string | null }>(
    "SELECT id,raw_key,content_key FROM messages WHERE folder='quarantine' AND coalesce(held_at,created_at)<? LIMIT 500",
    now - days * 86_400_000,
  )
  await purgeMessages(env, db, expired)
  await db.run('DELETE FROM app_runs WHERE at<?', now - 30 * 86_400_000)
  await db.run('DELETE FROM app_activity WHERE at<?', now - 90 * 86_400_000)
  await db.run('DELETE FROM app_notifications WHERE at<?', now - 60 * 86_400_000)
  await db.run('DELETE FROM app_panel_cache WHERE at<?', now - PANEL_TTL_MS)
  await pruneWork(db, now)
  await db.run('DELETE FROM app_storage WHERE expires_at IS NOT NULL AND expires_at<?', now)
  await db.run('DELETE FROM app_ai_usage WHERE day<?', new Date(now - 120 * 86_400_000).toISOString().slice(0, 10))
  await db.run('DELETE FROM app_usage WHERE day<?', new Date(now - 120 * 86_400_000).toISOString().slice(0, 10))
  await db.run('DELETE FROM app_drafts WHERE created_at<? AND draft_id NOT IN (SELECT id FROM drafts)', now - 86_400_000)
  if (!refresh || settings.paused === '1') return { quarantinePurged: expired.length, refreshed: 0 }
  const due = await db.all<{ id: string }>(
    `SELECT id FROM app_sources WHERE refresh_hours IS NOT NULL AND status IN ('ready','failed')
    AND (refreshed_at IS NULL OR refreshed_at < ? - refresh_hours*3600000) LIMIT 20`,
    now,
  )
  for (const s of due) await rt.enqueue({ type: 'knowledge', sourceId: s.id })
  return { quarantinePurged: expired.length, refreshed: due.length }
}
