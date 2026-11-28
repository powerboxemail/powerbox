import type { Store } from '@powerbox/storage'

/**
 * Mail search. A query is free text plus Gmail-style operators:
 *
 *   from:ana  to:billing@  subject:"march invoice"  "exact phrase"  -word
 *   has:attachment  is:unread|read|starred|unstarred  label:receipt
 *   after:2026-01-31  before:2026/03/01  newer_than:7d  older_than:1y
 *   in:inbox|sent|archive|outbox|quarantine|starred|all
 *
 * Text goes to the FTS5 index (prefix matching, so results appear while you
 * type); operators become indexed SQL filters. Every user value is bound or
 * quoted as an FTS string, never spliced into SQL or FTS syntax.
 */

export const FOLDERS = [
  'inbox',
  'sent',
  'starred',
  'outbox',
  'archive',
  'quarantine',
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
  /** JSON array of the message's labels. */
  labels: string
  /** Subject and body excerpt with matches between \u0002 and \u0003. */
  hit_subject?: string
  hit_body?: string
}

const COLUMNS_SQL =
  'm.id,m.address,m.folder,m.sender,m.sender_name,m.recipient,m.subject,substr(m.body,1,140) body,m.created_at,m.unread,m.starred,m.delivery,m.thread_id,m.reply_to,m.attachments,(SELECT json_group_array(label) FROM message_labels l WHERE l.message_id=m.id) labels'
export const PAGE_SIZE = 40

/** One page of a folder, filtered by a search query, newest first. */
export async function searchMessages(
  db: Store,
  input: {
    folder: ListFolder
    query: string
    page: number
    scope: string
    offsetMinutes?: number
  },
) {
  const q = parseQuery(input.query, input.offsetMinutes)
  const where = [...q.where]
  const args = [...q.args]
  const folder = q.folder ?? input.folder
  if (folder === 'starred') where.push('m.starred=1')
  else if (folder !== 'all') {
    where.unshift('m.folder=?')
    args.unshift(folder)
  }
  if (input.scope.startsWith('@')) {
    where.push('substr(m.address,-length(?))=?')
    args.push(input.scope, input.scope)
  } else if (input.scope) {
    where.push('m.address=?')
    args.push(input.scope)
  }
  if (q.exclude) {
    where.push(
      'm.id NOT IN (SELECT id FROM messages_fts WHERE messages_fts MATCH ?)',
    )
    args.push(q.exclude)
  }
  const filter = where.length ? where.join(' AND ') : '1=1'
  const limit = [PAGE_SIZE + 1, input.page * PAGE_SIZE]
  const rows = q.match
    ? await db.all<SearchRow>(
        `SELECT ${COLUMNS_SQL},
          highlight(messages_fts,1,char(2),char(3)) hit_subject,
          snippet(messages_fts,5,char(2),char(3),'…',18) hit_body
        FROM messages_fts JOIN messages m ON m.id=messages_fts.id
        WHERE messages_fts MATCH ? AND ${filter}
        ORDER BY m.created_at DESC,m.id DESC LIMIT ? OFFSET ?`,
        q.match,
        ...args,
        ...limit,
      )
    : await db.all<SearchRow>(
        `SELECT ${COLUMNS_SQL} FROM messages m WHERE ${filter}
        ORDER BY m.created_at DESC,m.id DESC LIMIT ? OFFSET ?`,
        ...args,
        ...limit,
      )
  return {
    items: rows.slice(0, PAGE_SIZE),
    more: rows.length > PAGE_SIZE,
    folder,
  }
}
