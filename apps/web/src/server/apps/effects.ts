import { z } from 'zod'
import type { Card, Effect, EventName, MailEvent, Permission, Tone } from '@powerbox/powerapps'
import { Problem } from '../access'
import { accountForAddress, transportFor } from '../accounts'
import { deleteDraft, getDraft, newDraft, recipients, saveDraft, sendStoredDraft } from '../drafts'
import { escapeHtml, sanitizeHtml, textToHtml } from '../html'
import { loadContent, messageRow } from '../content'
import type { AppsRuntime } from './runner'
import { stillCurrent } from './enabled'
import { putValue } from './host'
import { has, inScope, type AppSpec } from './store'
import { viewHtml } from './view'

const tone = z.enum(['info', 'success', 'warning', 'danger'])
const id = z.string().max(600).optional()
const text = (max: number) => z.string().max(max)

const args = z.record(z.string().max(40), z.union([z.string().max(1000), z.number(), z.boolean(), z.null()]))
const action = z.object({
  label: text(60).min(1),
  command: text(40),
  args: args.optional(),
  confirm: text(300).optional(),
  tone: z.enum(['default', 'danger']).optional(),
})
const table = z.object({
  columns: z.array(z.object({ key: text(40), label: text(60), align: z.enum(['start', 'end']).optional() })).min(1).max(8),
  rows: z
    .array(z.object({ cells: z.record(z.string().max(40), text(500)), messageId: id, actions: z.array(action).max(4).optional() }))
    .max(500),
  empty: text(300).optional(),
})

const list = z.object({
  items: z
    .array(
      z.object({
        title: text(300),
        detail: text(500).optional(),
        tag: z.object({ label: text(40), tone: tone.optional() }).optional(),
        messageId: id,
        check: z.object({ done: z.boolean(), command: text(40), args: args.optional() }).optional(),
        actions: z.array(action).max(3).optional(),
      }),
    )
    .max(200),
  empty: text(300).optional(),
})

const card = z.object({
  title: text(200),
  body: text(4000).optional(),
  tone: tone.optional(),
  quiet: z.boolean().optional(),
  fields: z.array(z.object({ label: text(120), value: text(1000) })).max(50).optional(),
  copy: text(200).optional(),
  stats: z.array(z.object({ label: text(60), value: text(60), hint: text(120).optional() })).max(6).optional(),
  list: list.optional(),
  bars: z.array(z.object({ label: text(40), value: z.number().finite().min(0), text: text(60).optional() })).max(24).optional(),
  table: table.optional(),
  ask: z.object({ label: text(80).min(1), command: text(40), button: text(30).optional(), placeholder: text(120).optional(), args: args.optional() }).optional(),
  view: z.object({ html: text(200_000) }).optional(),
  actions: z.array(action).max(6).optional(),
  download: z.object({ name: text(120), type: text(100), content: text(2_000_000) }).optional(),
})

export const effectSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('label'), label: text(40).trim().min(1), messageId: id }),
  z.object({ type: z.literal('unlabel'), label: text(40).trim().min(1), messageId: id }),
  z.object({
    type: z.literal('move'),
    folder: z.enum(['inbox', 'archive', 'quarantine']),
    reason: text(300).optional(),
    messageId: id,
  }),
  z.object({ type: z.literal('star'), value: z.boolean(), messageId: id }),
  z.object({ type: z.literal('read'), value: z.boolean(), messageId: id }),
  z.object({ type: z.literal('annotate'), tone, title: text(200).min(1), body: text(4000).optional(), messageId: id }),
  z.object({
    type: z.literal('draft'),
    text: text(60_000).min(1),
    html: text(200_000).optional(),
    messageId: id,
    intent: text(60).optional(),
    confidence: z.number().min(0).max(1).optional(),
  }),
  z.object({
    type: z.literal('reply'),
    text: text(60_000).min(1),
    html: text(200_000).optional(),
    messageId: id,
    intent: text(60).optional(),
    confidence: z.number().min(0).max(1).optional(),
  }),
  z.object({ type: z.literal('unannotate'), messageId: id }),
  z.object({ type: z.literal('forward'), to: z.email().max(254).toLowerCase(), note: text(4000).optional(), messageId: id }),
  z.object({ type: z.literal('notify'), title: text(200).min(1), body: text(2000).optional(), messageId: id }),
  z.object({
    type: z.literal('post'),
    subject: text(300).min(1),
    text: text(200_000).min(1),
    html: text(500_000).optional(),
    address: z.email().max(254).toLowerCase().optional(),
  }),
  z.object({ type: z.literal('warn'), message: text(500).min(1) }),
  z.object({ type: z.literal('badge'), count: z.number().int().min(0).max(100_000), tone: tone.optional() }),
  z.object({ type: z.literal('chip'), text: text(60).trim(), tone: tone.optional(), ttl: z.number().positive().optional(), messageId: id }),
  z.object({ type: z.literal('write'), text: text(60_000).trim().min(1), replace: z.enum(['selection', 'message']).optional() }),
  // A subject is one line.
  z.object({ type: z.literal('subject'), text: text(300).transform((v) => v.replace(/\s+/g, ' ').trim()).pipe(z.string().min(1)) }),
  z.object({ type: z.literal('card'), card }),
  z.object({ type: z.literal('review') }),
  z.object({ type: z.literal('store'), key: text(200).min(1), value: z.unknown(), ttl: z.number().positive().optional() }),
  z.object({ type: z.literal('forget'), key: text(200).min(1) }),
])

