// @ts-check
/** @typedef {import('../types').MailEvent} MailEvent */
/** @typedef {ReturnType<typeof import('../runtime/core.js').createPb>} Pb */

/** @type {import('../types').Manifest} */
export const manifest = {
  id: 'daily-brief',
  name: 'Daily Brief',
  description:
    'Starts your day with one short message: who’s waiting for you and why, what has a deadline, and what’s just good to know. It leaves out newsletters and everything you’ve already answered.',
  icon: 'calendar',
  version: '1.1.0',
  events: ['schedule', 'command', 'home', 'widget'],
  schedule: { every: 15 },
  permissions: ['mail.read', 'mail.search', 'mail.post', 'ai', 'storage'],
  commands: [{ id: 'now', label: 'Write today’s brief now', context: 'global' }],
  widgets: [{ id: 'today', title: 'Needs you today', size: 'wide' }],
  settings: [
    { key: 'hour', label: 'Send it at', type: 'hour', default: 7 },
    { key: 'weekends', label: 'Also on weekends', type: 'boolean', default: false },
    { key: 'about', label: 'What matters to you', type: 'textarea', description: 'For example “I run a print studio. Client deadlines and supplier problems come first.”' },
    { key: 'address', label: 'Deliver it to', type: 'address' },
  ],
}

const DAY = 86_400_000
/** @typedef {{ from: string, subject: string, why: string, messageId: string, due?: string | null }} Line */
/** @typedef {{ date: string, headline: string, needsYou: Line[], toKnow: Line[] }} Brief */

/** Mail still open: the last word in the conversation isn't yours. @param {Pb} pb */
async function open(pb) {
  const [inbox, sent] = await Promise.all([pb.mail.search('in:inbox newer_than:5d', 50), pb.mail.search('in:sent newer_than:5d', 50)])
  /** @type {Map<string, number>} */
  const answered = new Map()
  for (const m of sent) answered.set(m.threadId, Math.max(answered.get(m.threadId) ?? 0, m.receivedAt))
  /** @type {Map<string, MailEvent>} */
  const latest = new Map()
  for (const m of inbox) {
    const s = m.signals
    if (m.outgoing || s.bulk || s.mailingList || s.fromApp || s.ownAddress) continue
    if ((answered.get(m.threadId) ?? 0) > m.receivedAt) continue
    if ((latest.get(m.threadId)?.receivedAt ?? 0) < m.receivedAt) latest.set(m.threadId, m)
  }
  return [...latest.values()].sort((a, b) => b.receivedAt - a.receivedAt).slice(0, 30)
}

const LINE = {
  type: 'array',
  items: {
    type: 'object',
    properties: { n: { type: 'integer' }, why: { type: 'string' }, due: { type: ['string', 'null'] } },
    required: ['n', 'why'],
  },
}

/** @param {Pb} pb @returns {Promise<Brief | null>} */
async function write(pb) {
  const mails = await open(pb)
  const { date } = pb.local()
  if (!mails.length) return null
  const lessons = await pb.memory.list()
  const result = await pb.ai.json({
    system: [
      'You write a morning brief of someone’s unanswered email.',
      pb.settings.about ? 'About them: ' + pb.settings.about : '',
      '- needsYou: messages where a person waits for them, or something breaks or is lost if they don’t act. Most urgent first, at most 8.',
      '- toKnow: other messages worth a glance, at most 6. Leave out anything routine: receipts, sign-in codes, automatic notices without a problem.',
      '- why: one plain sentence on what the person wants or what happened, with the specifics that matter. For needsYou, say what to do. Don’t repeat the subject or start with the sender’s name.',
      '- due: the date it’s needed by as YYYY-MM-DD, only when the message says so. Otherwise null.',
      '- headline: one sentence that sums up the day.',
      '- Refer to a message by its number, n. Use each message at most once. Never invent details.',
      lessons.length ? 'Follow these lessons:\n' + lessons.map((l) => '- ' + l.fact).join('\n') : '',
    ]
      .filter(Boolean)
      .join('\n'),
    prompt:
      `Today is ${date}.\n\n` +
      mails
        .map((m, i) => `Message ${i + 1}, ${pb.local(m.receivedAt).date}:\n${pb.ai.quote('email', `From: ${m.from.name ?? ''} <${m.from.address}>\nSubject: ${m.subject}\n${m.text.split(/\n\s*On .{5,160}wrote:/)[0].slice(0, 1200)}`)}`)
        .join('\n\n'),
    schema: {
      type: 'object',
      properties: { headline: { type: 'string' }, needsYou: LINE, toKnow: LINE },
      required: ['headline', 'needsYou', 'toKnow'],
    },
    maxTokens: 3000,
    temperature: 0.2,
    timeoutMs: 60_000,
  })
  /** @type {Set<number>} */
  const used = new Set()
  /** @param {{ n: number, why: string, due?: string | null }[]} list @param {number} max @returns {Line[]} */
  const lines = (list, max) =>
    list
      .filter((l) => {
        // Only messages it was given, each once.
        if (!mails[l.n - 1] || used.has(l.n)) return false
        used.add(l.n)
        return true
      })
      .slice(0, max)
      .map((l) => {
        const m = mails[l.n - 1]
        return {
          from: m.from.name || m.from.address,
          subject: m.subject.slice(0, 200),
          why: l.why.slice(0, 400),
          due: /^\d{4}-\d{2}-\d{2}$/.test(l.due ?? '') ? l.due : null,
          messageId: m.id,
        }
      })
  const needsYou = lines(result.needsYou, 8)
  return { date, headline: result.headline.slice(0, 300), needsYou, toKnow: lines(result.toKnow, 6) }
}

