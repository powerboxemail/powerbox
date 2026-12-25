// @ts-check
/** @typedef {import('../types').MailEvent} MailEvent */
/** @typedef {ReturnType<typeof import('../runtime/core.js').createPb>} Pb */

/** @type {import('../types').Manifest} */
export const manifest = {
  id: 'receipts',
  name: 'Receipts & Invoices',
  description:
    'Spots receipts and invoices, reads the vendor, amount and dates from the message or its PDF, and keeps a ledger you can export as CSV. Reminds you before an invoice is due and sends a monthly summary.',
  icon: 'receipt',
  version: '2.4.0',
  events: ['mail.received', 'schedule', 'command', 'panel', 'home', 'widget'],
  schedule: { every: 60 },
  past: true,
  permissions: ['mail.read', 'mail.organize', 'mail.post', 'ai', 'storage', 'notify'],
  commands: [
    { id: 'export', label: 'Export receipts as CSV', context: 'global' },
    { id: 'add', label: 'Add this message to the receipts ledger', context: 'message' },
    { id: 'paid', label: 'Mark as paid', context: 'card' },
    { id: 'remove', label: 'Remove from the ledger', context: 'card' },
  ],
  chips: true,
  widgets: [
    { id: 'due', title: 'Money due' },
    { id: 'spent', title: 'Spent per month' },
  ],
  settings: [
    {
      key: 'remind',
      label: 'Remind me before an invoice is due',
      type: 'select',
      default: '3',
      options: [
        { value: '0', label: 'Don’t remind me' },
        { value: '1', label: '1 day before' },
        { value: '3', label: '3 days before' },
        { value: '7', label: 'A week before' },
      ],
    },
    { key: 'monthly', label: 'Send a summary on the 1st of each month', type: 'boolean', default: true },
    { key: 'address', label: 'Deliver summaries to', type: 'address' },
  ],
}

/**
 * @typedef {{
 *   vendor: string, amount: number, currency: string, date: string, description: string,
 *   kind?: 'receipt' | 'invoice' | 'refund', number?: string | null, due?: string | null, paid?: boolean,
 *   check?: string | null, reminded?: boolean, messageId: string,
 * }} Item
 */