/**
 * What an app may do about mail from before it was installed. Nothing that
 * reaches a person: old mail shouldn't set off replies or alerts.
 */
const PAST = ['label', 'unlabel', 'annotate', 'unannotate', 'star', 'read', 'move', 'store', 'forget', 'badge', 'chip']

const PERMISSION: Partial<Record<Effect['type'], Permission>> = {
  label: 'mail.organize',
  unlabel: 'mail.organize',
  move: 'mail.organize',
  star: 'mail.organize',
  read: 'mail.organize',
  annotate: 'mail.annotate',
  unannotate: 'mail.annotate',
  draft: 'drafts.create',
  reply: 'mail.send',
  forward: 'mail.forward',
  notify: 'notify',
  post: 'mail.post',
  write: 'drafts.create',
  subject: 'drafts.create',
}

/** How long an app must wait before replying to the same sender again. */
export const REPLY_COOLDOWN_MS = 4 * 3600_000
export const MAX_REPLIES_PER_DAY = 50
const MOVABLE = ['inbox', 'archive', 'quarantine']

type Chip = { text: string; tone: Tone | null; expires_at: number | null }

export type Undo =
  | { op: 'unlabel' | 'label'; messageId: string; label: string }
  | { op: 'move'; messageId: string; folder: string }
  | { op: 'star' | 'read'; messageId: string; value: boolean }
  | { op: 'note'; id: number }
  | { op: 'chip'; messageId: string; app: string; previous: Chip | null }
  | { op: 'draft'; draftId: string }
  | { op: 'notification'; id: number }
  | { op: 'message'; messageId: string }

export type Outcome = {
  effect: Effect
  status: 'applied' | 'dry-run' | 'downgraded' | 'blocked' | 'failed'
  detail: string
  messageId: string | null
  undo?: Undo
  /** Already in the activity log (a sent reply reserves its row first). */
  recorded?: number
}

/** What an app wrote for the message on screen. The browser puts it in. */
export type Writes = { text?: string; replace?: 'selection' | 'message'; subject?: string }

export type Applied = { outcomes: Outcome[]; cards: Card[]; warnings: string[]; writes: Writes | null }

type Target = {
  id: string
  address: string
  folder: string
  starred: number
  unread: number
  thread_id: string
  sender: string
  reply_to: string | null
  recipient: string
  created_at: number
  subject: string
  meta: string | null
}

const loadTarget = async (rt: AppsRuntime, messageId: string) =>
  (
    await rt.db.all<Target>(
      'SELECT id,address,folder,starred,unread,thread_id,sender,reply_to,recipient,created_at,subject,meta FROM messages WHERE id=?',
      messageId,
    )
  )[0]

function signalsOf(target: Target) {
  try {
    return (JSON.parse(target.meta ?? '{}') as { signals?: MailEvent['signals'] }).signals ?? null
  } catch {
    return null
  }
}

/** Why an automatic reply to `target` would be wrong, if it would. */
export async function replyBlocker(rt: AppsRuntime, spec: AppSpec, target: Target, to: string) {
  if (!['inbox', 'archive'].includes(target.folder)) return 'it isn’t a received message in the inbox or archive'
  const s = signalsOf(target)
  if (s?.fromApp) return 'another powerbox app sent it'
  if (s?.autoSubmitted) return 'it is an automatic message'
  if (s?.bulk || s?.mailingList) return 'it is bulk or mailing-list mail'
  if (s?.noReply) return 'the sender doesn’t accept replies'
  if (s?.dmarc === 'fail') return 'the sender failed DMARC, so the address may be forged'
  if (s?.replyToMismatch) return 'its Reply-To points to a different domain than its sender'
  const [recent] = await rt.db.all<{ n: number }>(
    `SELECT count(*) n FROM app_activity WHERE app_id=? AND status='applied' AND json_extract(effect,'$.type')='reply'
    AND json_extract(effect,'$.to')=? AND at>?`,
    spec.id,
    to,
    Date.now() - REPLY_COOLDOWN_MS,
  )
  if ((recent?.n ?? 0) > 0) return 'this app already replied to that sender in the last 4 hours'
  const [daily] = await rt.db.all<{ n: number }>(
    `SELECT count(*) n FROM app_activity WHERE app_id=? AND status='applied' AND json_extract(effect,'$.type')='reply' AND at>?`,
    spec.id,
    Date.now() - 86_400_000,
  )
  if ((daily?.n ?? 0) >= MAX_REPLIES_PER_DAY) return `this app sent ${MAX_REPLIES_PER_DAY} replies in the last day`
  return null
}

/** Whether someone here already answered the conversation after `target`. */
async function answered(rt: AppsRuntime, target: Target) {
  const [later] = await rt.db.all(
    "SELECT 1 FROM messages WHERE thread_id=? AND folder IN ('sent','outbox') AND created_at>? LIMIT 1",
    target.thread_id,
    target.created_at,
  )
  return !!later
}

