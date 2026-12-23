// @ts-check
/** @typedef {import('../types').MailEvent} MailEvent */
/** @typedef {ReturnType<typeof import('../runtime/core.js').createPb>} Pb */

/** @type {import('../types').Manifest} */
export const manifest = {
  id: 'follow-up',
  name: 'Follow-up Reminders',
  description:
    'Watches the mail you send and reminds you when nobody has replied after a few days. Track every sent message, or only the ones you pick.',
  icon: 'clock',
  version: '1.0.0',
  events: ['mail.sent', 'mail.received', 'schedule', 'command', 'panel'],
  schedule: { every: 60 },
  permissions: ['mail.read', 'mail.organize', 'mail.annotate', 'storage', 'notify'],
  commands: [
    { id: 'track', label: 'Remind me if nobody replies', context: 'message' },
    { id: 'untrack', label: 'Stop the follow-up reminder', context: 'message' },
    { id: 'list', label: 'Show waiting follow-ups', context: 'global' },
  ],
  settings: [
    { key: 'days', label: 'Remind me after (days)', type: 'number', default: 3 },
    {
      key: 'trackAll',
      label: 'Track every message I send',
      type: 'boolean',
      default: false,
      description: 'Otherwise only conversations you pick with “Remind me if nobody replies”.',
    },
    {
      key: 'ignore',
      label: 'Never track mail to',
      type: 'list',
      default: [],
      description: 'Addresses or @domains, like your own team.',
    },
  ],
}

const DAY = 86_400_000

/** @param {Pb} pb */
const delay = (pb) => Math.max(1, Math.min(60, Number(pb.settings.days) || 3)) * DAY

/** @param {MailEvent} mail @param {Pb} pb */
function ignored(mail, pb) {
  const list = /** @type {string[]} */ (pb.settings.ignore ?? []).map((v) => v.toLowerCase())
  return mail.to.some((to) => {
    const address = to.toLowerCase()
    return list.some((v) => v === address || (v.startsWith('@') && address.endsWith(v)))
  })
}

/** @param {MailEvent} mail @param {Pb} pb */
async function track(mail, pb) {
  await pb.storage.put('wait:' + mail.threadId, {
    messageId: mail.id,
    subject: mail.subject,
    to: mail.to.join(', ') || mail.from.address,
    due: pb.now + delay(pb),
  })
}

export default {
  manifest,

  /** @param {MailEvent} mail @param {Pb} pb */
  async onSent(mail, pb) {
    if (pb.settings.trackAll && !ignored(mail, pb)) await track(mail, pb)
    return []
  },

  /** @param {MailEvent} mail @param {Pb} pb */
  async onMail(mail, pb) {
    const waiting = /** @type {{ due: number, reminded?: boolean } | null} */ (
      await pb.storage.get('wait:' + mail.threadId)
    )
    if (!waiting || mail.outgoing) return []
    await pb.storage.delete('wait:' + mail.threadId)
    return waiting.reminded ? [pb.unlabel('Follow up', /** @type {any} */ (waiting).messageId)] : []
  },

  /** @param {Pb} pb */
  async onSchedule(pb) {
    const effects = []
    for (const { key, value } of await pb.storage.list('wait:', 200)) {
      const item = /** @type {{ messageId: string, subject: string, to: string, due: number, reminded?: boolean }} */ (value)
      if (item.reminded || item.due > pb.now) continue
      const days = Math.round((pb.now - item.due + delay(pb)) / DAY)
      effects.push(
        pb.label('Follow up', item.messageId),
        pb.star(true, item.messageId),
        pb.annotate('warning', `No reply in ${days} days`, `You wrote to ${item.to}. Consider following up.`, item.messageId),
        pb.notify('Time to follow up', `${item.subject} — no reply from ${item.to} in ${days} days.`, item.messageId),
      )
      await pb.storage.put(key, { ...item, reminded: true })
    }
    return effects
  },

  /** @param {{ id: string, mail: MailEvent | null }} command @param {Pb} pb */
  async onCommand(command, pb) {
    if (command.id === 'list') {
      const items = await pb.storage.list('wait:', 200)
      return pb.card({
        title: items.length ? `${items.length} conversation${items.length > 1 ? 's' : ''} waiting` : 'Nothing is waiting for a reply',
        fields: items.map(({ value }) => {
          const item = /** @type {{ subject: string, to: string, due: number, reminded?: boolean }} */ (value)
          return {
            label: item.subject || '(No subject)',
            value: (item.reminded ? 'Overdue · ' : 'Due ' + new Date(item.due).toISOString().slice(0, 10) + ' · ') + item.to,
          }
        }),
      })
    }
    const mail = command.mail
    if (!mail) return []
    if (command.id === 'untrack') {
      await pb.storage.delete('wait:' + mail.threadId)
      return [pb.unlabel('Follow up'), pb.card({ title: 'Reminder removed', tone: 'success' })]
    }
    const thread = await pb.mail.thread(mail.threadId)
    const last = thread.find((m) => m.outgoing) ?? mail
    await track(last, pb)
    return pb.card({
      title: 'Reminder set',
      body: `If nobody replies by ${new Date(pb.now + delay(pb)).toDateString()}, you’ll get a reminder.`,
      tone: 'success',
    })
  },

  /** @param {MailEvent} mail @param {Pb} pb */
  async onPanel(mail, pb) {
    const item = /** @type {{ due: number, reminded?: boolean } | null} */ (await pb.storage.get('wait:' + mail.threadId))
    if (!item) return []
    return pb.card({
      title: item.reminded ? 'Waiting for a reply — overdue' : 'Waiting for a reply',
      tone: item.reminded ? 'warning' : 'info',
      body: 'Reminder ' + (item.reminded ? 'sent' : 'due ' + new Date(item.due).toDateString()) + '.',
    })
  },
}
