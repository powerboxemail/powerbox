import type { Store } from '@powerbox/storage'
import type { Contact } from '../model'
import { addressSql, type AccessScope } from './access-scope'

/** Recent messages looked at, in each direction, and how many people to name. */
const LOOK_BACK = 2000
const MOST = 1000

const ADDRESS =
  /[^\s<>(),;:"[\]\\]+@[^\s@<>(),;:"[\]\\]+\.[^\s@<>(),;:"[\]\\]+/g
/** Mailboxes nobody reads, so not worth writing to. */
const UNATTENDED =
  /^(no|do-?not|dont)[-_.]?reply|^(mailer-daemon|postmaster|bounces?)\b/

/**
 * People this workspace (or this member's assigned mailboxes) writes with,
 * to suggest while filling in a form: whoever they wrote to first, newest
 * first, then who wrote to them. Spam and trash are left out.
 *
 * When scoped to a subset of addresses, only messages from those addresses are
 * scanned so private contacts never leak across members, and active workspace
 * directory addresses outside the member's own mailboxes are included for easy
 * internal teammate autocomplete.
 */
export async function contacts(
  db: Store,
  accessScope?: AccessScope,
): Promise<Contact[]> {
  const clause = accessScope ? addressSql(accessScope, 'address') : null
  const scopeWhere = clause ? `AND ${clause.sql}` : ''
  const scopeArgs = clause ? clause.args : []
  const [own, sent, received] = await Promise.all([
    db.all<{ address: string; display_name: string | null; active: number }>(
      'SELECT address, display_name, active FROM addresses',
    ),
    db.all<{ recipient: string }>(
      `SELECT recipient FROM messages WHERE folder='sent' ${scopeWhere} ORDER BY created_at DESC LIMIT ?`,
      ...scopeArgs,
      LOOK_BACK,
    ),
    db.all<{ sender: string; sender_name: string | null }>(
      `SELECT sender, sender_name FROM messages WHERE folder IN ('inbox','archive') ${scopeWhere} ORDER BY created_at DESC LIMIT ?`,
      ...scopeArgs,
      LOOK_BACK,
    ),
  ])
  const scoped = !!accessScope && !accessScope.unrestricted
  // Exclude the actor's own addresses; when unrestricted (single owner / full admin),
  // exclude all workspace addresses just as before.
  const mine = scoped
    ? new Set([...accessScope.read])
    : new Set(own.map((a) => a.address.toLowerCase()))
  const names = new Map<string, string>()
  const found = new Set<string>()
  const add = (field: string) => {
    for (const match of field.toLowerCase().match(ADDRESS) ?? [])
      if (!mine.has(match) && !UNATTENDED.test(match)) found.add(match)
  }
  for (const m of sent) add(m.recipient)
  for (const m of received) {
    add(m.sender)
    const email = m.sender.toLowerCase().match(ADDRESS)?.[0]
    if (email && m.sender_name && !names.has(email))
      names.set(email, m.sender_name)
  }
  // In scoped team mode, include coworkers' active directory addresses for internal autocomplete.
  if (scoped) {
    for (const a of own) {
      const addr = a.address.toLowerCase()
      if (!a.active || mine.has(addr)) continue
      found.add(addr)
      if (a.display_name && !names.has(addr)) names.set(addr, a.display_name)
    }
  }
  return [...found]
    .slice(0, MOST)
    .map((email) => ({ email, name: names.get(email) ?? null }))
}