const HOSTS = /(?:https?:\/\/|www\.|@)((?:[a-z0-9-]+\.)+[a-z]{2,63})/gi

/**
 * A website or address in a reply that the owner never gave the app. A model
 * can make one up, or repeat one a scammer planted, so Autopilot doesn't
 * send those. Known: the owner's domains, the sender's own, and any the
 * app's settings, lessons or knowledge mention.
 */
export async function unknownHost(rt: AppsRuntime, spec: AppSpec, target: Target, effect: { text: string; html?: string }) {
  const found = new Set([...`${effect.text}\n${effect.html ?? ''}`.matchAll(HOSTS)].map((m) => m[1].toLowerCase().replace(/^www\./, '')))
  if (!found.size) return null
  const own = (await rt.db.all<{ name: string }>('SELECT name FROM domains')).map((d) => d.name.toLowerCase())
  const settings = JSON.stringify(spec.settings).toLowerCase()
  for (const host of found) {
    if (own.some((d) => host === d || host.endsWith('.' + d))) continue
    if (host === target.sender.split('@')[1]?.toLowerCase()) continue
    if (settings.includes(host)) continue
    const [known] = await rt.db.all(
      `SELECT 1 WHERE EXISTS (SELECT 1 FROM app_sources WHERE app_id=?1 AND instr(lower(url),?2)>0)
      OR EXISTS (SELECT 1 FROM app_memory WHERE app_id=?1 AND instr(lower(fact),?2)>0)
      OR EXISTS (SELECT 1 FROM app_chunks WHERE app_id=?1 AND instr(lower(text),?2)>0)`,
      spec.id,
      host,
    )
    if (!known) return host
  }
  return null
}

async function isOwnAddress(rt: AppsRuntime, address: string) {
  const domain = address.split('@')[1] ?? ''
  const [row] = await rt.db.all('SELECT 1 FROM domains WHERE name=?', domain.toLowerCase())
  return !!row
}

const owner = (rt: AppsRuntime) => {
  if (!rt.env.OWNER_EMAIL) throw new Problem(503, 'OWNER_EMAIL isn’t set.')
  return rt.env.OWNER_EMAIL
}

/** Body HTML for a reply: the app's text above the quoted original. */
async function replyHtml(effect: { text: string; html?: string }, quoted: string) {
  const body = effect.html ? (await sanitizeHtml(effect.html, { mode: 'outgoing' })).html : textToHtml(effect.text)
  return body + quoted
}

async function createReplyDraft(rt: AppsRuntime, spec: AppSpec, target: Target, effect: { text: string; html?: string }) {
  const ownerEmail = owner(rt)
  const draft = await newDraft(rt.env, rt.db, ownerEmail, { parent: target.id })
  await saveDraft(
    rt.db,
    ownerEmail,
    {
      id: draft.id,
      from: draft.from,
      to: draft.to,
      cc: draft.cc,
      bcc: draft.bcc,
      subject: draft.subject,
      html: await replyHtml(effect, draft.html),
      ...(draft.parent ? { parent: draft.parent } : {}),
    },
    draft.version,
  )
  await rt.db.run(
    'INSERT INTO app_drafts(draft_id,app_id,message_id,original,created_at) VALUES (?,?,?,?,?)',
    draft.id,
    spec.id,
    target.id,
    effect.text.slice(0, 60_000),
    Date.now(),
  )
  return draft.id
}

/**
 * Checks, applies and records an app's effects. In dry-run mode (or a
 * preview) nothing changes; every effect is still explained.
 */
