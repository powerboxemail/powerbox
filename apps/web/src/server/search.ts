import type { Store, Value } from '@powerbox/storage'
import type { AppChip } from '../apps-model'
import { scopeParts } from '../inbox-scope'
import { LIST_PAGE_SIZE } from '../model'
import { addressSql, type AccessScope } from './access-scope'

/**
 * Mail search. A query is free text plus Gmail-style operators:
 *
 *   from:ana  to:billing@  subject:"march invoice"  "exact phrase"  -word
 *   has:attachment  is:unread|read|starred|unstarred|muted  label:receipt
 *   after:2026-01-31  before:2026/03/01  newer_than:7d  older_than:1y
 *   in:inbox|sent|archive|outbox|quarantine|starred|snoozed|trash|all
 *
 * Results are conversations: each row is the newest matching message of its
 * conversation, with counts and people from the whole conversation.
 *
 * Text goes to the FTS5 index (prefix matching, so results appear while you
 * type); operators become indexed SQL filters. Every user value is bound or
 * quoted as an FTS string, never spliced into SQL or FTS syntax.
 */

export const FOLDERS = [
  'inbox',
  'sent',
  'starred',
  'snoozed',
  'outbox',
  'archive',
  'quarantine',
  'trash',
] as const
export type ListFolder = (typeof FOLDERS)[number]

export type ParsedQuery = {
  /** FTS5 expression for terms that must match ('' when none). */
  match: string
  /** FTS5 expression for terms that must not match ('' when none). */
  exclude: string
  where: string[]
  args: (string | number)[]
  /** Folder named by in:, overriding the current one; 'all' searches everywhere. */
  folder?: ListFolder | 'all'
}