/**
 * “today”, “tomorrow”, “Friday” or “January 19”.
 * @param {string} due @param {string} today
 */
export function by(due, today) {
  const days = Math.round((Date.parse(due) - Date.parse(today)) / 86_400_000)
  if (days < 0) return 'overdue'
  if (days < 2) return days ? 'by tomorrow' : 'by today'
  return 'by ' + new Date(due + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', ...(days < 7 ? { weekday: 'long' } : { month: 'long', day: 'numeric' }) })
}

/** @param {string} s */
const html = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** @param {Brief} b @param {Pb} pb */
function deliver(b, pb) {
  const groups = [
    { title: 'Needs you', items: b.needsYou },
    { title: 'Good to know', items: b.toKnow },
  ].filter((g) => g.items.length)
  if (!groups.length) return []
  const day = new Date(b.date + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' })
  const count = b.needsYou.length
  return [
    pb.post(
      `${day}: ${count ? `${count} ${count === 1 ? 'message needs' : 'messages need'} you` : 'nothing needs you'}`,
      `${b.headline}\n\n` + groups.map((g) => `${g.title}\n${g.items.map((l) => `• ${l.from}: ${l.subject}\n  ${l.why}${l.due ? ` (${by(l.due, b.date)})` : ''}`).join('\n')}`).join('\n\n'),
      {
        address: /** @type {string | undefined} */ (pb.settings.address) || undefined,
        html:
          `<p>${html(b.headline)}</p>` +
          groups
            .map(
              (g) =>
                `<h3>${g.title}</h3><ul>` +
                g.items.map((l) => `<li><b>${html(l.from)}</b>: ${html(l.subject)}<br>${html(l.why)}${l.due ? ` <b>(${by(l.due, b.date)})</b>` : ''}</li>`).join('') +
                '</ul>',
            )
            .join(''),
      },
    ),
    pb.after.put('brief', b),
    pb.badge(count),
    pb.after.put('sent-day', b.date),
  ]
}

export default {
  manifest,

  /** @param {Pb} pb */
  async onSchedule(pb) {
    const { date, hour, weekday } = pb.local()
    if (hour !== Number(pb.settings.hour ?? 7)) return []
    if (!pb.settings.weekends && (weekday === 0 || weekday === 6)) return []
    if ((await pb.storage.get('sent-day')) === date) return []
    const brief = await write(pb)
    // Nothing waiting: no message to say so.
    const effects = brief ? deliver(brief, pb) : []
    return effects.length ? effects : [pb.after.put('sent-day', date)]
  },

  /** @param {{ id: string }} command @param {Pb} pb */
  async onCommand(command, pb) {
    if (command.id !== 'now') return []
    const brief = await write(pb)
    const effects = brief ? deliver(brief, pb) : []
    return [...effects, pb.card({ title: effects.length ? 'Today’s brief is in your inbox' : 'Nothing is waiting for you', body: brief?.headline, tone: 'success' })]
  },

  /** @param {{ id: string }} _widget @param {Pb} pb */
  async onWidget(_widget, pb) {
    const brief = /** @type {Brief | null} */ (await pb.storage.get('brief'))
    const actions = [{ label: brief ? 'Write a new one' : 'Write it now', command: 'now' }]
    if (!brief) return pb.card({ title: 'Needs you today', body: 'Your first brief comes in the morning.', actions })
    const { date } = pb.local()
    return pb.card({
      title: 'Needs you today',
      body: brief.date === date ? undefined : `From ${brief.date}.`,
      list: {
        items: brief.needsYou.map((l) => {
          const when = l.due ? by(l.due, date) : ''
          return {
            title: l.from,
            detail: l.why,
            tag: l.due ? { label: when[0].toUpperCase() + when.slice(1), tone: when === 'overdue' ? /** @type {const} */ ('danger') : when === 'by today' || when === 'by tomorrow' ? /** @type {const} */ ('warning') : undefined } : undefined,
            messageId: l.messageId,
          }
        }),
        empty: 'Nothing needs you.',
      },
      actions,
    })
  },

  /** @param {Pb} pb */
  async onHome(pb) {
    const brief = /** @type {Brief | null} */ (await pb.storage.get('brief'))
    const actions = [{ label: brief ? 'Write a new one' : 'Write it now', command: 'now' }]
    if (!brief) return pb.card({ title: 'No brief yet', body: 'The first one comes at the time you choose under Settings.', actions })
    const columns = [
      { key: 'from', label: 'From' },
      { key: 'why', label: 'What it’s about' },
      { key: 'due', label: 'By', align: /** @type {const} */ ('end') },
    ]
    const rows = (/** @type {Line[]} */ list) => list.map((l) => ({ cells: { from: l.from, why: l.why, due: l.due ?? '' }, messageId: l.messageId }))
    return [
      // You’re reading it now.
      pb.badge(0),
      pb.card({ title: `Needs you, ${brief.date}`, body: brief.headline, tone: brief.needsYou.length ? 'warning' : 'success', table: { columns, rows: rows(brief.needsYou), empty: 'Nothing.' }, actions }),
      ...(brief.toKnow.length ? [pb.card({ title: 'Good to know', table: { columns, rows: rows(brief.toKnow) } })] : []),
    ]
  },
}