export async function applyEffects(
  rt: AppsRuntime,
  spec: AppSpec,
  event: { type: EventName; mail?: MailEvent | null; writing?: boolean },
  effects: unknown[],
  options: { record?: boolean; dryRun?: boolean; initialFolder?: string; past?: boolean } = {},
): Promise<Applied> {
  if (effects.length && !spec.preview && spec.revision !== undefined && !(await stillCurrent(rt.db, spec)))
    return { outcomes: [], cards: [], warnings: [], writes: null }
  const record = options.record ?? !spec.preview
  const dryRun = options.dryRun || spec.preview || spec.mode === 'dry-run'
  const outcomes: Outcome[] = []
  const cards: Card[] = []
  const warnings: string[] = []
  const writes: Writes = {}
  const written = new Set<string>()
  // Storage changes wait for the effects just before them (see pb.after). A
  // run can hold several such groups, and one that fails doesn't hold back
  // the rest. An effect you don't allow isn't a failure.
  let group = 0
  let storing = false
  let remembered = false
  for (const raw of effects.slice(0, 100)) {
    const parsed = effectSchema.safeParse(raw)
    if (!parsed.success) {
      outcomes.push({
        effect: raw as Effect,
        status: 'blocked',
        detail: 'Invalid effect: ' + (parsed.error.issues[0]?.message ?? 'unknown shape'),
        messageId: null,
      })
      continue
    }
    const effect = parsed.data as Effect
    if (options.past && !PAST.includes(effect.type)) continue
    if (effect.type === 'review') {
      if (!dryRun && event.mail && spec.manifest.gate && spec.manifest.events.includes('mail.review'))
        await rt.enqueue({ type: 'mail.review', messageId: event.mail.id, appId: spec.id })
      continue
    }
    if (effect.type === 'badge') {
      // Drawing the app's page changes nothing else, but it may correct the count.
      if (!spec.preview && spec.mode !== 'dry-run')
        await rt.db.run('UPDATE apps SET badge=?, badge_tone=? WHERE id=?', effect.count, effect.tone ?? null, spec.id)
      continue
    }
    if (effect.type === 'store' || effect.type === 'forget') {
      if (dryRun || !has(spec, 'storage')) continue
      storing = true
      if (outcomes.slice(group).some((o) => o.status === 'failed')) continue
      remembered = true
      try {
        if (effect.type === 'store') await putValue(rt.db, spec.id, effect.key, effect.value, effect.ttl)
        else await rt.db.run('DELETE FROM app_storage WHERE app_id=? AND key=?', spec.id, effect.key)
      } catch (error) {
        // Full storage, say. The rest still applies, and Activity says why.
        const detail = 'Couldn’t remember this: ' + (error instanceof Problem ? error.message : 'unexpected error.')
        outcomes.push({ effect: { type: 'forget', key: effect.key }, status: 'failed', detail, messageId: event.mail?.id ?? null })
        group = outcomes.length
      }
      continue
    }
    if (storing) {
      group = outcomes.length
      storing = false
    }
    if (effect.type === 'card') {
      if (['command', 'panel', 'home', 'widget', 'compose'].includes(event.type) || spec.preview)
        cards.push(effect.card.view ? { ...effect.card, view: { html: await viewHtml(effect.card.view.html) } } : effect.card)
      continue
    }
    if (effect.type === 'warn') {
      if (event.type === 'mail.beforeSend') {
        outcomes.push({ effect, status: dryRun ? 'dry-run' : 'applied', detail: effect.message, messageId: null })
        if (!dryRun) warnings.push(effect.message)
      } else outcomes.push({ effect, status: 'blocked', detail: 'Warnings only apply before sending.', messageId: null })
      continue
    }
    const permission = PERMISSION[effect.type]
    if (permission && !has(spec, permission)) {
      outcomes.push({ effect, status: 'blocked', detail: `Needs the ${permission} permission.`, messageId: null })
      continue
    }
    if (effect.type === 'write' || effect.type === 'subject') {
      if (event.writing && !dryRun) Object.assign(writes, effect.type === 'write' ? { text: effect.text, replace: effect.replace } : { subject: effect.text })
      outcomes.push({
        // The message is the owner's own; the log doesn't keep what it says.
        effect: { type: effect.type } as Effect,
        status: !event.writing ? 'blocked' : dryRun ? 'dry-run' : 'applied',
        detail: !event.writing
          ? 'This only works in a command run on a message you’re writing.'
          : `${dryRun ? 'Would write' : 'Wrote'} ${effect.type === 'write' ? 'text' : 'a subject'} for a message you were writing.`,
        messageId: null,
      })
      continue
    }
    if (effect.type === 'chip' && !spec.manifest.chips) {
      outcomes.push({ effect, status: 'blocked', detail: 'Add chips: true to the manifest to put labels in the message list.', messageId: null })
      continue
    }
    if (effect.type === 'reply' || effect.type === 'draft' || effect.type === 'forward') {
      const key = effect.type + ':' + (effect.messageId ?? event.mail?.id ?? '')
      if (written.has(key)) {
        outcomes.push({ effect, status: 'blocked', detail: 'Only one per message in each run.', messageId: effect.messageId ?? event.mail?.id ?? null })
        continue
      }
      written.add(key)
    }
    try {
      const outcome = await applyOne(rt, spec, event, effect, dryRun, options.initialFolder)
      if (outcome) outcomes.push(outcome)
    } catch (error) {
      outcomes.push({
        effect,
        status: 'failed',
        detail: error instanceof Problem ? error.message : 'Unexpected error.',
        messageId: 'messageId' in effect ? (effect.messageId ?? event.mail?.id ?? null) : null,
      })
    }
  }
  // What it shows beside messages comes from what it keeps.
  if (remembered) await rt.db.run('DELETE FROM app_panel_cache WHERE app_id=?', spec.id)
  if (record)
    for (const o of outcomes)
      if (o.recorded)
        await rt.db.run('UPDATE app_activity SET status=?, detail=? WHERE id=?', o.status, o.detail.slice(0, 500), o.recorded)
      else
        await rt.db.run(
          'INSERT INTO app_activity(app_id,at,event,message_id,effect,status,detail,undo) VALUES (?,?,?,?,?,?,?,?)',
          spec.id,
          Date.now(),
          event.type,
          o.messageId,
          JSON.stringify(compact(o.effect)),
          o.status,
          o.detail.slice(0, 500),
          o.undo ? JSON.stringify(o.undo) : null,
        )
  return { outcomes, cards, warnings, writes: writes.text || writes.subject ? writes : null }
}

/** The effect as stored in the activity log: long text trimmed. */
function compact(effect: Effect) {
  const out: Record<string, unknown> = { ...effect }
  for (const [k, v] of Object.entries(out)) if (typeof v === 'string' && v.length > 2000) out[k] = v.slice(0, 2000) + '…'
  delete out.html
  return out
}