const MAX_TERMS = 24
const word = /[\p{L}\p{N}]/u
const quote = (text: string) => '"' + text.replace(/"/g, '""') + '"'
/** One user term as an FTS string; prefix-matched unless it was quoted. */
const term = (text: string, exact: boolean) =>
  word.test(text) ? quote(text) + (exact ? '' : '*') : ''

const COLUMNS: Record<string, string> = {
  from: '{sender sender_name}',
  to: 'recipient',
  subject: 'subject',
  body: 'body',
}

const DAY = 86_400_000
function parseDate(value: string, offsetMinutes: number) {
  const m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(value)
  if (!m) return null
  const ms = Date.UTC(+m[1], +m[2] - 1, +m[3])
  return Number.isFinite(ms) ? ms + offsetMinutes * 60_000 : null
}
function parseAge(value: string) {
  const m = /^(\d{1,4})([dwmy])$/i.exec(value)
  if (!m) return null
  const unit = { d: 1, w: 7, m: 30, y: 365 }[m[2].toLowerCase() as 'd']
  return +m[1] * unit * DAY
}

/**
 * Parses a search box query. `offsetMinutes` is the browser's
 * getTimezoneOffset(), so dates mean the user's local midnight.
 */
export function parseQuery(
  query: string,
  offsetMinutes = 0,
  now = Date.now(),
  actorEmail?: string,
): ParsedQuery {
  const must: string[] = []
  const mustNot: string[] = []
  const where: string[] = []
  const args: (string | number)[] = []
  let folder: ParsedQuery['folder']
  const pattern = /(-?)(?:([a-z_]+):)?(?:"([^"]*)"?|(\S+))/gi
  let count = 0
  for (const m of query.slice(0, 500).matchAll(pattern)) {
    if (++count > MAX_TERMS) break
    const negate = m[1] === '-'
    const op = m[2]?.toLowerCase()
    const exact = m[3] !== undefined
    const value = (m[3] ?? m[4] ?? '').trim()
    const lower = value.toLowerCase()
    const text = (expr: string) => {
      if (expr) (negate ? mustNot : must).push(expr)
    }
    switch (op) {
      case 'from':
      case 'to':
      case 'subject':
      case 'body': {
        const t = term(value, exact)
        if (t) text(COLUMNS[op] + ' : ' + t)
        continue
      }
      case 'assigned':
        if (lower === 'unassigned' || lower === 'none') {
          where.push(
            (negate ? '' : 'NOT ') +
              'EXISTS (SELECT 1 FROM thread_assignments ta WHERE ta.thread_id=m.thread_id)',
          )
          continue
        }
        if (lower === 'me' && actorEmail) {
          where.push(
            (negate ? 'NOT ' : '') +
              'EXISTS (SELECT 1 FROM thread_assignments ta WHERE ta.thread_id=m.thread_id AND lower(ta.assignee_email)=lower(?))',
          )
          args.push(actorEmail)
          continue
        }
        if (value) {
          where.push(
            (negate ? 'NOT ' : '') +
              'EXISTS (SELECT 1 FROM thread_assignments ta WHERE ta.thread_id=m.thread_id AND lower(ta.assignee_email)=lower(?))',
          )
          args.push(lower)
          continue
        }
        break
      case 'label':
        if (value) {
          where.push(
            (negate ? 'NOT ' : '') +
              'EXISTS (SELECT 1 FROM message_labels l WHERE l.message_id=m.id AND l.label=?)',
          )
          args.push(value)
          continue
        }
        break
      case 'has':
        if (/^attachments?$/.test(lower)) {
          where.push(negate ? "m.attachments='[]'" : "m.attachments<>'[]'")
          continue
        }
        break
      case 'is': {
        const flags: Record<string, string> = {
          unread: 'm.unread=1',
          read: 'm.unread=0',
          starred: 'm.starred=1',
          unstarred: 'm.starred=0',
          muted:
            'EXISTS (SELECT 1 FROM muted_threads t WHERE t.thread_id=m.thread_id)',
        }
        if (flags[lower]) {
          where.push(negate ? `NOT (${flags[lower]})` : flags[lower])
          continue
        }
        break
      }
      case 'after':
      case 'before': {
        const at = parseDate(value, offsetMinutes)
        if (at !== null) {
          // after: is inclusive of that day, before: is exclusive (as in Gmail).
          where.push(op === 'after' ? 'm.created_at>=?' : 'm.created_at<?')
          args.push(at)
          continue
        }
        break
      }
      case 'newer_than':
      case 'older_than': {
        const age = parseAge(value)
        if (age !== null) {
          where.push(op === 'newer_than' ? 'm.created_at>=?' : 'm.created_at<?')
          args.push(now - age)
          continue
        }
        break
      }
      case 'in':
        if (lower === 'all' || lower === 'anywhere') {
          folder = 'all'
          continue
        }
        if ((FOLDERS as readonly string[]).includes(lower)) {
          folder = lower as ListFolder
          continue
        }
        break
    }
    // Plain words, and operators we don't know, are searched as text.
    for (const piece of (op ? op + ':' + value : value).split(/\s+/)) {
      // Excluded words match exactly; wanted ones also match as prefixes.
      if (!exact) text(term(piece, negate))
    }
    if (exact) text(term(value, true))
  }
  return {
    match: must.join(' AND '),
    exclude: mustNot.join(' OR '),
    where,
    args,
    folder,
  }
}

export type SearchRow = {
  id: string
  address: string
  folder: string
  sender: string
  sender_name: string | null
  recipient: string
  subject: string
  body: string
  created_at: number
  unread: number
  starred: number
  delivery: string
  thread_id: string
  reply_to: string | null
  attachments: string
  snoozed_until: number | null
  woke_at: number | null
  /** Subject and body excerpt with matches between \u0002 and \u0003. */
  hit_subject?: string
  hit_body?: string
}

/** A conversation in a list: its newest matching message, plus the whole conversation's state. */
export type ConversationRow = Omit<SearchRow, 'unread' | 'starred'> & {
  /** Any message unread, or starred. */
  unread: number
  starred: number
  /** Messages in the conversation (in Trash: those in Trash). */
  count: number
  /** Who wrote, oldest first; '' stands for you. */
  people: string[]
  /** Files across the conversation. */
  files: number
  labels: string[]
  /** What apps say about it, the newest thing each says. */
  chips: AppChip[]
  muted: boolean
  assignee: string | null
}

