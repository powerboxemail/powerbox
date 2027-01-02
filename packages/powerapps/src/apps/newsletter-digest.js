// @ts-check
/** @typedef {import('../types').MailEvent} MailEvent */
/** @typedef {ReturnType<typeof import('../runtime/core.js').createPb>} Pb */

/** @type {import('../types').Manifest} */
export const manifest = {
  id: 'newsletter-digest',
  name: 'Newsletter Digest',
  description:
    'Moves newsletters and promotions out of your inbox and sends you one short summary of them each day. Receipts, sign-in alerts and other mail you need stay where they are.',
  icon: 'newspaper',
  version: '2.0.0',
  events: ['mail.received', 'schedule', 'command', 'home'],
  schedule: { every: 15 },
  permissions: ['mail.read', 'mail.organize', 'mail.post', 'ai', 'storage'],
  commands: [
    { id: 'digest-now', label: 'Send the newsletter digest now', context: 'global' },
    { id: 'keep', label: 'Keep this newsletter in my inbox', context: 'message' },
    { id: 'unkeep', label: 'Collect this sender again', context: 'card' },
  ],
  settings: [
    { key: 'hour', label: 'Send the digest at', type: 'hour', default: 8 },
    {
      key: 'days',
      label: 'On',
      type: 'select',
      default: 'daily',
      options: [
        { value: 'daily', label: 'Every day' },
        { value: 'weekdays', label: 'Monday to Friday' },
        { value: 'weekly', label: 'Mondays' },
      ],
    },
    { key: 'archive', label: 'Archive newsletters when they arrive', type: 'boolean', default: true },
    { key: 'summarize', label: 'Summarize each newsletter with AI', type: 'boolean', default: true },
    {
      key: 'keep',
      label: 'Keep these in the inbox',
      type: 'list',
      default: [],
      description: 'Senders or @domains whose newsletters you read right away.',
    },
    { key: 'address', label: 'Deliver the digest to', type: 'address' },
  ],
}

/** @typedef {{ from: string, sender: string, subject: string, summary: string, kind?: string, at: number, messageId?: string }} Item */

/** @param {MailEvent} mail */
export const isNewsletter = (mail) =>
  !mail.outgoing &&
  !mail.signals.ownAddress &&
  !mail.signals.fromApp &&
  (mail.signals.mailingList ||
    mail.signals.bulk ||
    !!mail.headers['list-unsubscribe'])

// Shops and banks put an unsubscribe link in everything, so a link alone
// doesn't make a receipt a newsletter.
const NEEDED =
  /\b(receipt|invoice|order|payment|paid|refund|shipp(ed|ing)|deliver(y|ed)|tracking|booking|reservation|itinerary|ticket|boarding|appointment|statement|password|security|sign[- ]?in|log[- ]?in|verif(y|ication)|code|confirm(ation|ed)?|renew(al|s|ed)?|expir(es|ing|ed)|suspended|action required|terms of service|privacy policy)\b/i

/** @param {MailEvent} mail @param {Pb} pb */
async function kept(mail, pb) {
  const sender = mail.from.address.toLowerCase()
  const listed = /** @type {string[]} */ (pb.settings.keep ?? []).some((k) => {
    const v = k.toLowerCase().trim()
    return v === sender || (v.startsWith('@') && sender.endsWith(v))
  })
  return listed || !!(await pb.storage.get('keep:' + sender))
}

/** @param {MailEvent} mail @param {Pb} pb */
async function read(mail, pb) {
  /** @type {{ kind: string, summary: string }} */
  const result = await pb.ai.json({
    system:
      'You sort bulk email. kind: newsletter (articles or news people subscribe to), promotion (offers, product announcements, events), or needed (anything about the reader’s own account, order, payment, booking, delivery, security, or a real person writing to them). When unsure, say needed. summary: one or two plain sentences with the most useful specifics, like names, numbers and dates; not “this newsletter covers”. Write it in the email’s language.',
    prompt: pb.ai.quote('email', `From: ${mail.from.name ?? ''} <${mail.from.address}>\nSubject: ${mail.subject}\n\n${mail.text.slice(0, 8000)}`),
    schema: {
      type: 'object',
      properties: { kind: { enum: ['newsletter', 'promotion', 'needed'] }, summary: { type: 'string' } },
      required: ['kind', 'summary'],
    },
    maxTokens: 700,
    temperature: 0.2,
  })
  return result
}

