// @ts-check
/** @typedef {import('../types').MailEvent} MailEvent */
/** @typedef {import('../types').Card} Card */
/** @typedef {ReturnType<typeof import('../runtime/core.js').createPb>} Pb */

/** @type {import('../types').Manifest} */
export const manifest = {
  id: 'to-do',
  name: 'To-do',
  description:
    'A short list of what you have to do. Type something in, or add a message you need to come back to. Keep it on your Home, or floating while you read.',
  icon: 'check',
  version: '1.1.0',
  events: ['command', 'panel', 'home', 'widget'],
  permissions: ['storage'],
  commands: [
    { id: 'add-message', label: 'Add to my to-do list', context: 'message' },
    { id: 'add', label: 'Add', context: 'card' },
    { id: 'check', label: 'Tick or untick', context: 'card' },
    { id: 'remove', label: 'Remove', context: 'card' },
    { id: 'clear', label: 'Clear what’s done', context: 'card' },
  ],
  chips: true,
  widgets: [{ id: 'list', title: 'To-do' }],
}

/** @typedef {{ text: string, at: number, done?: number | null, messageId?: string, from?: string }} Task */
/** @typedef {Task & { id: string }} Listed */

/** What a message says in the list while it's here. */
const CHIP = 'To do'

/** What's done stays in sight this long, in case it was ticked by mistake. */
const DONE_FOR = 14 * 86_400_000
const MOST = 200

/** What's open, oldest first, then what's done, newest first. @param {Pb} pb @returns {Promise<Listed[]>} */
async function tasks(pb) {
  const all = (await pb.storage.list('t:', 1000)).map(({ key, value }) => ({ id: key.slice(2), .../** @type {Task} */ (value) }))
  return [...all.filter((t) => !t.done).sort((a, b) => a.at - b.at), ...all.filter((t) => t.done).sort((a, b) => Number(b.done) - Number(a.done))]
}

/** @param {Listed[]} all */
const open = (all) => all.filter((t) => !t.done).length

/** @param {string} subject */
const topic = (subject) => subject.replace(/^((re|fwd?|aw|wg|sv|tr)\s*:\s*)+/i, '').trim() || '(No subject)'

/** @param {Listed} t @param {boolean=} full */
const line = (t, full) => ({
  title: t.text,
  detail: t.from,
  messageId: t.messageId,
  check: { done: !!t.done, command: 'check', args: { id: t.id, done: !t.done } },
  ...(full ? { actions: [{ label: 'Remove', command: 'remove', args: { id: t.id } }] } : {}),
})

const ask = { label: 'Add something to do', command: 'add', button: 'Add', placeholder: 'Add something…' }

/** @param {Task} task @param {Pb} pb */
const put = async (task, pb) => {
  // Two added in the same moment mustn't share a key.
  await pb.storage.put('t:' + pb.now.toString(36) + crypto.randomUUID().slice(0, 8), task)
}

export default {
  manifest,

  /** @param {{ id: string, mail: MailEvent | null, args: Record<string, unknown> }} command @param {Pb} pb */
  async onCommand({ id, mail, args }, pb) {
    const before = await tasks(pb)
    if (id === 'add') {
      const text = String(args.text ?? '').trim().slice(0, 300)
      if (!text) return []
      if (open(before) >= MOST) return pb.card({ title: `The list is full at ${MOST}`, body: 'Finish something first.', tone: 'warning' })
      await put({ text, at: pb.now }, pb)
    } else if (id === 'add-message' && mail) {
      if (before.some((t) => t.messageId === mail.id && !t.done)) return pb.card({ title: 'It’s already on your list' })
      if (open(before) >= MOST) return pb.card({ title: `The list is full at ${MOST}`, body: 'Finish something first.', tone: 'warning' })
      await put({ text: topic(mail.subject).slice(0, 300), at: pb.now, messageId: mail.id, from: (mail.outgoing ? mail.to[0] : mail.from.name || mail.from.address)?.slice(0, 120) }, pb)
      return [pb.badge(open(before) + 1), pb.chip(CHIP), pb.card({ title: 'Added to your to-do list', tone: 'success' })]
    } else if (id === 'clear') {
      for (const t of before) if (t.done) await pb.storage.delete('t:' + t.id)
    } else {
      const task = before.find((t) => t.id === args.id)
      if (!task) return []
      const { id: key, ...rest } = task
      if (id !== 'remove' && id !== 'check') return []
      if (id === 'remove') await pb.storage.delete('t:' + key)
      if (id === 'check')
        await pb.storage.put('t:' + key, { ...rest, done: args.done ? pb.now : null }, args.done ? { ttl: DONE_FOR / 1000 } : undefined)
      const after = await tasks(pb)
      const left = after.some((t) => t.messageId === task.messageId && !t.done)
      return [pb.badge(open(after)), ...(task.messageId ? [pb.chip(left ? CHIP : '', { messageId: task.messageId })] : [])]
    }
    return pb.badge(open(await tasks(pb)))
  },

  /** @param {MailEvent} mail @param {Pb} pb */
  async onPanel(mail, pb) {
    const mine = (await tasks(pb)).filter((t) => t.messageId === mail.id)
    // Adding it is in the message's apps menu; no need to say it's not there.
    if (!mine.length) return []
    const left = mine.some((t) => !t.done)
    return pb.card({ title: left ? 'On your to-do list' : 'Done', quiet: !left, list: { items: mine.slice(0, 5).map((t) => ({ ...line(t), detail: undefined, messageId: undefined })) } })
  },

  /** @param {Pb} pb */
  async onHome(pb) {
    const all = await tasks(pb)
    const done = all.filter((t) => t.done)
    return [
      pb.badge(open(all)),
      pb.card({ title: 'To do', ask, list: { items: all.filter((t) => !t.done).map((t) => line(t, true)), empty: 'Nothing to do.' } }),
      ...(done.length
        ? [
            pb.card({
              title: 'Done',
              list: { items: done.slice(0, 100).map((t) => line(t, true)) },
              actions: [{ label: 'Clear what’s done', command: 'clear' }],
            }),
          ]
        : []),
    ]
  },

  /** @param {{ id: string }} _widget @param {Pb} pb */
  async onWidget(_widget, pb) {
    const all = await tasks(pb)
    return pb.card({ title: 'To-do', ask, list: { items: [...all.filter((t) => !t.done), ...all.filter((t) => t.done).slice(0, 2)].slice(0, 30).map((t) => line(t)), empty: 'Nothing to do.' } })
  },
}
