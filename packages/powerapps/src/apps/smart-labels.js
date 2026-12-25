// @ts-check
/** @typedef {import('../types').MailEvent} MailEvent */
/** @typedef {ReturnType<typeof import('../runtime/core.js').createPb>} Pb */

/** @type {import('../types').Manifest} */
export const manifest = {
  id: 'smart-labels',
  name: 'Smart Labels',
  description:
    'Sorts mail by labels you describe in your own words, like “Customer: questions or problems from people who bought from us”. It reads what a message is about, not just who sent it, and learns when you correct it.',
  icon: 'tag',
  version: '1.0.1',
  events: ['mail.received', 'command', 'home'],
  past: true,
  permissions: ['mail.read', 'mail.search', 'mail.organize', 'ai', 'notify'],
  commands: [{ id: 'wrong', label: 'These labels are wrong', context: 'message' }],
  settings: [
    {
      key: 'labels',
      label: 'Your labels',
      type: 'textarea',
      required: true,
      default: [
        'Needs reply: a person asks me something or is waiting for my answer',
        'Customer: questions, orders or problems from people who buy from us',
        'Money: bills, payments, contracts and anything with a due date',
        'Hiring: applications, interviews and recruiters',
      ].join('\n'),
      description: 'One on each line: the label, a colon, and when to use it.',
    },
    { key: 'archive', label: 'Archive mail with these labels', type: 'list', default: [], description: 'For labels you read later. The name must match.' },
    { key: 'alert', label: 'Alert me about these labels', type: 'list', default: [] },
    { key: 'bulk', label: 'Also label newsletters and automatic mail', type: 'boolean', default: false },
  ],
}

/** @param {unknown} text */
export function readLabels(text) {
  /** @type {{ name: string, when: string }[]} */
  const labels = []
  for (const line of String(text ?? '').split('\n')) {
    const at = line.indexOf(':')
    const name = (at < 0 ? line : line.slice(0, at)).replace(/^[\s\-•*]+/, '').trim().slice(0, 40)
    if (name && !labels.some((l) => l.name.toLowerCase() === name.toLowerCase()))
      labels.push({ name, when: at < 0 ? '' : line.slice(at + 1).trim().slice(0, 400) })
  }
  return labels.slice(0, 20)
}

/** @param {string[]} list @param {string} name */
const includes = (list, name) => list.some((l) => l.toLowerCase().trim() === name.toLowerCase())

export default {
  manifest,

  /** @param {MailEvent} mail @param {Pb} pb */
  async onMail(mail, pb) {
    const s = mail.signals
    if (mail.outgoing || s.ownAddress || s.fromApp) return []
    if (!pb.settings.bulk && (s.bulk || s.mailingList || s.autoSubmitted)) return []
    const labels = readLabels(pb.settings.labels)
    if (!labels.length) return []
    const lessons = await pb.memory.list()
    const { matches } = await pb.ai.json({
      system: [
        'You label email for its owner. For each label that clearly fits, add a match with how sure you are, from 0 to 1. Most messages fit one label, some none, few more than two. Judge by what the message is about and what it wants, not by single words, and mind who is who: a shop, supplier or service the reader buys from is not the reader’s customer.',
        'Labels:\n' + labels.map((l) => `- ${l.name}${l.when ? ': ' + l.when : ''}`).join('\n'),
        lessons.length ? 'Corrections from the owner. Follow them:\n' + lessons.map((l) => '- ' + l.fact).join('\n') : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
      prompt: pb.ai.quote(
        'email',
        `From: ${mail.from.name ?? ''} <${mail.from.address}>\nTo: ${mail.address}\nSubject: ${mail.subject}\nAttachments: ${mail.attachments.map((a) => a.name).join(', ') || 'none'}\n\n${mail.text.slice(0, 6000)}`,
      ),
      schema: {
        type: 'object',
        properties: {
          matches: {
            type: 'array',
            items: {
              type: 'object',
              properties: { label: { enum: labels.map((l) => l.name) }, confidence: { type: 'number', minimum: 0, maximum: 1 } },
              required: ['label', 'confidence'],
            },
          },
        },
        required: ['matches'],
      },
      maxTokens: 700,
      temperature: 0,
    })
    const names = [...new Set(matches.filter((/** @type {{ confidence: number }} */ m) => m.confidence >= 0.6).map((/** @type {{ label: string }} */ m) => m.label))].slice(0, 4)
    if (!names.length) return []
    const alert = names.find((n) => includes(/** @type {string[]} */ (pb.settings.alert ?? []), n))
    // A message that also fits a label you don't archive stays put.
    const archive = names.every((n) => includes(/** @type {string[]} */ (pb.settings.archive ?? []), n))
    return [
      ...names.map((n) => pb.label(n)),
      ...(alert ? [pb.notify(`${alert}: ${mail.from.name || mail.from.address}`, mail.subject)] : []),
      ...(archive ? [pb.archive()] : []),
    ]
  },

  /** @param {{ id: string, mail: MailEvent | null }} command @param {Pb} pb */
  async onCommand(command, pb) {
    const mail = command.mail
    if (command.id !== 'wrong' || !mail) return []
    const mine = readLabels(pb.settings.labels).filter((l) => mail.labels.some((m) => m.toLowerCase() === l.name.toLowerCase()))
    if (!mine.length) return pb.card({ title: 'It hasn’t labeled this message', tone: 'info' })
    const names = mine.map((l) => l.name).join(' or ')
    await pb.memory.add(`Mail like “${mail.subject.slice(0, 120)}” from ${mail.from.address} is not ${names}.`)
    return [
      ...mine.map((l) => pb.unlabel(l.name)),
      pb.card({ title: `Removed ${names}`, body: 'It learned from this. You can see and edit what it learned under Memory.', tone: 'success' }),
    ]
  },

  /** @param {Pb} pb */
  async onHome(pb) {
    const labels = readLabels(pb.settings.labels)
    const rows = await Promise.all(
      labels.map(async (l) => {
        const found = await pb.mail.search(`label:"${l.name.replace(/"/g, '')}" newer_than:7d`, 50)
        return { name: l.name, when: l.when, count: found.length, latest: found[0] }
      }),
    )
    return pb.card({
      title: 'The past 7 days',
      table: {
        columns: [
          { key: 'label', label: 'Label' },
          { key: 'when', label: 'Used for' },
          { key: 'latest', label: 'Latest' },
          { key: 'count', label: 'Messages', align: 'end' },
        ],
        rows: rows.map((r) => ({
          cells: { label: r.name, when: r.when, latest: r.latest?.subject.slice(0, 120) ?? '—', count: r.count >= 50 ? '50+' : String(r.count) },
          messageId: r.latest?.id,
        })),
        empty: 'Add your labels under Settings.',
      },
    })
  },
}