async function applyOne(
  rt: AppsRuntime,
  spec: AppSpec,
  event: { type: EventName; mail?: MailEvent | null },
  effect: Exclude<Effect, { type: 'card' | 'warn' | 'review' | 'store' | 'forget' | 'badge' | 'write' | 'subject' }>,
  dryRun: boolean,
  initialFolder?: string,
): Promise<Outcome | null> {
  const { db } = rt
  const done = (detail: string, messageId: string | null, undo?: Undo): Outcome =>
    dryRun ? { effect, status: 'dry-run', detail: 'Would ' + detail, messageId } : { effect, status: 'applied', detail: capital(detail), messageId, undo }

  if (effect.type === 'post') {
    const scoped = (await db.all<{ address: string }>('SELECT address FROM addresses WHERE active=1 ORDER BY address')).filter((a) =>
      inScope(spec.addresses, a.address),
    )
    const address = scoped.find((a) => a.address === effect.address)?.address ?? scoped[0]?.address
    if (!address) throw new Problem(409, 'This app has no active address to deliver to.')
    if (dryRun) return done(`deliver “${effect.subject}” to ${address}`, null)
    const messageId = address + '/app-' + crypto.randomUUID()
    let contentKey: string | null = null
    if (effect.html) {
      contentKey = 'apps/posts/' + messageId.split('/')[1] + '.json'
      await rt.env.MAIL.put(
        contentKey,
        JSON.stringify({
          v: 1,
          html: (await sanitizeHtml(effect.html, { mode: 'outgoing' })).html,
          text: effect.text,
          to: [address],
          cc: [],
          bcc: [],
          attachments: [],
        }),
        { httpMetadata: { contentType: 'application/json' } },
      )
    }
    await db.run(
      `INSERT INTO messages(id,address,folder,sender,sender_name,recipient,subject,body,created_at,thread_id,attachments,content_key,meta,delivery)
      VALUES (?,?,'inbox',?,?,?,?,?,?,?,'[]',?,?,'app')`,
      messageId,
      address,
      spec.id + '@apps.powerbox.invalid',
      spec.name,
      address,
      effect.subject,
      effect.text.slice(0, 240_000),
      Date.now(),
      messageId,
      contentKey,
      JSON.stringify({ headers: { 'x-powerbox-app': spec.id }, signals: { fromApp: true, ownAddress: true } }),
    )
    return done(`deliver “${effect.subject}” to ${address}`, messageId, { op: 'message', messageId })
  }

  if (effect.type === 'notify' && !effect.messageId && !event.mail) {
    if (dryRun) return done(`notify “${effect.title}”`, null)
    const id = await insertNotification(rt, spec, effect, null)
    return done(`notify “${effect.title}”`, null, { op: 'notification', id })
  }

  const messageId = effect.messageId ?? event.mail?.id
  if (!messageId) throw new Problem(400, 'This effect needs a message.')
  const target = await loadTarget(rt, messageId)
  if (!target) throw new Problem(404, 'That message no longer exists.')
  if (!inScope(spec.addresses, target.address))
    return { effect, status: 'blocked', detail: `${target.address} isn’t one of this app’s addresses.`, messageId }

  switch (effect.type) {
    case 'label': {
      if (dryRun) return done(`label it “${effect.label}”`, messageId)
      const added = await db.run(
        'INSERT INTO message_labels(message_id,label,app_id,created_at) VALUES (?,?,?,?) ON CONFLICT DO NOTHING',
        messageId,
        effect.label,
        spec.id,
        Date.now(),
      )
      return done(`label it “${effect.label}”`, messageId, added ? { op: 'unlabel', messageId, label: effect.label } : undefined)
    }
    case 'unlabel': {
      if (dryRun) return done(`remove the label “${effect.label}”`, messageId)
      const removed = await db.run('DELETE FROM message_labels WHERE message_id=? AND label=?', messageId, effect.label)
      return done(`remove the label “${effect.label}”`, messageId, removed ? { op: 'label', messageId, label: effect.label } : undefined)
    }
    case 'move': {
      if (!MOVABLE.includes(target.folder))
        return { effect, status: 'blocked', detail: `Messages in ${target.folder} can’t be moved.`, messageId }
      if (target.folder === 'quarantine' && effect.folder !== 'quarantine' && !spec.manifest.gate)
        return { effect, status: 'blocked', detail: 'Only you, or an app that checks mail before the inbox, can release quarantined mail.', messageId }
      const where = effect.folder === 'quarantine' ? 'Quarantine' : effect.folder === 'archive' ? 'Archive' : 'the Inbox'
      if (dryRun) return done(`move it to ${where}${effect.reason ? ' (' + effect.reason + ')' : ''}`, messageId)
      const previous = initialFolder ?? target.folder
      await db.run("UPDATE messages SET folder=? WHERE id=? AND folder IN ('inbox','archive','quarantine')", effect.folder, messageId)
      return done(
        `move it to ${where}${effect.reason ? ' (' + effect.reason + ')' : ''}`,
        messageId,
        previous !== effect.folder ? { op: 'move', messageId, folder: previous } : undefined,
      )
    }
    case 'star':
    case 'read': {
      const column = effect.type === 'star' ? 'starred' : 'unread'
      const now = effect.type === 'star' ? !!target.starred : !target.unread
      const wording = effect.type === 'star' ? (effect.value ? 'star it' : 'remove its star') : effect.value ? 'mark it read' : 'mark it unread'
      if (dryRun) return done(wording, messageId)
      const value = effect.type === 'star' ? (effect.value ? 1 : 0) : effect.value ? 0 : 1
      await db.run(`UPDATE messages SET ${column}=? WHERE id=?`, value, messageId)
      return done(wording, messageId, now !== effect.value ? { op: effect.type, messageId, value: now } : undefined)
    }
    case 'annotate': {
      if (dryRun) return done(`add the note “${effect.title}”`, messageId)
      await db.run('DELETE FROM message_notes WHERE message_id=? AND app_id=? AND title=?', messageId, spec.id, effect.title)
      await db.run(
        'INSERT INTO message_notes(message_id,app_id,tone,title,body,created_at) VALUES (?,?,?,?,?,?)',
        messageId,
        spec.id,
        effect.tone,
        effect.title,
        effect.body ?? null,
        Date.now(),
      )
      const [note] = await db.all<{ id: number }>('SELECT max(id) id FROM message_notes WHERE message_id=? AND app_id=?', messageId, spec.id)
      return done(`add the note “${effect.title}”`, messageId, { op: 'note', id: note.id })
    }
    case 'unannotate': {
      if (dryRun) return done('remove its notes', messageId)
      await db.run('DELETE FROM message_notes WHERE message_id=? AND app_id=?', messageId, spec.id)
      return done('remove its notes', messageId)
    }
    case 'chip': {
      const now = Date.now()
      const [previous] = await db.all<Chip>(
        'SELECT text,tone,expires_at FROM message_chips WHERE message_id=? AND app_id=? AND (expires_at IS NULL OR expires_at>?)',
        messageId,
        spec.id,
        now,
      )
      const said = effect.text ? `label it “${effect.text}” in the message list` : 'take its label off in the message list'
      const undo: Undo = { op: 'chip', messageId, app: spec.id, previous: previous ?? null }
      // Apps say it again on every run; only a change is worth logging.
      const same = effect.text ? previous?.text === effect.text && previous.tone === (effect.tone ?? null) : !previous
      if (dryRun) return same ? null : done(said, messageId)
      if (same && !effect.ttl) return null
      await putChip(rt, messageId, spec.id, effect.text ? { text: effect.text, tone: effect.tone ?? null, expires_at: effect.ttl ? now + effect.ttl * 1000 : null } : null)
      return same ? null : done(said, messageId, undo)
    }
    case 'notify': {
      if (dryRun) return done(`notify “${effect.title}”`, messageId)
      const id = await insertNotification(rt, spec, effect, target)
      return done(`notify “${effect.title}”`, messageId, { op: 'notification', id })
    }
    case 'draft':
    case 'reply': {
      // A draft on mail you sent follows up with whoever you sent it to. It's
      // never sent on its own: only received mail gets automatic replies.
      const followUp = effect.type === 'draft' && target.folder === 'sent'
      const to = (followUp ? target.recipient.split(',')[0].trim() : target.reply_to || target.sender).toLowerCase()
      if (await isOwnAddress(rt, to))
        return { effect, status: 'blocked', detail: 'Replies to powerbox’s own addresses are never written, to avoid loops.', messageId }
      if (!followUp && !['inbox', 'archive', 'quarantine'].includes(target.folder))
        return { effect, status: 'blocked', detail: 'Only received messages can be answered.', messageId }
      // Work can wait hours for a busy model; by then you may have answered.
      if (event.type !== 'command' && !followUp && (await answered(rt, target)))
        return { effect, status: 'blocked', detail: 'Someone already answered this conversation.', messageId }
      // Another app found something wrong with it while this one was writing.
      if (event.type !== 'command' && target.folder === 'quarantine')
        return { effect, status: 'blocked', detail: 'The message is in Quarantine.', messageId }
      const [drafted] = await db.all('SELECT 1 FROM app_drafts WHERE app_id=? AND message_id=?', spec.id, messageId)
      if (effect.type === 'draft' || spec.mode !== 'autopilot') {
        const why = effect.type === 'reply' ? ' (the app is in ' + (spec.mode === 'draft' ? 'Draft' : 'Dry run') + ' mode)' : ''
        if (drafted && event.type !== 'command')
          return { effect, status: 'blocked', detail: 'This app already drafted a reply to this message.', messageId }
        if (dryRun) return { effect, status: 'dry-run', detail: `Would draft a reply to ${to}${why}`, messageId }
        const draftId = await createReplyDraft(rt, spec, target, effect)
        return {
          effect,
          status: effect.type === 'reply' ? 'downgraded' : 'applied',
          detail: `Drafted a reply to ${to}${why}. It’s in Drafts.`,
          messageId,
          undo: { op: 'draft', draftId },
        }
      }
      const blocker =
        (await replyBlocker(rt, spec, target, to)) ??
        (effect.confidence !== undefined && effect.confidence < spec.autopilot.minConfidence
          ? `its confidence (${Math.round(effect.confidence * 100)}%) is below ${Math.round(spec.autopilot.minConfidence * 100)}%`
          : null) ??
        (spec.autopilot.intents.length && !spec.autopilot.intents.includes(effect.intent ?? '')
          ? `Autopilot isn’t on for “${effect.intent || 'unlabeled'}” messages`
          : null) ??
        (await unknownHost(rt, spec, target, effect).then((host) =>
          host ? `it mentions ${host}, which isn’t in the app’s settings or knowledge` : null,
        ))
      if (blocker) {
        if (dryRun) return { effect, status: 'dry-run', detail: `Would draft instead of sending, because ${blocker}`, messageId }
        if (drafted) return { effect, status: 'blocked', detail: `Not sent because ${blocker}; a draft already exists.`, messageId }
        const draftId = await createReplyDraft(rt, spec, target, effect)
        return {
          effect,
          status: 'downgraded',
          detail: `Saved as a draft instead of sending, because ${blocker}.`,
          messageId,
          undo: { op: 'draft', draftId },
        }
      }
      if (dryRun) return { effect, status: 'dry-run', detail: `Would send a reply to ${to}`, messageId }
      // Reserve the send in one statement, so parallel runs can't both pass
      // the cooldown and daily limit.
      const now = Date.now()
      ;(effect as Effect & { to?: string }).to = to
      const reserved = await db.run(
        `INSERT INTO app_activity(app_id,at,event,message_id,effect,status,detail)
        SELECT ?,?,?,?,?,'applied',? WHERE NOT EXISTS (
          SELECT 1 FROM app_activity WHERE app_id=? AND status='applied' AND json_extract(effect,'$.type')='reply'
          AND json_extract(effect,'$.to')=? AND at>?
        ) AND (
          SELECT count(*) FROM app_activity WHERE app_id=? AND status='applied' AND json_extract(effect,'$.type')='reply' AND at>?
        ) < ?`,
        spec.id,
        now,
        event.type,
        messageId,
        JSON.stringify(compact(effect)),
        'Sending a reply to ' + to,
        spec.id,
        to,
        now - REPLY_COOLDOWN_MS,
        spec.id,
        now - 86_400_000,
        MAX_REPLIES_PER_DAY,
      )
      if (!reserved) {
        if (drafted) return { effect, status: 'blocked', detail: 'Not sent: this app just replied to that sender; a draft already exists.', messageId }
        const draftId = await createReplyDraft(rt, spec, target, effect)
        return { effect, status: 'downgraded', detail: 'Saved as a draft instead of sending, because this app just replied to that sender or reached its daily limit.', messageId, undo: { op: 'draft', draftId } }
      }
      const [row] = await db.all<{ id: number }>(
        "SELECT max(id) id FROM app_activity WHERE app_id=? AND message_id=? AND json_extract(effect,'$.type')='reply'",
        spec.id,
        messageId,
      )
      try {
        const draftId = await createReplyDraft(rt, spec, target, effect)
        const account = await accountForAddress(db, rt.env, target.address)
        await sendStoredDraft(rt.env, db, owner(rt), draftId, transportFor(rt.env, account), {
          'Auto-Submitted': 'auto-replied',
          'X-powerbox-App': spec.id,
        })
        await db.run('DELETE FROM app_drafts WHERE draft_id=?', draftId)
      } catch (error) {
        return {
          effect,
          status: 'failed',
          detail: error instanceof Problem ? error.message : 'The reply couldn’t be sent.',
          messageId,
          recorded: row.id,
        }
      }
      return { effect, status: 'applied', detail: `Sent a reply to ${to}.`, messageId, recorded: row.id }
    }
    case 'forward': {
      if (!spec.forwardTo.map((f) => f.toLowerCase()).includes(effect.to))
        return { effect, status: 'blocked', detail: `${effect.to} isn’t on this app’s approved forwarding list.`, messageId }
      if (spec.mode !== 'autopilot' || dryRun) {
        if (dryRun) return { effect, status: 'dry-run', detail: `Would forward it to ${effect.to}`, messageId }
        const draftId = await forwardDraft(rt, target, effect)
        return { effect, status: 'downgraded', detail: `Saved a forward to ${effect.to} in Drafts (Draft mode).`, messageId, undo: { op: 'draft', draftId } }
      }
      const draftId = await forwardDraft(rt, target, effect)
      const account = await accountForAddress(db, rt.env, target.address)
      await sendStoredDraft(rt.env, db, owner(rt), draftId, transportFor(rt.env, account), {
        'Auto-Submitted': 'auto-generated',
        'X-powerbox-App': spec.id,
      })
      return { effect, status: 'applied', detail: `Forwarded it to ${effect.to}.`, messageId }
    }
  }
}