const HINT = /\b(receipt|invoice|order (confirmation|#|number)|payment (received|confirmation|due|reminder)|your (order|purchase|bill)|billing statement|amount (due|paid)|refund(ed)?|subscription (renewed|renewal)|facture|re[cç]u de paiement|rechnung|quittung|factura|fatura|recibo|fattura|ricevuta|factuur|faktura|fakturan|kvittering|kvitto|lasku|kuitti|faktúra|paragon|rachunek|total)\b/i
const MONEY = /[$€£¥₹৳]\s?\d|\d(?:[.,\s]\d{3})*[.,]\d{2}\s?(usd|eur|gbp|bdt|inr|cad|aud|chf|sek|nok|dkk|jpy|kr|€|£)(?![a-z])|\b(usd|eur|gbp|bdt|inr|cad|aud|chf|sek|nok|dkk|jpy)\s?\d/i
const DOCUMENT = /\.(pdf|docx?|xlsx?|html?)$/i

/** @param {MailEvent} mail */
export const looksLikeReceipt = (mail) =>
  !mail.outgoing &&
  (HINT.test(mail.subject) ||
    (HINT.test(mail.text.slice(0, 5000)) && MONEY.test(mail.text)) ||
    mail.attachments.some((a) => DOCUMENT.test(a.name) && /inv|receipt|rechnung|quittung|fa[ck]tur|fatura|fattur|recibo|ricevut|kvitt|bill|order|statement/i.test(a.name)))

const FOUND = {
  type: 'object',
  properties: {
    buyer: { enum: ['reader', 'someone else', 'nobody'] },
    kind: { enum: ['receipt', 'invoice', 'refund', 'other'] },
    vendor: { type: 'string' },
    amount: { type: ['number', 'null'] },
    currency: { type: 'string' },
    date: { type: ['string', 'null'] },
    due: { type: ['string', 'null'] },
    number: { type: ['string', 'null'] },
    paid: { type: 'boolean' },
    description: { type: 'string' },
  },
  required: ['buyer', 'kind', 'vendor', 'amount', 'currency', 'date', 'due', 'number', 'paid', 'description'],
}

const DAY = /^\d{4}-\d{2}-\d{2}$/

/**
 * Whether an amount is written somewhere in the text, however it's
 * formatted: 1,240.50, 1.240,50, 1 240.50 or 1240.5.
 * @param {number} amount @param {string} text
 */
export function appears(amount, text) {
  const cents = Math.round(Math.abs(amount) * 100)
  for (const match of text.matchAll(/\d[\d.,\s’']*\d|\d/g)) {
    const raw = match[0].replace(/[\s’']/g, '')
    const decimal = /^(.*\d)[.,](\d{1,2})$/.exec(raw)
    const whole = (decimal ? decimal[1] : raw).replace(/[.,]/g, '')
    if (Number(whole) * 100 + Number((decimal?.[2] ?? '').padEnd(2, '0')) === cents) return true
  }
  return false
}

/** @param {MailEvent} mail @param {Pb} pb @returns {Promise<Item | { unread: string, vendor: string } | null>} */
async function extract(mail, pb) {
  // Most invoices are a PDF with a one-line message.
  const files = []
  /** @type {string[]} */
  const unread = []
  for (const [i, a] of mail.attachments.entries()) {
    if (files.length >= 2 || !DOCUMENT.test(a.name)) continue
    const file = await pb.mail.attachment(mail.id, i)
    if (file?.text.trim()) files.push(file)
    else unread.push(a.name)
  }
  const material = [
    `Subject: ${mail.subject}`,
    mail.text.slice(0, 8000),
    ...files.map((f) => `Attachment ${f.name}:\n${f.text.slice(0, 12_000)}`),
  ].join('\n\n')
  const data = await pb.ai.json({
    system: [
      'You keep the books for a small business. Read an email and record the purchase in it.',
      '- buyer: who pays for what the email is about. “reader” when the business that got this email buys, or gets its own money back. “someone else” when the reader sold something or is the one being paid, as in “your invoice is approved, we’ll pay it”. “nobody” when nothing is bought.',
      '- kind: receipt (money was paid), invoice (money is owed), refund (money came back), or other. Only what the reader buys counts. Quotes, order updates without a price, price lists, marketing and bank balances are other. So is money coming in: something the reader sold, an order from a customer, or a customer writing about an invoice the reader sent them.',
      '- vendor: who was paid or is owed, as people know them, not a payment processor.',
      '- amount: the final total including tax, as a positive number. Null when the email doesn’t state one; never work one out. When the card was charged in another currency, take the total on the order, not the converted charge.',
      '- currency: ISO 4217 code of that total. A plain $ is USD unless the vendor’s address or text says otherwise.',
      '- date: when it was paid or issued, YYYY-MM-DD. due: when it must be paid, or null.',
      '- number: the invoice, order or receipt number, or null. paid: whether it’s already settled.',
      '- description: what was bought, in a few words. Empty when the email doesn’t say.',
    ].join('\n'),
    prompt: `Received ${pb.local(mail.receivedAt).date}.\n\n${pb.ai.quote('email', `From: ${mail.from.name ?? ''} <${mail.from.address}>\n${material}`)}`,
    schema: FOUND,
    maxTokens: 1200,
    temperature: 0,
  })
  if (data.buyer === 'someone else') return null
  if (data.kind === 'other' || data.amount === null || !Number.isFinite(data.amount)) {
    // The amount may be in the file nobody could read: say so.
    if (unread.length && data.kind !== 'other') return { unread: unread[0], vendor: data.vendor || mail.from.name || mail.from.address }
    if (unread.length) pb.log('Couldn’t read', unread.join(', '))
    return null
  }
  const amount = Math.round(Math.abs(data.amount) * 100) / 100
  return {
    kind: data.kind,
    vendor: (data.vendor || mail.from.name || mail.from.address).slice(0, 120),
    amount: data.kind === 'refund' ? -amount : amount,
    currency: /^[A-Za-z]{3}$/.test(data.currency) ? data.currency.toUpperCase() : '',
    date: DAY.test(data.date ?? '') ? data.date : pb.local(mail.receivedAt).date,
    due: data.kind === 'invoice' && !data.paid && DAY.test(data.due ?? '') ? data.due : null,
    paid: data.kind !== 'invoice' || data.paid,
    number: data.number?.slice(0, 60) || null,
    description: (data.description || mail.subject).slice(0, 200),
    // A model can misread a total. One that isn't in the text is marked.
    check: appears(amount, material) ? null : 'The amount isn’t written in the message',
    messageId: mail.id,
  }
}

/** @param {string} v */
const plain = (v) => v.toLowerCase().replace(/\b(inc|llc|ltd|gmbh|pbc|limited|co)\b\.?/g, '').replace(/[^\p{L}\p{N}]/gu, '')

/**
 * The same purchase, already in the ledger: an invoice and its receipt, or
 * a reminder about an invoice.
 * @param {Item} item @param {Item[]} all
 */
export const sameAs = (item, all) =>
  all.find((r) => {
    if (r.messageId === item.messageId || r.amount !== item.amount || r.currency !== item.currency) return false
    if (item.number && r.number) return plain(item.number) === plain(r.number)
    const [a, b] = [plain(item.vendor), plain(r.vendor)]
    const apart = Math.abs(Date.parse(item.date) - Date.parse(r.date)) / 86_400_000
    return !!a && !!b && (a.includes(b) || b.includes(a)) && apart <= (r.kind === item.kind ? 3 : 45)
  })

/** @param {Pb} pb */
async function ledger(pb) {
  return (await pb.storage.list('r:', 5000))
    .map(({ value }) => /** @type {Item} */ (value))
    .sort((a, b) => a.date.localeCompare(b.date))
}

/** @param {{ amount: number, currency: string }[]} items */
export function totals(items) {
  /** @type {Record<string, number>} */
  const sums = {}
  for (const r of items) sums[r.currency || '?'] = Math.round(((sums[r.currency || '?'] ?? 0) + r.amount) * 100) / 100
  return Object.entries(sums)
    .map(([c, n]) => money(n, c))
    .join(' + ')
}

/**
 * The last six months in the currency most was spent in: amounts in
 * different currencies can't share a chart.
 * @param {Item[]} items @param {Pb} pb @returns {import('../types').Card}
 */
export function perMonth(items, pb) {
  const [y, m] = pb.local().month.split('-').map(Number)
  const months = Array.from({ length: 6 }, (_, i) => new Date(Date.UTC(y, m - 6 + i, 1)).toISOString().slice(0, 7))
  const recent = items.filter((r) => months.includes(r.date.slice(0, 7)))
  /** @type {Record<string, number>} */
  const used = {}
  for (const r of recent) used[r.currency] = (used[r.currency] ?? 0) + 1
  const currency = Object.keys(used).sort((a, b) => used[b] - used[a])[0]
  if (currency === undefined) return { title: 'Spent per month', body: 'Nothing in the last six months.' }
  const sums = months.map((month) => Math.round(recent.filter((r) => r.currency === currency && r.date.startsWith(month)).reduce((n, r) => n + r.amount, 0) * 100) / 100)
  const others = Object.keys(used).filter((c) => c !== currency && c)
  return {
    title: 'Spent per month',
    stats: [{ label: 'This month', value: money(sums[5], currency), hint: others.length ? `Not counting ${others.slice(0, 3).join(', ')}` : undefined }],
    // More came back than was spent: nothing to draw below zero.
    bars: months.map((month, i) => ({ label: new Date(month + '-15').toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' }), value: Math.max(0, sums[i]), text: money(sums[i], currency) })),
  }
}

/** @param {number} n @param {string} c */
const money = (n, c) => `${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${c && c !== '?' ? ' ' + c : ''}`

/**
 * Spreadsheets run cells that start with these as formulas, and vendors
 * choose their own names.
 * @param {string} value
 */
const csvCell = (value) => {
  const safe = /^[=+\-@\t\r]/.test(value) && !/^-?\d+(\.\d+)?$/.test(value) ? "'" + value : value
  return /[",\n\r]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe
}

/** @param {Item[]} items */
export const csv = (items) =>
  [
    ['date', 'vendor', 'amount', 'currency', 'type', 'number', 'due', 'paid', 'description', 'note'],
    ...items.map((r) => [r.date, r.vendor, r.amount.toFixed(2), r.currency, r.kind ?? 'receipt', r.number ?? '', r.due ?? '', r.paid === false ? 'no' : 'yes', r.description, r.check ?? '']),
  ]
    .map((r) => r.map(csvCell).join(','))
    .join('\n') + '\n'

/**
 * How many invoices are still to pay, for the sidebar.
 * @param {Item[]} items @param {Pb} pb
 */
function toPay(items, pb) {
  const owed = items.filter((r) => r.paid === false)
  const { date } = pb.local()
  return pb.badge(owed.length, owed.some((r) => r.due && r.due < date) ? 'danger' : undefined)
}

/**
 * What a message says in the list while its invoice is still to pay. What's
 * paid says nothing: most mail about money is.
 * @param {Item} item @param {Pb} pb
 */
function chip(item, pb) {
  const { messageId } = item
  if (item.paid !== false) return pb.chip('', { messageId })
  const late = !!item.due && item.due < pb.local().date
  return pb.chip(money(item.amount, item.currency) + (item.due ? (late ? ' · overdue since ' : ' · due ') + item.due : ' · to pay'), { messageId, tone: late ? 'danger' : 'warning' })
}

/**
 * Adds an item, or updates the one it belongs to.
 * @param {Item} item @param {Pb} pb
 */
async function record(item, pb) {
  const items = await ledger(pb)
  const twin = sameAs(item, items)
  // The receipt for an invoice settles it; nothing is counted twice.
  const next = !twin ? item : twin.paid === false && item.paid ? { ...twin, paid: true, due: null } : null
  if (!next) return { effects: [], twin }
  const all = [...items.filter((r) => r.messageId !== next.messageId), next]
  return { effects: [pb.after.put('r:' + next.messageId, next), toPay(all, pb), chip(next, pb)], twin }
}

export default {
  manifest,

  /** @param {MailEvent} mail @param {Pb} pb */
  async onMail(mail, pb) {
    if (!looksLikeReceipt(mail)) return []
    const item = await extract(mail, pb)
    if (!item) return []
    if ('unread' in item)
      return [pb.label('Invoice'), pb.notify(`Couldn’t read the invoice from ${item.vendor}`, `${item.unread} has no text it can read, so it isn’t in your ledger.`)]
    const { effects } = await record(item, pb)
    return [pb.label(item.kind === 'invoice' && !item.paid ? 'Invoice' : 'Receipt'), ...effects]
  },

  /** @param {Pb} pb */
  async onSchedule(pb) {
    const now = pb.local()
    if (now.hour < 8) return []
    const items = await ledger(pb)
    // An invoice can become overdue without any mail.
    const effects = [toPay(items, pb), ...items.filter((r) => r.paid === false && r.due && r.due < now.date).slice(0, 40).map((r) => chip(r, pb))]
    const ahead = Number(pb.settings.remind ?? 3)
    if (ahead)
      for (const item of items) {
        if (!item.due || item.paid !== false || item.reminded) continue
        const days = Math.round((Date.parse(item.due) - Date.parse(now.date)) / 86_400_000)
        if (days > ahead || days < -30) continue
        effects.push(
          pb.notify(
            days < 0 ? `Invoice from ${item.vendor} is overdue` : `Invoice from ${item.vendor} is due ${days === 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`}`,
            `${money(item.amount, item.currency)}${item.number ? ' · ' + item.number : ''} · due ${item.due}`,
          ),
          pb.after.put('r:' + item.messageId, { ...item, reminded: true }),
        )
      }
    if (pb.settings.monthly !== false && now.day === 1 && (await pb.storage.get('summary-month')) !== now.month) {
      const [y, m] = now.month.split('-').map(Number)
      const previous = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7)
      const month = items.filter((r) => r.date.startsWith(previous))
      if (month.length)
        effects.push(
          pb.post(
            `Receipts for ${previous}: ${totals(month)}`,
            month.map((r) => `${r.date}  ${r.vendor}  ${money(r.amount, r.currency)}  ${r.description}${r.check ? '  (check this one)' : ''}`).join('\n'),
            { address: /** @type {string | undefined} */ (pb.settings.address) || undefined },
          ),
        )
      effects.push(pb.after.put('summary-month', now.month))
    }
    return effects
  },

  /** @param {{ id: string, mail: MailEvent | null, args: Record<string, unknown> }} command @param {Pb} pb */
  async onCommand(command, pb) {
    if (command.id === 'add' && command.mail) {
      const item = await extract(command.mail, pb)
      if (!item) return pb.card({ title: 'No purchase found in this message', tone: 'warning' })
      if ('unread' in item) return pb.card({ title: `Couldn’t read ${item.unread}`, body: 'It may be a scan without text, or protected.', tone: 'warning' })
      const { effects, twin } = await record(item, pb)
      return [
        pb.label('Receipt'),
        ...effects,
        pb.card({
          title: twin ? `Already in the ledger as ${twin.vendor}` : `Added ${item.vendor}`,
          body: `${money(item.amount, item.currency)} on ${item.date}${item.check ? '. ' + item.check + ', so check it.' : ''}`,
          tone: item.check ? 'warning' : 'success',
        }),
      ]
    }
    if (command.id === 'remove' || command.id === 'paid') {
      const key = 'r:' + command.args.id
      const item = /** @type {Item | null} */ (await pb.storage.get(key))
      if (!item) return []
      if (command.id === 'paid') await pb.storage.put(key, { ...item, paid: true, due: null })
      else await pb.storage.delete(key)
      return [toPay(await ledger(pb), pb), chip({ ...item, paid: true }, pb)]
    }
    if (command.id !== 'export') return []
    const items = await ledger(pb)
    return pb.card({
      title: `${items.length} receipt${items.length === 1 ? '' : 's'}`,
      body: items.length ? 'Total: ' + totals(items) : 'Receipts appear here as they arrive.',
      download: items.length ? { name: `receipts-${pb.local().date}.csv`, type: 'text/csv', content: csv(items) } : undefined,
    })
  },

  /** @param {Pb} pb */
  async onHome(pb) {
    const items = (await ledger(pb)).reverse()
    const { month, date: today } = pb.local()
    const now = items.filter((r) => r.date.startsWith(month))
    const owed = items.filter((r) => r.paid === false)
    return [toPay(items, pb), pb.card({
      title: 'Ledger',
      stats: [
        { label: 'This month', value: totals(now) || '0.00', hint: `${now.length} ${now.length === 1 ? 'entry' : 'entries'}` },
        { label: 'Still to pay', value: totals(owed) || '0.00', hint: `${owed.length} ${owed.length === 1 ? 'invoice' : 'invoices'}` },
      ],
      table: {
        columns: [
          { key: 'date', label: 'Date' },
          { key: 'vendor', label: 'Vendor' },
          { key: 'description', label: 'For' },
          { key: 'status', label: 'Status' },
          { key: 'amount', label: 'Amount', align: 'end' },
        ],
        rows: items.slice(0, 200).map((r) => ({
          cells: {
            date: r.date,
            vendor: r.vendor,
            description: r.description,
            status: r.check ? 'Check the amount' : r.paid === false ? (r.due ? (r.due < today ? 'Overdue since ' : 'Due ') + r.due : 'To pay') : r.kind === 'refund' ? 'Refund' : 'Paid',
            amount: money(r.amount, r.currency),
          },
          messageId: r.messageId,
          actions: [
            ...(r.paid === false ? [{ label: 'Mark as paid', command: 'paid', args: { id: r.messageId } }] : []),
            { label: 'Remove', command: 'remove', args: { id: r.messageId }, confirm: `Remove ${r.vendor}, ${money(r.amount, r.currency)}, from the ledger? The message stays.`, tone: /** @type {const} */ ('danger') },
          ],
        })),
        empty: 'Receipts and invoices appear here as they arrive.',
      },
      actions: [{ label: 'Export as CSV', command: 'export' }],
    })]
  },

  /** @param {{ id: string }} widget @param {Pb} pb */
  async onWidget(widget, pb) {
    const items = await ledger(pb)
    if (widget.id === 'spent') return pb.card(perMonth(items, pb))
    const { date } = pb.local()
    const owed = items.filter((r) => r.paid === false).sort((a, b) => (a.due ?? '9').localeCompare(b.due ?? '9'))
    return pb.card({
      title: 'Money due',
      list: {
        items: owed.slice(0, 20).map((r) => ({
          title: r.vendor,
          detail: money(r.amount, r.currency) + (r.due ? ' · by ' + r.due : ''),
          tag: r.due && r.due < date ? { label: 'Overdue', tone: /** @type {const} */ ('danger') } : undefined,
          messageId: r.messageId,
          actions: [{ label: 'Paid', command: 'paid', args: { id: r.messageId } }],
        })),
        empty: 'Nothing to pay.',
      },
    })
  },

  /** @param {MailEvent} mail @param {Pb} pb */
  async onPanel(mail, pb) {
    const item = /** @type {Item | null} */ (await pb.storage.get('r:' + mail.id))
    if (!item) return []
    const late = item.paid === false && !!item.due && item.due < pb.local().date
    return pb.card({
      title: money(item.amount, item.currency) + (item.paid === false ? (late ? ' overdue' : ' to pay') : item.kind === 'refund' ? ' refunded' : ' paid'),
      tone: late ? 'danger' : item.check ? 'warning' : item.paid === false ? 'info' : 'success',
      body: item.check ? item.check + ', so check it.' : undefined,
      fields: [
        { label: 'Vendor', value: item.vendor },
        { label: 'Date', value: item.date },
        ...(item.due ? [{ label: 'Due', value: item.due }] : []),
        ...(item.number ? [{ label: 'Number', value: item.number }] : []),
      ],
      actions: item.paid === false ? [{ label: 'Mark as paid', command: 'paid', args: { id: mail.id } }] : undefined,
    })
  },
}
