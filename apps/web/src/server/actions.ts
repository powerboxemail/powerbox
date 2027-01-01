import type { Store } from '@powerbox/storage'
import edition from '#edition'
import { Problem, type Settings } from './access'
import {
  addressSql,
  assertWriteAddress,
  canUserAccessAddress,
  type AccessScope,
} from './access-scope'
import { allHtmlCacheKeys, type SentContent } from './content'
import { currentMember } from './member'
import { scopeFilter } from './search'
import { recordSync, recordSyncBatch, syncHousekeeping } from './sync'

/**
 * What you can do to mail: read state, stars, folders (Archive, Trash,
 * Quarantine as spam, Snoozed), mute, labels and blocked senders.
 *
 * An action targets whole conversations (`threads`, from the list) or single
 * messages (`ids`, from a conversation). Each returns the requests that undo
 * it, so the client can offer Undo without the server keeping history.
 * Deleting forever has no undo; the client asks first.
 */

export const TRASH_DAYS = 30
export const SPAM_LABEL = 'spam'
const MAX_SNOOZE_MS = 5 * 365 * 86_400_000

export const ACTIONS = [
  'read',
  'unread',
  'star',
  'unstar',
  'archive',
  'inbox',
  'trash',
  'restore',
  'delete',
  'spam',
  'notspam',
  'snooze',
  'unsnooze',
  'mute',
  'unmute',
  'label',
  'unlabel',
  'block',
  'unblock',
  'assign',
  'unassign',
  'remind',
  'unremind',
  'set',
] as const
export type Action = (typeof ACTIONS)[number]

/** Folders `set` may restore; Outbox is only left by sending. */
export const SETTABLE = [
  'inbox',
  'archive',
  'quarantine',
  'trash',
  'snoozed',
  'sent',
] as const

export type MessageState = {
  id: string
  folder: string
  unread: number
  starred: number
  prior_folder: string | null
  snoozed_until: number | null
  woke_at?: number | null
}

export type ActInput = {
  action: Action
  threads?: string[]
  ids?: string[]
  /** snooze: when the conversation comes back. */
  until?: number
  /** label, unlabel. */
  label?: string
  /** block, unblock: an address, or '@domain'. */
  pattern?: string
  /** block: also move mail already received from them to Trash. */
  existing?: boolean
  /** assign: teammate email to assign these conversations to. */
  assignee?: string
  /** set: states to restore (what undo sends back). */
  states?: MessageState[]
}
export type ActResult = { changed: number; undo: ActInput[] }

type Row = MessageState & {
  thread_id: string
  created_at: number
  raw_key: string | null
  content_key: string | null
  sender: string
  address: string
}

const CHUNK = 90
const chunks = <T>(list: T[]) => {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += CHUNK) out.push(list.slice(i, i + CHUNK))
  return out
}
const marks = (list: unknown[]) => list.map(() => '?').join(',')

const ROW_COLUMNS =
  'id,thread_id,folder,unread,starred,prior_folder,snoozed_until,woke_at,created_at,raw_key,content_key,sender,address'

/** Received mail keeps its raw MIME; what you sent never has any. */
const incoming = (r: { raw_key: string | null }) => r.raw_key !== null

async function rowsFor(db: Store, input: ActInput): Promise<Row[]> {
  const column = input.threads ? 'thread_id' : 'id'
  const keys = [...new Set(input.threads ?? input.ids ?? [])]
  const out: Row[] = []
  for (const part of chunks(keys))
    out.push(
      ...(await db.all<Row>(
        `SELECT ${ROW_COLUMNS} FROM messages WHERE ${column} IN (${marks(part)}) ORDER BY created_at, id`,
        ...part,
      )),
    )
  return out
}

const snapshot = (r: Row): MessageState => ({
  id: r.id,
  folder: r.folder,
  unread: r.unread,
  starred: r.starred,
  prior_folder: r.prior_folder,
  snoozed_until: r.snoozed_until,
  woke_at: r.woke_at ?? null,
})

type Change = Partial<Omit<MessageState, 'id'>> & { woke_at?: number | null }

/** Applies one change to many messages. Outbox mail never moves. */
async function update(
  db: Store,
  ids: string[],
  change: Change,
  addressById?: Map<string, string>,
) {
  const fields = Object.entries(change)
  if (!ids.length || !fields.length) return 0
  let changed = 0
  // D1 counts rows its triggers touch too (held_at), so cap at the rows asked for.
  for (const part of chunks(ids))
    changed += Math.min(
      part.length,
      await db.run(
        `UPDATE messages SET ${fields.map(([k]) => k + '=?').join(',')} WHERE id IN (${marks(part)}) AND folder<>'outbox'`,
        ...fields.map(([, v]) => v ?? null),
        ...part,
      ),
    )
  if (changed) {
    if (addressById?.size) {
      const byAddress = new Map<string, string[]>()
      for (const id of ids) {
        const addr = addressById.get(id) ?? ''
        const list = byAddress.get(addr) ?? []
        list.push(id)
        byAddress.set(addr, list)
      }
      for (const [addr, list] of byAddress) {
        await recordSyncBatch(
          db,
          'message',
          list,
          'upsert',
          change,
          Date.now(),
          addr ? { address: addr } : undefined,
        )
      }
    } else {
      await recordSyncBatch(db, 'message', ids, 'upsert', change)
    }
  }
  return changed
}