const COLUMNS_SQL =
  'm.id,m.address,m.folder,m.sender,m.sender_name,m.recipient,m.subject,substr(m.body,1,140) body,m.created_at,m.unread,m.starred,m.delivery,m.thread_id,m.reply_to,m.attachments,m.snoozed_until,m.woke_at'
export const PAGE_SIZE = LIST_PAGE_SIZE

/** When a message lists: when it arrived, or came back from snooze. As in the messages_listed index. */
const LISTED_SQL = 'coalesce(m.woke_at,m.created_at)'

/**
 * A page of conversations (and one more, to tell if there's a next page) from
 * a search or Snoozed. The newest hit of each conversation stands for it.
 * Conversations sort by their newest hit, or when it came back from snooze;
 * Snoozed sorts by when each comes back.
 */
function matchingRows(
  db: Store,
  folder: ListFolder | 'all',
  match: string,
  filter: string,
  args: Value[],
  page: number,
) {
  const order =
    folder === 'snoozed' ? 'wakes_at ASC, id DESC' : 'listed_at DESC, id DESC'
  // Columns are read only for the page's rows, not for every match.
  return db.all<SearchRow>(
    `WITH page AS (
      SELECT * FROM (SELECT m.id,
        row_number() OVER (PARTITION BY m.thread_id ORDER BY m.created_at DESC, m.id DESC) rn,
        max(${LISTED_SQL}) OVER (PARTITION BY m.thread_id) listed_at,
        min(m.snoozed_until) OVER (PARTITION BY m.thread_id) wakes_at
        FROM ${match ? 'messages_fts JOIN messages m ON m.id=messages_fts.id WHERE messages_fts MATCH ? AND' : 'messages m WHERE'} ${filter})
      WHERE rn=1 ORDER BY ${order} LIMIT ? OFFSET ?)
    SELECT ${COLUMNS_SQL} FROM page JOIN messages m ON m.id=page.id
    ORDER BY ${order.replace('id', 'm.id')}`,
    ...(match ? [match] : []),
    ...args,
    PAGE_SIZE + 1,
    page * PAGE_SIZE,
  )
}

/**
 * The same page without search words, for plain folders. It reads the newest
 * messages first and stops once they hold enough conversations, so opening a
 * folder costs the same however much mail is in it.
 */
async function newestRows(
  db: Store,
  filter: string,
  args: Value[],
  page: number,
) {
  const needed = (page + 1) * PAGE_SIZE + 1
  // Numbered, since the filter is in the query twice.
  let n = 0
  const numbered = filter.replace(/\?/g, () => '?' + ++n)
  // -1 reads everything: a few very long conversations, or a rare filter.
  for (const most of [needed * 4, needed * 40, -1]) {
    const rows = await db.all<SearchRow & { enough: number }>(
      `WITH recent AS (
        SELECT m.thread_id, ${LISTED_SQL} listed FROM messages m
        WHERE ${numbered} ORDER BY listed DESC LIMIT ?${n + 1}),
      found AS (SELECT thread_id, max(listed) listed_at FROM recent GROUP BY thread_id),
      page AS (
        SELECT listed_at, (SELECT m.id FROM messages m WHERE m.thread_id=found.thread_id AND ${numbered}
          ORDER BY m.created_at DESC, m.id DESC LIMIT 1) id
        FROM found ORDER BY listed_at DESC, id DESC LIMIT ?${n + 2} OFFSET ?${n + 3})
      SELECT ${COLUMNS_SQL},
        -- Conversations as old as the last message read may not all be in yet.
        ((SELECT count(*) FROM recent)<>?${n + 1}
          OR (SELECT count(*) FROM found WHERE listed_at>(SELECT min(listed) FROM recent))>=?${n + 4}) enough
      FROM page JOIN messages m ON m.id=page.id
      ORDER BY page.listed_at DESC, m.id DESC`,
      ...args,
      most,
      PAGE_SIZE + 1,
      page * PAGE_SIZE,
      needed,
    )
    if (most < 0 || rows[0]?.enough)
      return rows.map(({ enough: _, ...row }) => row)
    // Nothing at all was read, so there's nothing more to find.
    if (!rows.length && page === 0) return []
  }
  return []
}

