// @ts-check
/** @typedef {import('../types').MailEvent} MailEvent */
/** @typedef {import('../types').WritingDraft} WritingDraft */
/** @typedef {import('../types').Card} Card */
/** @typedef {ReturnType<typeof import('../runtime/core.js').createPb>} Pb */

/** @type {import('../types').Manifest} */
export const manifest = {
  id: 'saved-replies',
  name: 'Saved Replies',
  description:
    'Keeps the answers you write again and again, and puts one in your message with a click. Write {name} where the other person’s first name goes; it’s left out when the name isn’t known.',
  icon: 'message',
  version: '1.0.0',
  events: ['command', 'compose', 'home'],
  permissions: ['mail.read', 'drafts.create', 'storage'],
  commands: [
    { id: 'keep', label: 'Save as a reply to use again', context: 'message' },
    { id: 'insert', label: 'Insert', context: 'card' },
    { id: 'save', label: 'Save', context: 'card' },
    { id: 'remove', label: 'Remove', context: 'card' },
  ],
}

/** @typedef {{ title: string, text: string, used: number, count: number }} Saved */

const MOST = 100

/** The ones used last come first. @param {Pb} pb */
const saved = async (pb) =>
  (await pb.storage.list('s:', MOST * 2))
    .map(({ key, value }) => ({ id: key.slice(2), .../** @type {Saved} */ (value) }))
    .sort((a, b) => b.used - a.used || a.title.localeCompare(b.title))

/** One line of it, to tell it from the others. @param {string} text */
const glimpse = (text) => text.replace(/\s+/g, ' ').slice(0, 140)

/**
 * The first name of whoever gets it, when that's certain. A company or a
 * shared address isn't a first name.
 * @param {WritingDraft} draft
 */
export function firstName(draft) {
  const { parent } = draft
  if (!parent || parent.outgoing || (draft.to.length && !draft.to.includes(parent.from.address.toLowerCase()) && !draft.to.includes(parent.replyTo?.toLowerCase() ?? ''))) return ''
  const full = parent.from.name ?? ''
  const parts = full.trim().split(/\s+/)
  // “Lind, Hanna” and “Paper Kite GmbH” would go wrong.
  if (parts.length < 2 || parts.length > 4 || /[,@|()\d]|\b(gmbh|a\/s|aps|inc|ltd|llc|team|support|shop|store|service|billing)\b/i.test(full)) return ''
  return /^\p{Lu}[\p{L}'’-]+$/u.test(parts[0]) ? parts[0] : ''
}

/** @param {string} title @param {string} text @param {Pb} pb */
async function add(title, text, pb) {
  const all = await saved(pb)
  const same = all.find((s) => s.title.toLowerCase() === title.toLowerCase())
  if (!same && all.length >= MOST) return pb.card({ title: `You have ${MOST} saved replies`, body: 'Remove one first.', tone: 'warning' })
  await pb.storage.put('s:' + (same?.id ?? pb.now.toString(36) + crypto.randomUUID().slice(0, 8)), { title, text, used: pb.now, count: same?.count ?? 0 })
  return pb.card({ title: same ? `Changed “${title}”` : `Saved “${title}”`, tone: 'success' })
}

export default {
  manifest,

  /** @param {{ id: string, mail: MailEvent | null, args: Record<string, unknown>, draft?: WritingDraft | null }} command @param {Pb} pb */
  async onCommand({ id, mail, args, draft }, pb) {
    if (id === 'keep' && mail) {
      const text = mail.text.split(/\n\s*On .{5,160}wrote:|\n-- \n/)[0].trim().slice(0, 10_000)
      if (!text) return pb.card({ title: 'There’s no text to save', tone: 'warning' })
      const title = mail.subject.replace(/^((re|fwd?|aw|wg|sv|tr)\s*:\s*)+/i, '').trim().slice(0, 80) || 'Reply'
      return add(title, text, pb)
    }
    if (id === 'save') {
      const title = String(args.text ?? '').trim().slice(0, 80)
      if (!title || !draft?.written) return []
      return add(title, draft.written.slice(0, 10_000), pb)
    }
    const key = 's:' + args.id
    const item = /** @type {Saved | null} */ (await pb.storage.get(key))
    if (!item) return []
    if (id === 'remove') await pb.storage.delete(key)
    if (id !== 'insert' || !draft) return []
    await pb.storage.put(key, { ...item, used: pb.now, count: item.count + 1 })
    const name = firstName(draft)
    // “Hi,” reads fine when the name isn’t known; “Hi {name},” could be sent.
    return pb.write(name ? item.text.replace(/\{name\}/gi, name) : item.text.replace(/[ \t]*\{name\}/gi, ''))
  },

  /** @param {WritingDraft} draft @param {Pb} pb */
  async onCompose(draft, pb) {
    const all = await saved(pb)
    return pb.card({
      title: 'Saved replies',
      list: {
        items: all.map((s) => ({ title: s.title, detail: glimpse(s.text), actions: [{ label: 'Insert', command: 'insert', args: { id: s.id } }] })),
        empty: draft.written ? 'Nothing saved yet. Give this message a name to use it again.' : 'Nothing saved yet. Write a message, then save it here to use it again.',
      },
      ...(draft.written ? { ask: { label: 'Name for this message', command: 'save', button: 'Save', placeholder: 'Save this message as…' } } : {}),
    })
  },

  /** @param {Pb} pb */
  async onHome(pb) {
    const all = await saved(pb)
    return pb.card({
      title: 'Saved replies',
      list: {
        items: all.map((s) => ({
          title: s.title,
          detail: glimpse(s.text),
          tag: s.count ? { label: s.count === 1 ? 'Used once' : `Used ${s.count} times` } : undefined,
          actions: [{ label: 'Remove', command: 'remove', args: { id: s.id }, confirm: `Remove “${s.title}”? Messages you sent with it stay.`, tone: /** @type {const} */ ('danger') }],
        })),
        empty: 'Nothing saved yet. While you write a message, open Apps and save it, or choose “Save as a reply to use again” on one you sent.',
      },
    })
  },
}