/** Moves rows, remembering where each came from, with undo states. */
async function move(
  db: Store,
  rows: Row[],
  folder: (typeof SETTABLE)[number],
  extra: (r: Row) => Change = () => ({}),
) {
  const groups = new Map<string, { change: Change; ids: string[] }>()
  const addressById = new Map<string, string>()
  for (const r of rows) {
    addressById.set(r.id, r.address.toLowerCase())
    const change = { folder, ...extra(r) }
    const key = JSON.stringify(change)
    const group = groups.get(key) ?? { change, ids: [] }
    group.ids.push(r.id)
    groups.set(key, group)
  }
  let changed = 0
  for (const { change, ids } of groups.values())
    changed += await update(db, ids, change, addressById)
  return changed
}

/** The newest message of each conversation, among those `pick` allows. */
function newestPerThread(rows: Row[], pick: (r: Row) => boolean) {
  const out = new Map<string, Row>()
  for (const r of rows) {
    if (!pick(r)) continue
    const best = out.get(r.thread_id)
    if (!best || r.created_at > best.created_at || (r.created_at === best.created_at && r.id > best.id))
      out.set(r.thread_id, r)
  }
  return [...out.values()]
}

const EMAIL = /^[^\s@<>(),;:"[\]\\]+@[^\s@<>(),;:"[\]\\]+\.[^\s@<>(),;:"[\]\\]+$/
const DOMAIN = /^@[a-z0-9-]+(\.[a-z0-9-]+)+$/

/** A block pattern: a full address, or '@domain' for everyone there. */
export function blockPattern(value: string) {
  const pattern = value.trim().toLowerCase()
  if (pattern.length > 254 || !(EMAIL.test(pattern) || DOMAIN.test(pattern)))
    throw new Problem(400, 'Block an address like ana@example.com, or a domain like @example.com.')
  return pattern
}

/** Whether mail from `sender` is blocked, workspace-wide or for `recipientAddress`. */
export async function isBlocked(
  db: Store,
  sender: string,
  recipientAddress?: string,
) {
  const address = sender.trim().toLowerCase()
  const domain = address.split('@')[1]
  if (!domain) return false
  const [row] = await db.all(
    'SELECT 1 FROM blocked_senders WHERE pattern IN (?,?) LIMIT 1',
    address,
    '@' + domain,
  )
  if (row) return true
  if (recipientAddress) {
    const [scoped] = await db.all(
      'SELECT 1 FROM address_blocked_senders WHERE lower(address)=lower(?) AND pattern IN (?,?) LIMIT 1',
      recipientAddress,
      address,
      '@' + domain,
    )
    if (scoped) return true
  }
  return false
}

/** Which of `senders` (lowercase addresses) are blocked, in one query. */
export async function blockedAmong(
  db: Store,
  senders: string[],
  recipientAddress?: string,
) {
  const patterns = [
    ...new Set(
      senders.flatMap((s) => {
        const domain = s.split('@')[1]
        return domain ? [s, '@' + domain] : []
      }),
    ),
  ]
  if (!patterns.length) return new Set<string>()
  const [globalHits, scopedHits] = await Promise.all([
    db.all<{ pattern: string }>(
      `SELECT lower(pattern) pattern FROM blocked_senders WHERE pattern IN (${marks(patterns)})`,
      ...patterns,
    ),
    recipientAddress
      ? db.all<{ pattern: string }>(
          `SELECT lower(pattern) pattern FROM address_blocked_senders WHERE lower(address)=lower(?) AND pattern IN (${marks(patterns)})`,
          recipientAddress,
          ...patterns,
        )
      : Promise.resolve([]),
  ])
  const hits = new Set([
    ...globalHits.map((r) => r.pattern),
    ...scopedHits.map((r) => r.pattern),
  ])
  return new Set(
    senders.filter((s) => {
      const domain = s.split('@')[1]
      return !!domain && (hits.has(s) || hits.has('@' + domain))
    }),
  )
}

export async function blockedSenders(db: Store, accessScope?: AccessScope) {
  const global = await db.all<{ pattern: string; created_at: number }>(
    'SELECT pattern,created_at FROM blocked_senders ORDER BY pattern',
  )
  if (!accessScope || accessScope.workspaceWide) return global
  const clause = addressSql(accessScope, 'address')
  const scoped = clause
    ? await db.all<{ pattern: string; created_at: number }>(
        `SELECT pattern, max(created_at) created_at FROM address_blocked_senders WHERE ${clause.sql} GROUP BY lower(pattern) ORDER BY pattern`,
        ...clause.args,
      )
    : []
  const merged = new Map<string, { pattern: string; created_at: number }>()
  for (const r of global) merged.set(r.pattern.toLowerCase(), r)
  for (const r of scoped) merged.set(r.pattern.toLowerCase(), r)
  return [...merged.values()].sort((a, b) => a.pattern.localeCompare(b.pattern))
}

async function labelled(db: Store, ids: string[], label: string) {
  const out = new Set<string>()
  for (const part of chunks(ids))
    for (const r of await db.all<{ message_id: string }>(
      `SELECT message_id FROM message_labels WHERE label=? AND message_id IN (${marks(part)})`,
      label,
      ...part,
    ))
      out.add(r.message_id)
  return out
}

async function setLabel(
  db: Store,
  ids: string[],
  label: string,
  on: boolean,
  addressById?: Map<string, string>,
) {
  let changed = 0
  const now = Date.now()
  for (const part of chunks(ids))
    changed += on
      ? await db.run(
          `INSERT INTO message_labels(message_id,label,created_at) SELECT id,?,? FROM messages WHERE id IN (${marks(part)}) ON CONFLICT DO NOTHING`,
          label,
          now,
          ...part,
        )
      : await db.run(
          `DELETE FROM message_labels WHERE label=? AND message_id IN (${marks(part)})`,
          label,
          ...part,
        )
  if (changed) {
    if (addressById?.size) {
      const byAddress = new Map<string, string[]>()
      for (const id of ids) {
        const addr = addressById.get(id) ?? ''
        const list = byAddress.get(addr) ?? []
        list.push(id)
        byAddress.set(addr, list)
      }
      for (const [addr, list] of byAddress) {
        await recordSyncBatch(
          db,
          'label',
          list,
          on ? 'upsert' : 'delete',
          { label },
          now,
          addr ? { address: addr } : undefined,
        )
      }
    } else {
      await recordSyncBatch(db, 'label', ids, on ? 'upsert' : 'delete', { label })
    }
  }
  return changed
}

const LABEL = /^[^\r\n\u0000-\u001f]{1,40}$/

/** Runs one action. See ACTIONS for the list. */
export async function act(
  env: Env,
  db: Store,
  input: ActInput,
  now = Date.now(),
  actorEmail = '',
  accessScope?: AccessScope,
): Promise<ActResult> {
  const { action } = input
  if (action === 'block' || action === 'unblock')
    return block(db, input, now, actorEmail, accessScope)
  if (action === 'set') return restoreStates(db, input.states ?? [], accessScope)
  if (!input.threads?.length && !input.ids?.length)
    throw new Problem(400, 'Choose at least one conversation.')
  const rows = await rowsFor(db, input)
  if (accessScope && !accessScope.unrestricted) {
    for (const r of rows) assertWriteAddress(accessScope, r.address)
  }
  const addressById = new Map(rows.map((r) => [r.id, r.address.toLowerCase()]))
  const addressByThread = new Map(
    rows.map((r) => [r.thread_id, r.address.toLowerCase()]),
  )
  const byThread = !!input.threads
  const states = (list: Row[]): ActInput[] =>
    list.length ? [{ action: 'set', states: list.map(snapshot) }] : []
  const done = (changed: number, undo: ActInput[] = []): ActResult => ({
    changed,
    undo,
  })
  switch (action) {
    case 'read': {
      const target = rows.filter((r) => r.unread)
      return done(
        await update(db, target.map((r) => r.id), { unread: 0 }, addressById),
        states(target),
      )
    }
    case 'unread': {
      // A conversation is unread when its newest message you received is.
      let target = rows
      if (byThread) {
        const received = newestPerThread(rows, (r) => incoming(r))
        const covered = new Set(received.map((r) => r.thread_id))
        target = [
          ...received,
          ...newestPerThread(
            rows,
            (r) => r.folder !== 'outbox' && !covered.has(r.thread_id),
          ),
        ]
      }
      target = target.filter((r) => !r.unread)
      return done(
        await update(db, target.map((r) => r.id), { unread: 1 }, addressById),
        states(target),
      )
    }
    case 'star': {
      const target = (byThread ? newestPerThread(rows, (r) => r.folder !== 'outbox') : rows).filter(
        (r) => !r.starred,
      )
      return done(
        await update(db, target.map((r) => r.id), { starred: 1 }, addressById),
        states(target),
      )
    }
    case 'unstar': {
      const target = rows.filter((r) => r.starred)
      return done(
        await update(db, target.map((r) => r.id), { starred: 0 }, addressById),
        states(target),
      )
    }
    case 'archive': {
      const target = rows.filter((r) => r.folder === 'inbox' || r.folder === 'snoozed')
      const sent = target.filter((r) => !incoming(r) && r.prior_folder === 'sent')
      const received = target.filter((r) => !(!incoming(r) && r.prior_folder === 'sent'))
      let changed = 0
      if (received.length)
        changed += await move(db, received, 'archive', () => ({
          snoozed_until: null,
          prior_folder: null,
        }))
      if (sent.length)
        changed += await move(db, sent, 'sent', () => ({
          snoozed_until: null,
          prior_folder: null,
          woke_at: null,
        }))
      return done(changed, states(target))
    }
    case 'inbox': {
      const target = rows.filter(
        (r) => incoming(r) && (r.folder === 'archive' || r.folder === 'snoozed'),
      )
      return done(
        await move(db, target, 'inbox', () => ({
          snoozed_until: null,
          prior_folder: null,
          woke_at: null,
        })),
        states(target),
      )
    }
    case 'trash': {
      const target = rows.filter((r) => r.folder !== 'trash' && r.folder !== 'outbox')
      return done(
        await move(db, target, 'trash', (r) => ({
          // A snoozed message comes back from Trash to the inbox.
          prior_folder: r.folder === 'snoozed' ? 'inbox' : r.folder,
          snoozed_until: null,
        })),
        states(target),
      )
    }
    case 'restore': {
      const target = rows.filter((r) => r.folder === 'trash')
      let changed = 0
      for (const folder of SETTABLE) {
        const group = target.filter(
          (r) =>
            (r.prior_folder && r.prior_folder !== 'trash' && r.prior_folder !== 'snoozed'
              ? r.prior_folder
              : incoming(r)
                ? 'inbox'
                : 'sent') === folder,
        )
        changed += await move(db, group, folder, () => ({ prior_folder: null }))
      }
      return done(changed, states(target))
    }
    case 'delete': {
      const target = rows.filter((r) => r.folder === 'trash' || r.folder === 'quarantine')
      return done(await purgeMessages(env, db, target))
    }
    case 'spam': {
      const target = rows.filter(
        (r) => incoming(r) && ['inbox', 'archive', 'snoozed'].includes(r.folder),
      )
      const ids = target.map((r) => r.id)
      const had = await labelled(db, ids, SPAM_LABEL)
      const changed = await move(db, target, 'quarantine', () => ({
        snoozed_until: null,
        prior_folder: null,
      }))
      await setLabel(db, ids, SPAM_LABEL, true)
      const added = ids.filter((id) => !had.has(id))
      return done(changed, [
        ...states(target),
        ...(added.length ? [{ action: 'unlabel' as const, ids: added, label: SPAM_LABEL }] : []),
      ])
    }
    case 'notspam': {
      const target = rows.filter((r) => r.folder === 'quarantine')
      const ids = rows.map((r) => r.id)
      const had = [...(await labelled(db, ids, SPAM_LABEL))]
      const changed = await move(db, target, 'inbox', () => ({
        prior_folder: null,
        woke_at: null,
      }))
      await setLabel(db, had, SPAM_LABEL, false)
      return done(changed, [
        ...states(target),
        ...(had.length ? [{ action: 'label' as const, ids: had, label: SPAM_LABEL }] : []),
      ])
    }
    case 'snooze': {
      const until = input.until ?? 0
      if (!Number.isFinite(until) || until < now + 60_000 || until > now + MAX_SNOOZE_MS)
        throw new Problem(400, 'Choose a time in the future to snooze until.')
      const target = rows.filter((r) => r.folder === 'inbox' || r.folder === 'archive' || r.folder === 'snoozed')
      return done(
        await move(db, target, 'snoozed', (r) => ({
          snoozed_until: Math.round(until),
          prior_folder: r.folder === 'snoozed' ? r.prior_folder : r.folder,
          woke_at: null,
        })),
        states(target),
      )
    }
    case 'unsnooze': {
      const target = rows.filter((r) => r.folder === 'snoozed')
      return done(
        await move(db, target, 'inbox', () => ({
          snoozed_until: null,
          prior_folder: null,
          woke_at: null,
        })),
        states(target),
      )
    }
    case 'mute':
    case 'unmute': {
      const all = [...new Set(rows.map((r) => r.thread_id))]
      const muted = new Set<string>()
      for (const part of chunks(all))
        for (const r of await db.all<{ thread_id: string }>(
          `SELECT thread_id FROM muted_threads WHERE thread_id IN (${marks(part)})`,
          ...part,
        ))
          muted.add(r.thread_id)
      const threads = all.filter((t) => muted.has(t) === (action === 'unmute'))
      for (const part of chunks(threads))
        if (action === 'mute')
          await db.run(
            'INSERT INTO muted_threads(thread_id,created_at) SELECT value,? FROM json_each(?) WHERE true ON CONFLICT DO NOTHING',
            now,
            JSON.stringify(part),
          )
        else
          await db.run(
            `DELETE FROM muted_threads WHERE thread_id IN (${marks(part)})`,
            ...part,
          )
      const changed = threads.length
      if (changed) {
        const byAddr = new Map<string, string[]>()
        for (const t of threads) {
          const addr = addressByThread.get(t) ?? ''
          const list = byAddr.get(addr) ?? []
          list.push(t)
          byAddr.set(addr, list)
        }
        for (const [addr, list] of byAddr)
          await recordSyncBatch(
            db,
            'muted',
            list,
            action === 'mute' ? 'upsert' : 'delete',
            null,
            now,
            addr ? { address: addr } : undefined,
          )
      }
      if (action === 'unmute')
        return done(changed, threads.length ? [{ action: 'mute', threads }] : [])
      // Muting also takes the conversation out of the inbox.
      const target = rows.filter((r) => r.folder === 'inbox')
      await move(db, target, 'archive')
      return done(changed, [
        ...(threads.length ? [{ action: 'unmute' as const, threads }] : []),
        ...states(target),
      ])
    }
    case 'assign':
    case 'unassign': {
      const threads = [...new Set(rows.map((r) => r.thread_id))]
      if (!threads.length) return done(0)
      const prior = new Map<string, string>()
      for (const part of chunks(threads))
        for (const r of await db.all<{ thread_id: string; assignee_email: string }>(
          `SELECT thread_id, assignee_email FROM thread_assignments WHERE thread_id IN (${marks(part)})`,
          ...part,
        ))
          prior.set(r.thread_id, r.assignee_email)

      if (action === 'unassign') {
        const assigned = threads.filter((t) => prior.has(t))
        let changed = 0
        for (const part of chunks(assigned))
          changed += await db.run(
            `DELETE FROM thread_assignments WHERE thread_id IN (${marks(part)})`,
            ...part,
          )
        if (changed) {
          const byAddr = new Map<string, string[]>()
          for (const t of assigned) {
            const addr = addressByThread.get(t) ?? ''
            const list = byAddr.get(addr) ?? []
            list.push(t)
            byAddr.set(addr, list)
          }
          for (const [addr, list] of byAddr)
            await recordSyncBatch(
              db,
              'assignment',
              list,
              'delete',
              null,
              now,
              addr ? { address: addr } : undefined,
            )
        }
        const byPrior = new Map<string, string[]>()
        for (const t of assigned) {
          const prev = prior.get(t)!
          const list = byPrior.get(prev) ?? []
          list.push(t)
          byPrior.set(prev, list)
        }
        const undo: ActInput[] = [...byPrior.entries()].map(([assignee, list]) => ({
          action: 'assign',
          threads: list,
          assignee,
        }))
        return done(changed, undo)
      }

      const assignee = (input.assignee ?? '').trim().toLowerCase()
      if (!EMAIL.test(assignee) || assignee.length > 254)
        throw new Problem(400, 'Choose a valid teammate email to assign.')
      // In team workspaces, only workspace members who have access to this mailbox can be assigned.
      if (edition.member) {
        const member = await currentMember(assignee, env as Settings)
        if (!member)
          throw new Problem(400, `${assignee} is not a member of this workspace.`)
        const targetAddresses = [
          ...new Set(threads.map((t) => addressByThread.get(t)).filter((a): a is string => !!a)),
        ]
        for (const addr of targetAddresses) {
          const allowed = await canUserAccessAddress(db, assignee, addr, {
            isAdmin: member.admin,
          })
          if (!allowed)
            throw new Problem(
              403,
              `${assignee} does not have access to ${addr}.`,
            )
        }
      }
      const updated = threads.filter(
        (t) => prior.get(t)?.toLowerCase() !== assignee,
      )
      const changed = updated.length
      if (changed)
        await db.run(
          `INSERT INTO thread_assignments(thread_id, assignee_email, assigned_by, updated_at)
           SELECT value,?,?,? FROM json_each(?) WHERE true
           ON CONFLICT(thread_id) DO UPDATE SET assignee_email=excluded.assignee_email, assigned_by=excluded.assigned_by, updated_at=excluded.updated_at`,
          assignee,
          actorEmail || assignee,
          now,
          JSON.stringify(updated),
        )
      if (changed) {
        const byAddr = new Map<string, string[]>()
        for (const t of updated) {
          const addr = addressByThread.get(t) ?? ''
          const list = byAddr.get(addr) ?? []
          list.push(t)
          byAddr.set(addr, list)
        }
        for (const [addr, list] of byAddr)
          await recordSyncBatch(
            db,
            'assignment',
            list,
            'upsert',
            { assignee },
            now,
            addr ? { address: addr } : undefined,
          )
      }
      const previouslyUnassigned = updated.filter((t) => !prior.has(t))
      const byPrior = new Map<string, string[]>()
      for (const t of updated) {
        const prev = prior.get(t)
        if (!prev) continue
        const list = byPrior.get(prev) ?? []
        list.push(t)
        byPrior.set(prev, list)
      }
      const undo: ActInput[] = [
        ...(previouslyUnassigned.length
          ? [{ action: 'unassign' as const, threads: previouslyUnassigned }]
          : []),
        ...[...byPrior.entries()].map(([prev, list]) => ({
          action: 'assign' as const,
          threads: list,
          assignee: prev,
        })),
      ]
      return done(changed, undo)
    }
    case 'label':
    case 'unlabel': {
      const label = (input.label ?? '').trim()
      if (!LABEL.test(label)) throw new Problem(400, 'Labels are 1 to 40 characters.')
      const ids = rows.filter((r) => r.folder !== 'outbox').map((r) => r.id)
      const had = await labelled(db, ids, label)
      const target = ids.filter((id) => had.has(id) !== (action === 'label'))
      const changed = await setLabel(
        db,
        target,
        label,
        action === 'label',
        addressById,
      )
      return done(
        changed,
        target.length
          ? [{ action: action === 'label' ? 'unlabel' : 'label', ids: target, label }]
          : [],
      )
    }
    case 'remind':
    case 'unremind': {
      const threads = [...new Set(rows.map((r) => r.thread_id))]
      if (!threads.length) return done(0)
      const prior = new Map<string, number>()
      for (const part of chunks(threads))
        for (const r of await db.all<{ thread_id: string; remind_at: number }>(
          `SELECT thread_id, remind_at FROM follow_up_reminders WHERE thread_id IN (${marks(part)})`,
          ...part,
        ))
          prior.set(r.thread_id, r.remind_at)
      if (action === 'unremind') {
        const active = threads.filter((t) => prior.has(t))
        let changed = 0
        for (const part of chunks(active))
          changed += await db.run(
            `DELETE FROM follow_up_reminders WHERE thread_id IN (${marks(part)})`,
            ...part,
          )
        const byPrior = new Map<number, string[]>()
        for (const t of active) {
          const prev = prior.get(t)!
          const list = byPrior.get(prev) ?? []
          list.push(t)
          byPrior.set(prev, list)
        }
        const undo: ActInput[] = [...byPrior.entries()].map(([until, list]) => ({
          action: 'remind',
          threads: list,
          until,
        }))
        return done(changed, undo)
      }
      const until = validateFollowUpUntil(input.until, now)
      const picks = newestPerThread(rows, (r) => r.folder !== 'outbox')
      for (const r of picks) {
        await setFollowUpReminder(db, {
          threadId: r.thread_id,
          address: r.address,
          messageId: r.id,
          remindAt: until,
          now,
        })
      }
      const added = picks.filter((r) => !prior.has(r.thread_id)).map((r) => r.thread_id)
      const byPrior = new Map<number, string[]>()
      for (const r of picks) {
        const prev = prior.get(r.thread_id)
        if (!prev) continue
        const list = byPrior.get(prev) ?? []
        list.push(r.thread_id)
        byPrior.set(prev, list)
      }
      const undo: ActInput[] = [
        ...(added.length ? [{ action: 'unremind' as const, threads: added }] : []),
        ...[...byPrior.entries()].map(([prev, list]) => ({
          action: 'remind' as const,
          threads: list,
          until: prev,
        })),
      ]
      return done(picks.length, undo)
    }
  }
  throw new Problem(400, 'Unknown action.')
}

async function restoreStates(
  db: Store,
  list: MessageState[],
  accessScope?: AccessScope,
): Promise<ActResult> {
  const targetIds = [...new Set(list.map((s) => s.id))]
  const addressById = new Map<string, string>()
  if (targetIds.length) {
    for (const part of chunks(targetIds)) {
      const rows = await db.all<{ id: string; address: string }>(
        `SELECT id, address FROM messages WHERE id IN (${marks(part)})`,
        ...part,
      )
      for (const r of rows) {
        if (accessScope && !accessScope.unrestricted)
          assertWriteAddress(accessScope, r.address)
        addressById.set(r.id, r.address.toLowerCase())
      }
    }
  }
  const groups = new Map<string, { change: Change; ids: string[] }>()
  for (const s of list) {
    if (!(SETTABLE as readonly string[]).includes(s.folder))
      throw new Problem(400, 'Invalid change.')
    const change: Change = {
      folder: s.folder,
      unread: s.unread ? 1 : 0,
      starred: s.starred ? 1 : 0,
      prior_folder:
        s.prior_folder && (SETTABLE as readonly string[]).includes(s.prior_folder)
          ? s.prior_folder
          : null,
      snoozed_until:
        s.folder === 'snoozed' && Number.isFinite(s.snoozed_until) ? s.snoozed_until : null,
      ...(s.woke_at !== undefined
        ? { woke_at: Number.isFinite(s.woke_at) ? s.woke_at : null }
        : {}),
    }
    const key = JSON.stringify(change)
    const group = groups.get(key) ?? { change, ids: [] }
    group.ids.push(s.id)
    groups.set(key, group)
  }
  let changed = 0
  for (const { change, ids } of groups.values())
    changed += await update(db, ids, change, addressById)
  return { changed, undo: [] }
}

async function block(
  db: Store,
  input: ActInput,
  now: number,
  actorEmail = '',
  accessScope?: AccessScope,
): Promise<ActResult> {
  const pattern = blockPattern(input.pattern ?? '')
  const domain = pattern.startsWith('@') ? pattern.slice(1) : pattern.split('@')[1]
  const scoped = !!accessScope && !accessScope.workspaceWide
  const targetAddresses = scoped ? [...accessScope.write] : []
  if (scoped && !targetAddresses.length)
    throw new Problem(403, 'You do not have permission to block senders.')

  if (input.action === 'unblock') {
    if (scoped) {
      let changed = 0
      for (const addr of targetAddresses) {
        const removed = await db.run(
          'DELETE FROM address_blocked_senders WHERE lower(address)=? AND pattern=?',
          addr,
          pattern,
        )
        if (removed) {
          changed += removed
          await recordSync(db, 'blocked', pattern, 'delete', null, now, {
            address: addr,
          })
        }
      }
      return { changed, undo: changed ? [{ action: 'block', pattern }] : [] }
    }
    const changed = await db.run('DELETE FROM blocked_senders WHERE pattern=?', pattern)
    if (changed) await recordSync(db, 'blocked', pattern, 'delete')
    return { changed, undo: changed ? [{ action: 'block', pattern }] : [] }
  }
  const [own] = await db.all(
    'SELECT 1 FROM domains WHERE name=? UNION ALL SELECT 1 FROM addresses WHERE address=?',
    domain,
    pattern,
  )
  if (own) throw new Problem(400, 'You can’t block your own addresses or domains.')
  let added = 0
  if (scoped) {
    for (const addr of targetAddresses) {
      const ins = await db.run(
        'INSERT INTO address_blocked_senders(address,pattern,created_by,created_at) VALUES (?,?,?,?) ON CONFLICT(address,pattern) DO NOTHING',
        addr,
        pattern,
        actorEmail,
        now,
      )
      if (ins) {
        added += ins
        await recordSync(db, 'blocked', pattern, 'upsert', null, now, {
          address: addr,
        })
      }
    }
  } else {
    added = await db.run(
      'INSERT INTO blocked_senders(pattern,created_at) VALUES (?,?) ON CONFLICT(pattern) DO NOTHING',
      pattern,
      now,
    )
    if (added) await recordSync(db, 'blocked', pattern, 'upsert')
  }
  const undo: ActInput[] = added ? [{ action: 'unblock', pattern }] : []
  if (!input.existing) return { changed: added, undo }
  const addrClause = scoped
    ? {
        sql: 'AND lower(address) IN (SELECT value FROM json_each(?))',
        args: [JSON.stringify(targetAddresses)],
      }
    : { sql: '', args: [] as string[] }
  const rows = await db.all<Row>(
    `SELECT ${ROW_COLUMNS} FROM messages WHERE raw_key IS NOT NULL AND folder NOT IN ('trash','outbox') ${addrClause.sql} AND ${
      pattern.startsWith('@') ? "lower(sender) LIKE '%' || ?" : 'lower(sender)=?'
    } LIMIT 2000`,
    ...addrClause.args,
    pattern,
  )
  const moved = await move(db, rows, 'trash', (r) => ({
    prior_folder: r.folder === 'snoozed' ? 'inbox' : r.folder,
    snoozed_until: null,
  }))
  return {
    changed: added + moved,
    undo: [...undo, ...(rows.length ? [{ action: 'set' as const, states: rows.map(snapshot) }] : [])],
  }
}

/**
 * Deletes messages for good: the stored copies in R2 (raw mail, what you
 * sent and its files, cached HTML), then the rows. Labels, notes and the
 * search index go with the rows.
 */
export async function purgeMessages(
  env: Env,
  db: Store,
  rows: { id: string; address?: string; raw_key: string | null; content_key: string | null }[],
) {
  if (!rows.length) return 0
  const keys: string[] = []
  for (const r of rows) {
    if (r.raw_key) keys.push(r.raw_key)
    if (r.content_key) {
      keys.push(r.content_key)
      const sent = (await (await env.MAIL.get(r.content_key))
        ?.json()
        .catch(() => null)) as SentContent | null | undefined
      for (const a of sent?.attachments ?? []) keys.push(a.key)
    }
    keys.push(...(await allHtmlCacheKeys(r.id)))
  }
  for (let i = 0; i < keys.length; i += 900)
    await env.MAIL.delete(keys.slice(i, i + 900))
  let deleted = 0
  for (const part of chunks(rows.map((r) => r.id)))
    deleted += Math.min(
      part.length,
      await db.run(`DELETE FROM messages WHERE id IN (${marks(part)})`, ...part),
    )
  if (deleted) {
    const byAddr = new Map<string, string[]>()
    for (const r of rows) {
      const addr = r.address?.toLowerCase() ?? ''
      const list = byAddr.get(addr) ?? []
      list.push(r.id)
      byAddr.set(addr, list)
    }
    for (const [addr, ids] of byAddr)
      await recordSyncBatch(
        db,
        'message',
        ids,
        'delete',
        null,
        Date.now(),
        addr ? { address: addr } : undefined,
      )
  }
  return deleted
}

export function validateFollowUpUntil(until: number | undefined, now = Date.now()) {
  if (!Number.isFinite(until) || until! < now + 60_000 || until! > now + MAX_SNOOZE_MS)
    throw new Problem(400, 'Choose a time in the future for the follow-up reminder.')
  return Math.round(until!)
}

export async function setFollowUpReminder(
  db: Store,
  input: {
    threadId: string
    address: string
    messageId: string
    remindAt: number
    now?: number
  },
) {
  const now = input.now ?? Date.now()
  const remindAt = validateFollowUpUntil(input.remindAt, now)
  await db.run(
    `INSERT INTO follow_up_reminders(thread_id, address, message_id, remind_at, created_at)
     VALUES (?,?,?,?,?)
     ON CONFLICT(thread_id) DO UPDATE SET
       address=excluded.address,
       message_id=excluded.message_id,
       remind_at=excluded.remind_at,
       created_at=excluded.created_at`,
    input.threadId,
    input.address.toLowerCase(),
    input.messageId,
    remindAt,
    now,
  )
  await recordSync(db, 'follow_up', input.threadId, 'upsert', { remindAt }, now, {
    address: input.address.toLowerCase(),
  })
  return remindAt
}

export async function cancelFollowUpReminder(db: Store, threadId: string) {
  const deleted = await db.run(
    'DELETE FROM follow_up_reminders WHERE thread_id=?',
    threadId,
  )
  if (deleted) await recordSync(db, 'follow_up', threadId, 'delete')
  return deleted > 0
}

export async function followUpOf(db: Store, threadId: string): Promise<number | null> {
  const [row] = await db.all<{ remind_at: number }>(
    'SELECT remind_at FROM follow_up_reminders WHERE thread_id=?',
    threadId,
  )
  return row?.remind_at ?? null
}

/**
 * Brings snoozed mail and due follow-up reminders back to the inbox:
 * everything due, or one whole conversation when a new message arrives in it.
 * The newest message of each conversation turns unread, and lists as new.
 */
export async function wakeSnoozed(db: Store, now = Date.now(), thread?: string) {
  const due = await db.all<{ id: string; thread_id: string; created_at: number }>(
    thread
      ? "SELECT id,thread_id,created_at FROM messages WHERE folder='snoozed' AND thread_id=?"
      : "SELECT id,thread_id,created_at FROM messages WHERE folder='snoozed' AND snoozed_until<=? LIMIT 500",
    thread ?? now,
  )
  let woke = 0
  if (due.length) {
    const ids = due.map((r) => r.id)
    await update(db, ids, {
      folder: 'inbox',
      snoozed_until: null,
      prior_folder: null,
      woke_at: now,
    })
    const newest = new Map<string, { id: string; created_at: number }>()
    for (const r of due) {
      const best = newest.get(r.thread_id)
      if (!best || r.created_at > best.created_at) newest.set(r.thread_id, r)
    }
    await update(db, [...newest.values()].map((r) => r.id), { unread: 1 })
    woke += due.length
  }
  if (!thread) {
    const reminders = await db.all<{
      thread_id: string
      address: string
      message_id: string
      created_at: number
    }>(
      'SELECT thread_id, address, message_id, created_at FROM follow_up_reminders WHERE remind_at<=? LIMIT 200',
      now,
    )
    if (reminders.length) {
      const incomingWakeIds: string[] = []
      const sentWakeIds: string[] = []
      const addressById = new Map<string, string>()
      for (const rem of reminders) {
        await db.run(
          'DELETE FROM follow_up_reminders WHERE thread_id=?',
          rem.thread_id,
        )
        const [replied] = await db.all(
          "SELECT 1 FROM messages WHERE thread_id=? AND raw_key IS NOT NULL AND folder NOT IN ('trash','outbox') AND created_at>? LIMIT 1",
          rem.thread_id,
          rem.created_at,
        )
        if (replied) continue
        const [incomingRow] = await db.all<{ id: string; address: string }>(
          "SELECT id, address FROM messages WHERE thread_id=? AND raw_key IS NOT NULL AND folder NOT IN ('trash','quarantine','outbox') ORDER BY created_at DESC, id DESC LIMIT 1",
          rem.thread_id,
        )
        if (incomingRow) {
          incomingWakeIds.push(incomingRow.id)
          addressById.set(incomingRow.id, incomingRow.address.toLowerCase())
          continue
        }
        const [sentRow] = await db.all<{ id: string; address: string }>(
          "SELECT id, address FROM messages WHERE id=? AND folder NOT IN ('trash','outbox') LIMIT 1",
          rem.message_id,
        )
        if (!sentRow) continue
        sentWakeIds.push(sentRow.id)
        addressById.set(sentRow.id, sentRow.address.toLowerCase())
      }
      if (incomingWakeIds.length) {
        woke += await update(
          db,
          incomingWakeIds,
          {
            folder: 'inbox',
            unread: 1,
            snoozed_until: null,
            prior_folder: null,
            woke_at: now,
          },
          addressById,
        )
      }
      if (sentWakeIds.length) {
        woke += await update(
          db,
          sentWakeIds,
          {
            folder: 'inbox',
            unread: 1,
            snoozed_until: null,
            prior_folder: 'sent',
            woke_at: now,
          },
          addressById,
        )
      }
    }
  }
  return woke
}

/**
 * Reads mail with snoozed messages that are due already back in the inbox,
 * even between cron runs. Mostly none are, so it reads right away and only
 * reads again when some came back.
 */
export async function afterWaking<T>(db: Store, read: () => Promise<T>) {
  const [woke, result] = await Promise.all([wakeSnoozed(db), read()])
  return woke ? read() : result
}

/** Every few minutes: snoozed mail that's due, and Trash older than 30 days. */
export async function mailHousekeeping(env: Env, db: Store, now = Date.now()) {
  const woke = await wakeSnoozed(db, now)
  const expired = await db.all<{ id: string; raw_key: string | null; content_key: string | null }>(
    "SELECT id,raw_key,content_key FROM messages WHERE folder='trash' AND coalesce(held_at,created_at)<? LIMIT 500",
    now - TRASH_DAYS * 86_400_000,
  )
  await syncHousekeeping(db, now)
  return { woke, trashPurged: await purgeMessages(env, db, expired) }
}

/** Whether new mail in this conversation should skip the inbox. */
export async function isMuted(db: Store, thread: string) {
  const [row] = await db.all('SELECT 1 FROM muted_threads WHERE thread_id=?', thread)
  return !!row
}

/** Current teammate assigned to a conversation, or null if unassigned. */
export async function assigneeOf(db: Store, thread: string): Promise<string | null> {
  const [row] = await db.all<{ assignee_email: string }>(
    'SELECT assignee_email FROM thread_assignments WHERE thread_id=?',
    thread,
  )
  return row?.assignee_email ?? null
}

/** Empty Trash now: deletes what's in it for good, in batches. With a scope, only those inboxes' mail. */
export async function emptyTrash(
  env: Env,
  db: Store,
  scope?: string,
  accessScope?: AccessScope,
) {
  const only = scopeFilter(scope)
  const allowed =
    accessScope && !accessScope.unrestricted
      ? accessScope.write.size
        ? {
            sql: 'lower(m.address) IN (SELECT value FROM json_each(?))',
            args: [JSON.stringify([...accessScope.write])],
          }
        : { sql: '1=0', args: [] as string[] }
      : null
  let deleted = 0
  for (let round = 0; round < 20; round++) {
    const rows = await db.all<{
      id: string
      address: string
      raw_key: string | null
      content_key: string | null
    }>(
      `SELECT m.id,m.address,m.raw_key,m.content_key FROM messages m WHERE m.folder='trash' ${allowed ? 'AND ' + allowed.sql : ''} ${only ? 'AND ' + only.sql : ''} LIMIT 250`,
      ...(allowed?.args ?? []),
      ...(only?.args ?? []),
    )
    if (!rows.length) break
    deleted += await purgeMessages(env, db, rows)
  }
  return deleted
}