/** Limits messages `m` to the chosen inboxes, or null for all of them. */
export function scopeFilter(
  scope?: string,
): { sql: string; args: string[] } | null {
  const parts = scopeParts(scope)
  if (!parts.length) return null
  if (parts.length > 1)
    // As JSON, since D1 takes at most 100 parameters.
    return {
      sql: `(+m.address IN (SELECT value FROM json_each(?))
      OR substr(m.address,instr(m.address,'@')) IN (SELECT value FROM json_each(?)))`,
      args: [
        JSON.stringify(parts.filter((s) => !s.startsWith('@'))),
        JSON.stringify(parts.filter((s) => s.startsWith('@'))),
      ],
    }
  const [only] = parts
  return only.startsWith('@')
    ? { sql: 'substr(m.address,-length(?))=?', args: [only, only] }
    : // The + keeps SQLite on messages_listed, which is in the list's order.
      { sql: '+m.address=?', args: [only] }
}

/** One page of a folder's conversations, filtered by a search query, newest first. */
export async function searchMessages(
  db: Store,
  input: {
    folder: ListFolder
    query: string
    page: number
    scope: string
    offsetMinutes?: number
    actorEmail?: string
    accessScope?: AccessScope
    includeApps?: boolean
  },
) {
  const q = parseQuery(
    input.query,
    input.offsetMinutes,
    Date.now(),
    input.actorEmail,
  )
  const where = [...q.where]
  const args = [...q.args]
  const folder = q.folder ?? input.folder
  // Starred and "all" leave out Trash, as Gmail's All Mail does.
  if (folder === 'starred') where.push("m.starred=1 AND m.folder<>'trash'")
  else if (folder === 'all') where.push("m.folder<>'trash'")
  else if (folder === 'sent')
    where.push(
      "(m.folder='sent' OR (m.raw_key IS NULL AND m.prior_folder='sent' AND m.folder IN ('inbox','snoozed')))",
    )
  // Searching the inbox also finds archived mail; each row says where it is.
  else if (folder === 'inbox' && !q.folder && input.query.trim())
    where.push("m.folder IN ('inbox','archive')")
  else {
    where.unshift('m.folder=?')
    args.unshift(folder)
  }
  const allowed = input.accessScope
    ? addressSql(input.accessScope, 'm.address')
    : null
  if (allowed) {
    where.push(allowed.sql)
    args.push(...allowed.args)
  }
  const scope = scopeFilter(input.scope)
  if (scope) {
    where.push(scope.sql)
    args.push(...scope.args)
  }
  if (q.exclude) {
    where.push(
      'm.id NOT IN (SELECT id FROM messages_fts WHERE messages_fts MATCH ?)',
    )
    args.push(q.exclude)
  }
  const filter = where.length ? where.join(' AND ') : '1=1'
  const rows =
    q.match || folder === 'snoozed'
      ? await matchingRows(db, folder, q.match, filter, args, input.page)
      : await newestRows(db, filter, args, input.page)
  const page = rows.slice(0, PAGE_SIZE)
  // Highlights only work in a plain query on the index, so they're fetched
  // for this page's rows afterwards.
  if (q.match && page.length) {
    const hits = await db.all<{
      id: string
      hit_subject: string
      hit_body: string
    }>(
      `SELECT messages_fts.id id,
        highlight(messages_fts,1,char(2),char(3)) hit_subject,
        snippet(messages_fts,5,char(2),char(3),'…',18) hit_body
      FROM messages_fts WHERE messages_fts MATCH ? AND messages_fts.id IN (${page.map(() => '?').join(',')})`,
      q.match,
      ...page.map((r) => r.id),
    )
    const byId = new Map(hits.map((h) => [h.id, h]))
    for (const r of page) {
      const hit = byId.get(r.id)
      if (hit) {
        r.hit_subject = hit.hit_subject
        r.hit_body = hit.hit_body
      }
    }
  }
  return {
    items: await conversations(db, page, folder === 'trash', input.includeApps ?? true),
    more: rows.length > PAGE_SIZE,
    folder,
  }
}