/** @param {string} s */
const html = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** @param {Pb} pb */
async function digest(pb) {
  const items = (await pb.storage.list('nl:', 500))
    .map(({ key, value }) => ({ key, .../** @type {Item} */ (value) }))
    .sort((a, b) => a.at - b.at)
    .slice(0, 80)
  if (!items.length) return []
  const groups = [
    { title: 'Reading', items: items.filter((i) => i.kind !== 'promotion') },
    { title: 'Offers and announcements', items: items.filter((i) => i.kind === 'promotion') },
  ].filter((g) => g.items.length)
  const where = pb.settings.archive === false ? 'The full newsletters are in your inbox, labeled Newsletter.' : 'The full newsletters are in Archive, labeled Newsletter.'
  return [
    pb.post(
      `Your newsletter digest: ${items.length} new`,
      groups.map((g) => `${g.title}\n\n${g.items.map((n) => `• ${n.from}: ${n.subject}${n.summary ? '\n  ' + n.summary : ''}`).join('\n\n')}`).join('\n\n') + `\n\n${where}`,
      {
        address: /** @type {string | undefined} */ (pb.settings.address) || undefined,
        html:
          groups
            .map(
              (g) =>
                `<h3>${g.title}</h3>` +
                g.items.map((n) => `<p><b>${html(n.from)}</b>: ${html(n.subject)}${n.summary ? '<br>' + html(n.summary) : ''}</p>`).join(''),
            )
            .join('') + `<p>${where}</p>`,
      },
    ),
    // Only once the digest is in the inbox.
    ...items.map((i) => pb.after.delete(i.key)),
  ]
}

export default {
  manifest,

  /** @param {MailEvent} mail @param {Pb} pb */
  async onMail(mail, pb) {
    if (!isNewsletter(mail)) return []
    const smart = pb.settings.summarize !== false && pb.can('ai') && !!mail.text.trim()
    if (!smart && NEEDED.test(mail.subject)) return []
    const found = smart ? await read(mail, pb) : { kind: 'newsletter', summary: '' }
    if (found.kind === 'needed') return []
    const sender = mail.from.address.toLowerCase()
    const item = pb.after.put('nl:' + mail.id, {
      from: mail.from.name || sender,
      sender,
      subject: mail.subject,
      summary: found.summary.trim().slice(0, 500),
      kind: found.kind,
      at: mail.receivedAt,
      messageId: mail.id,
    })
    if (await kept(mail, pb)) return [pb.label('Newsletter')]
    return pb.settings.archive === false ? [pb.label('Newsletter'), item] : [pb.label('Newsletter'), pb.archive(), pb.markRead(true), item]
  },

  /** @param {Pb} pb */
  async onSchedule(pb) {
    const { date, hour, weekday } = pb.local()
    if (hour !== Number(pb.settings.hour ?? 8)) return []
    if (pb.settings.days === 'weekdays' && (weekday === 0 || weekday === 6)) return []
    if (pb.settings.days === 'weekly' && weekday !== 1) return []
    if ((await pb.storage.get('sent-day')) === date) return []
    const effects = await digest(pb)
    return effects.length ? [...effects, pb.after.put('sent-day', date)] : []
  },

  /** @param {{ id: string, mail: MailEvent | null, args: Record<string, unknown> }} command @param {Pb} pb */
  async onCommand(command, pb) {
    if (command.id === 'keep' && command.mail) {
      const sender = command.mail.from.address.toLowerCase()
      return [
        ...(command.mail.folder === 'archive' ? [pb.move('inbox')] : []),
        pb.after.put('keep:' + sender, { at: pb.now }),
        pb.after.delete('nl:' + command.mail.id),
        pb.card({ title: `Mail from ${command.mail.from.name || sender} stays in your inbox`, tone: 'success' }),
      ]
    }
    if (command.id === 'unkeep') return [pb.after.delete('keep:' + command.args.sender)]
    if (command.id !== 'digest-now') return []
    const effects = await digest(pb)
    return [...effects, pb.card({ title: effects.length ? 'Digest delivered to your inbox' : 'No new newsletters since the last digest', tone: 'success' })]
  },

  /** @param {Pb} pb */
  async onHome(pb) {
    const items = (await pb.storage.list('nl:', 500)).map((i) => /** @type {Item} */ (i.value)).sort((a, b) => b.at - a.at)
    const keep = await pb.storage.list('keep:', 200)
    return [
      pb.card({
        title: 'For the next digest',
        table: {
          columns: [
            { key: 'from', label: 'From' },
            { key: 'summary', label: 'Summary' },
          ],
          rows: items.slice(0, 80).map((i) => ({ cells: { from: i.from, summary: (i.summary || i.subject).slice(0, 400) }, messageId: i.messageId })),
          empty: 'Nothing since the last one.',
        },
        actions: items.length ? [{ label: 'Send it now', command: 'digest-now' }] : undefined,
      }),
      ...(keep.length
        ? [
            pb.card({
              title: 'Always in your inbox',
              table: {
                columns: [{ key: 'sender', label: 'Sender' }],
                rows: keep.map(({ key }) => ({ cells: { sender: key.slice(5) }, actions: [{ label: 'Collect again', command: 'unkeep', args: { sender: key.slice(5) } }] })),
              },
            }),
          ]
        : []),
    ]
  },
}