async function putChip(rt: AppsRuntime, messageId: string, app: string, chip: Chip | null) {
  if (!chip) return void (await rt.db.run('DELETE FROM message_chips WHERE message_id=? AND app_id=?', messageId, app))
  await rt.db.run(
    `INSERT INTO message_chips(message_id,app_id,text,tone,created_at,expires_at) VALUES (?,?,?,?,?,?)
    ON CONFLICT(message_id,app_id) DO UPDATE SET text=excluded.text, tone=excluded.tone, created_at=excluded.created_at, expires_at=excluded.expires_at`,
    messageId,
    app,
    chip.text,
    chip.tone,
    Date.now(),
    chip.expires_at,
  )
}

async function forwardDraft(rt: AppsRuntime, target: Target, effect: { to: string; note?: string }) {
  const ownerEmail = owner(rt)
  const content = await loadContent(rt.env, await messageRow(rt.db, target.id))
  const original = await sanitizeHtml(content.html ?? escapeHtml(content.text).replace(/\n/g, '<br>'), { mode: 'display', remote: false })
  const id = crypto.randomUUID()
  await saveDraft(
    rt.db,
    ownerEmail,
    {
      id,
      from: target.address,
      to: effect.to,
      cc: '',
      bcc: '',
      subject: (/^fwd?:/i.test(target.subject) ? target.subject : 'Fwd: ' + target.subject).slice(0, 500),
      html:
        (effect.note ? textToHtml(effect.note) : '') +
        `<div><br></div><div>---------- Forwarded message ----------<br>From: ${escapeHtml(target.sender)}<br>Subject: ${escapeHtml(target.subject)}</div><br>${original.html}`,
    },
    null,
  )
  if (!recipients(effect.to).length) throw new Problem(400, 'Invalid forwarding address.')
  return id
}