/** Adds each conversation's counts, people, labels and mute state. */
async function conversations(
  db: Store,
  rows: SearchRow[],
  trash: boolean,
  includeApps: boolean,
): Promise<ConversationRow[]> {
  if (!rows.length) return []
  const threads = rows.map((r) => r.thread_id)
  const marks = threads.map(() => '?').join(',')
  const messagesOf = db.all<{
    thread_id: string
    sender: string
    sender_name: string | null
    outgoing: number
    unread: number
    starred: number
    files: number
    labels: string
    chips: string
    drafted: string | null
  }>(
    `SELECT m.thread_id, m.sender, m.sender_name, m.raw_key IS NULL outgoing, m.unread, m.starred,
      json_array_length(m.attachments) files,
      (SELECT json_group_array(label) FROM message_labels l WHERE l.message_id=m.id) labels,
      ${includeApps ? `(SELECT json_group_array(json_object('app',c.app_id,'text',c.text,'tone',c.tone)) FROM message_chips c
        WHERE c.message_id=m.id AND (c.expires_at IS NULL OR c.expires_at>?)) chips,
      (SELECT a.app_id FROM app_drafts a JOIN drafts d ON d.id=a.draft_id WHERE a.message_id=m.id LIMIT 1) drafted` : "'[]' chips, NULL drafted"}
    FROM messages m WHERE m.thread_id IN (${marks}) AND m.folder ${trash ? '=' : '<>'} 'trash'
    ORDER BY m.created_at, m.id`,
    ...(includeApps ? [Date.now()] : []),
    ...threads,
  )
  const [all, mutedRows, assigned] = await Promise.all([
    messagesOf,
    db.all<{ thread_id: string }>(
      `SELECT thread_id FROM muted_threads WHERE thread_id IN (${marks})`,
      ...threads,
    ),
    db.all<{ thread_id: string; assignee_email: string }>(
      `SELECT thread_id, assignee_email FROM thread_assignments WHERE thread_id IN (${marks})`,
      ...threads,
    ),
  ])
  const muted = new Set(mutedRows.map((r) => r.thread_id))
  const assignees = new Map(
    assigned.map((r) => [r.thread_id, r.assignee_email]),
  )
  return rows.map((row) => {
    const messages = all.filter((m) => m.thread_id === row.thread_id)
    const people: string[] = []
    for (const m of messages) {
      const name = m.outgoing ? '' : m.sender_name || m.sender
      if (people[people.length - 1] !== name) people.push(name)
    }
    const labels = new Set<string>()
    for (const m of messages)
      for (const l of JSON.parse(m.labels || '[]') as (string | null)[])
        if (l) labels.add(l)
    const chips = new Map<string, AppChip>()
    if (includeApps)
      for (const m of messages) {
        for (const c of JSON.parse(m.chips) as AppChip[]) chips.set(c.app, c)
        // A reply an app wrote that waits in Drafts. Sent or deleted, it's gone from here.
        if (m.drafted)
          chips.set(m.drafted, {
            app: m.drafted,
            text: 'Draft ready',
            tone: 'success',
          })
      }
    return {
      ...row,
      unread: messages.some((m) => m.unread) ? 1 : row.unread,
      starred: messages.some((m) => m.starred) ? 1 : row.starred,
      count: messages.length || 1,
      people: [...new Set(people)],
      files: messages.reduce((n, m) => n + (m.files || 0), 0),
      labels: [...labels],
      chips: [...chips.values()],
      muted: muted.has(row.thread_id),
      assignee: assignees.get(row.thread_id) ?? null,
    }
  })
}
