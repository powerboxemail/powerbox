import type { Store } from '@powerbox/storage'
import type { Contact } from '../model'

/** Recent messages looked at, in each direction, and how many people to name. */
const LOOK_BACK = 2000
const MOST = 1000

const ADDRESS =
  /[^\s<>(),;:"[\]\\]+@[^\s@<>(),;:"[\]\\]+\.[^\s@<>(),;:"[\]\\]+/g
/** Mailboxes nobody reads, so not worth writing to. */
const UNATTENDED =
  /^(no|do-?not|dont)[-_.]?reply|^(mailer-daemon|postmaster|bounces?)\b/

/**
 * People this workspace writes with, to suggest while filling in a form:
 * whoever it wrote to first, newest first, then who wrote to it. Its own
 * addresses, spam and trash are left out.
 */
export async function contacts(db: Store): Promise<Contact[]> {
  const [own, sent, received] = await Promise.all([
    db.all<{ address: string }>('SELECT address FROM addresses'),
    db.all<{ recipient: string }>(
      "SELECT recipient FROM messages WHERE folder='sent' ORDER BY created_at DESC LIMIT ?",
      LOOK_BACK,
    ),
    db.all<{ sender: string; sender_name: string | null }>(
      "SELECT sender, sender_name FROM messages WHERE folder IN ('inbox','archive') ORDER BY created_at DESC LIMIT ?",
      LOOK_BACK,
    ),
  ])
  const mine = new Set(own.map((a) => a.address.toLowerCase()))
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
  return [...found]
    .slice(0, MOST)
    .map((email) => ({ email, name: names.get(email) ?? null }))
}
