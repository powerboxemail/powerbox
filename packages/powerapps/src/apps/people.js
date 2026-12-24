// @ts-check
/** @typedef {import('../types').MailEvent} MailEvent */
/** @typedef {ReturnType<typeof import('../runtime/core.js').createPb>} Pb */

/** @type {import('../types').Manifest} */
export const manifest = {
  id: 'people',
  name: 'People',
  description:
    'Shows who you’re talking to beside each message: how long you’ve been in touch, who wrote last, and your other conversations with them.',
  icon: 'users',
  version: '1.0.0',
  events: ['panel'],
  permissions: ['mail.search'],
}

/** As many as one search returns. */
const MOST = 50
/** How many other conversations to list. */
const SHOWN = 4

/** @param {string} subject */
const topic = (subject) => subject.replace(/^((re|fwd?|aw|wg|sv|tr)\s*:\s*)+/i, '').trim() || '(No subject)'

/** @param {number} n */
const count = (n) => (n >= MOST ? `${MOST}+` : String(n))

export default {
  manifest,

  /** @param {MailEvent} mail @param {Pb} pb */
  async onPanel(mail, pb) {
    const s = mail.signals
    // Newsletters and automatic mail aren't from a person.
    if (s.fromApp || (!mail.outgoing && (s.bulk || s.mailingList || s.noReply || s.autoSubmitted || s.ownAddress))) return []
    const who = (mail.outgoing ? mail.to[0] : mail.from.address)?.toLowerCase()
    if (!who || !pb.can('mail.search')) return []
    // Search matches words, so an address can turn up in someone else's.
    const [from, to] = await Promise.all([
      pb.mail.search(`from:"${who}"`, MOST).then((all) => all.filter((m) => m.from.address.toLowerCase() === who)),
      pb.mail.search(`to:"${who}" in:sent`, MOST).then((all) => all.filter((m) => m.to.some((t) => t.toLowerCase() === who))),
    ])
    const all = [...new Map([...from, ...to].map((m) => [m.id, m])).values()].sort((a, b) => b.receivedAt - a.receivedAt)
    const name = (mail.outgoing ? null : mail.from.name) || from.find((m) => m.from.name)?.from.name || who
    if (all.length < 2)
      return pb.card({
        title: name,
        body: (name === who ? '' : who + '\n') + (mail.outgoing ? 'Your first message to them.' : 'You haven’t been in touch before.'),
      })
    const others = [...new Map(all.filter((m) => m.threadId !== mail.threadId).reverse().map((m) => [m.threadId, m])).values()]
      .sort((a, b) => b.receivedAt - a.receivedAt)
      .slice(0, SHOWN)
    const full = from.length >= MOST || to.length >= MOST
    return pb.card({
      title: name,
      body: name === who ? undefined : who,
      fields: [
        // Past the most a search returns, the oldest it found isn't the first.
        ...(full ? [] : [{ label: 'Since', value: pb.local(all[all.length - 1].receivedAt).date }]),
        { label: 'Messages', value: `${count(from.length)} from them, ${count(to.length)} from you` },
      ],
      table: others.length
        ? {
            columns: [
              { key: 'subject', label: 'Other conversations' },
              { key: 'date', label: 'Last message' },
            ],
            rows: others.map((m) => ({
              cells: { subject: topic(m.subject).slice(0, 200), date: pb.local(m.receivedAt).date },
              messageId: m.id,
            })),
          }
        : undefined,
    })
  },
}
