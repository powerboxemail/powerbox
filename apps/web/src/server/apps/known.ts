import type { Store } from '@powerbox/storage'
import { registrable } from './events'

/**
 * What powerbox knows about a sender before this message: whether you've
 * been in touch, and whether someone else you know goes by the same name.
 * A stranger using a colleague's name is how most payment fraud starts.
 */
export async function knownSender(db: Store, sender: string, name: string | null) {
  const address = sender.toLowerCase()
  const [wrote] = await db.all("SELECT 1 FROM messages WHERE sender IN (?,?) AND folder IN ('inbox','archive','trash') LIMIT 1", sender, address)
  const [written] = wrote
    ? [true]
    : await db.all("SELECT 1 FROM messages WHERE folder='sent' AND instr(lower(recipient),?)>0 LIMIT 1", address)
  const firstContact = !wrote && !written
  let impersonates: string | null = null
  const clean = (name ?? '').trim()
  // Two words at least: “Support” or “Billing” isn't anyone in particular.
  if (firstContact && /\p{L}{2,}\s+\p{L}{2,}/u.test(clean)) {
    const domain = registrable(address.split('@')[1] ?? '')
    const others = await db.all<{ sender: string; n: number }>(
      `SELECT lower(sender) sender, count(*) n FROM messages WHERE lower(sender_name)=lower(?)
      AND folder IN ('inbox','archive','sent') GROUP BY lower(sender) ORDER BY n DESC LIMIT 5`,
      clean,
    )
    impersonates = others.find((o) => registrable(o.sender.split('@')[1] ?? '') !== domain)?.sender ?? null
  }
  return { firstContact, impersonates }
}