async function insertNotification(
  rt: AppsRuntime,
  spec: AppSpec,
  effect: { title: string; body?: string },
  target: Target | null,
) {
  await rt.db.run(
    'INSERT INTO app_notifications(app_id,at,title,body,message_id,thread_id,folder) VALUES (?,?,?,?,?,?,?)',
    spec.id,
    Date.now(),
    effect.title,
    effect.body ?? null,
    target?.id ?? null,
    target?.thread_id ?? null,
    target?.folder ?? null,
  )
  const [row] = await rt.db.all<{ id: number }>('SELECT max(id) id FROM app_notifications WHERE app_id=?', spec.id)
  return row.id
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1) + (/[.!?]$/.test(s) ? '' : '.')

/** Reverses one applied effect from the activity log. */
export async function undoActivity(rt: AppsRuntime, activityId: number) {
  const { db } = rt
  const [row] = await db.all<{ undo: string | null; status: string }>('SELECT undo,status FROM app_activity WHERE id=?', activityId)
  if (!row) throw new Problem(404, 'Unknown activity.')
  if (row.status !== 'applied' && row.status !== 'downgraded') throw new Problem(409, 'Only applied changes can be undone.')
  if (!row.undo) throw new Problem(409, 'This change can’t be undone.')
  // Claimed first, so two clicks can't undo it twice.
  const claimed = await db.run("UPDATE app_activity SET status='undone' WHERE id=? AND status=?", activityId, row.status)
  if (!claimed) throw new Problem(409, 'This change was already undone.')
  try {
    await reverse(rt, JSON.parse(row.undo) as Undo)
  } catch (error) {
    await db.run('UPDATE app_activity SET status=? WHERE id=?', row.status, activityId)
    throw error
  }
}

async function reverse(rt: AppsRuntime, undo: Undo) {
  const { db } = rt
  switch (undo.op) {
    case 'label':
      await db.run(
        'INSERT INTO message_labels(message_id,label,created_at) VALUES (?,?,?) ON CONFLICT DO NOTHING',
        undo.messageId,
        undo.label,
        Date.now(),
      )
      break
    case 'unlabel':
      await db.run('DELETE FROM message_labels WHERE message_id=? AND label=?', undo.messageId, undo.label)
      break
    case 'move':
      await db.run("UPDATE messages SET folder=? WHERE id=? AND folder IN ('inbox','archive','quarantine')", undo.folder, undo.messageId)
      break
    case 'star':
      await db.run('UPDATE messages SET starred=? WHERE id=?', undo.value ? 1 : 0, undo.messageId)
      break
    case 'read':
      await db.run('UPDATE messages SET unread=? WHERE id=?', undo.value ? 0 : 1, undo.messageId)
      break
    case 'chip':
      await putChip(rt, undo.messageId, undo.app, undo.previous)
      break
    case 'note':
      await db.run('DELETE FROM message_notes WHERE id=?', undo.id)
      break
    case 'notification':
      await db.run('DELETE FROM app_notifications WHERE id=?', undo.id)
      break
    case 'draft': {
      const ownerEmail = owner(rt)
      const exists = await getDraft(db, ownerEmail, undo.draftId).catch(() => null)
      if (!exists) throw new Problem(409, 'That draft was already sent or deleted.')
      await deleteDraft(rt.env, db, ownerEmail, undo.draftId)
      await db.run('DELETE FROM app_drafts WHERE draft_id=?', undo.draftId)
      break
    }
    case 'message': {
      const [m] = await db.all<{ content_key: string | null }>('SELECT content_key FROM messages WHERE id=?', undo.messageId)
      if (m?.content_key) await rt.env.MAIL.delete(m.content_key).catch(() => {})
      await db.run('DELETE FROM messages WHERE id=?', undo.messageId)
      break
    }
  }
}
