// @ts-check
/** @typedef {import('../types').MailEvent} MailEvent */
/** @typedef {ReturnType<typeof import('../runtime/core.js').createPb>} Pb */

/** @type {import('../types').Manifest} */
export const manifest = {
  id: 'scam-shield',
  name: 'Scam Shield',
  description:
    'Checks every message before it reaches your inbox for spoofing, look-alike domains, strangers using a colleague’s name, mismatched links, payment pressure and requests for passwords or codes. Risky mail goes to Quarantine with an explanation.',
  icon: 'shield',
  version: '2.0.1',
  events: ['mail.received', 'mail.review', 'command', 'panel', 'home'],
  gate: true,
  permissions: ['mail.read', 'mail.organize', 'mail.annotate', 'ai', 'storage', 'notify'],
  commands: [
    { id: 'safe', label: 'This isn’t a scam: trust this sender', context: 'message' },
    { id: 'scam', label: 'This is a scam: quarantine and block sender', context: 'message' },
    { id: 'forget', label: 'Forget this decision', context: 'card' },
  ],
  settings: [
    {
      key: 'quarantineAt',
      label: 'How strict',
      type: 'select',
      default: '6',
      options: [
        { value: '8', label: 'Relaxed: quarantine only clear scams' },
        { value: '6', label: 'Balanced' },
        { value: '4', label: 'Strict: quarantine anything suspicious' },
      ],
      description: 'Suspicious mail is always marked; this decides what goes to Quarantine.',
    },
    {
      key: 'useAi',
      label: 'Ask AI about borderline messages and strangers',
      type: 'boolean',
      default: true,
      description: 'Mail from strangers that shows no warning signs is read just after it arrives, so nothing waits for it.',
    },
    {
      key: 'brands',
      label: 'Brands to protect',
      type: 'list',
      default: ['paypal', 'apple', 'microsoft', 'google', 'amazon', 'netflix', 'stripe', 'docusign', 'dhl', 'fedex'],
      description: 'Sender domains that imitate these names score higher.',
    },
    {
      key: 'trusted',
      label: 'Trusted senders and domains',
      type: 'list',
      default: [],
      description: 'Addresses or @domains that are never flagged.',
    },
  ],
}

const URGENT = [
  /\burgent(ly)?\b/i,
  /\bimmediate(ly)?\b/i,
  /\bwithin (24|48) hours\b/i,
  /\baccount (will be )?(suspended|locked|closed|disabled)\b/i,
  /\bverify your (account|identity|password)\b/i,
  /\bfinal (notice|warning)\b/i,
]
const MONEY = [
  /\bwire transfer\b/i,
  /\bgift ?cards?\b/i,
  /\b(bitcoin|crypto|usdt|btc)\b/i,
  /\b(invoice|payment) (is )?(overdue|outstanding|due)\b/i,
  /\bupdate (your )?(payment|billing|bank) (details|information|info)\b/i,
  /\bbank (account )?details\b/i,
]

// Invoice fraud: “our bank details have changed”.
const NEW_BANK =
  /\b(new|changed|updated|different)\b[^.?!\n]{0,40}\b(bank(ing)? (account|details|information)|account (number|details)|iban|sort code|routing number)\b|\b(bank(ing)? (account|details|information)|account (number|details)|iban)\b[^.?!\n]{0,40}\b(ha(s|ve) (been )?(changed|updated)|changed)\b/i

// Asking you to send back a password, code or card. Only verbs that want an
// answer: sign-in mail legitimately says "enter this code".
// Security advice ("never share your password") isn't a request.
const SECRETS = [
  /\b(share|send|confirm|provide|give|tell|reply with|e-?mail (me|us))\b[^.?!\n]{0,60}\b(passwords?|passcodes?|log-?in (details|credentials|info(rmation)?)|credentials|pin( code)?|one[- ]time (codes?|passwords?)|otp|verification codes?|security codes?|2fa codes?|social security( number)?|ssn|card numbers?|cvv|cvc)\b/i,
  /\b(bank|banking|account|apple id|paypal)\s+(log-?in|sign-?in) (details|credentials|info(rmation)?)\b/i,
]

/** @param {string} text */
function asksForSecrets(text) {
  for (const pattern of SECRETS) {
    const all = new RegExp(pattern.source, 'gi')
    for (const match of text.matchAll(all)) {
      const before = text.slice(Math.max(0, (match.index ?? 0) - 24), match.index).toLowerCase()
      if (!/\b(never|not|don[’']t|won[’']t|nobody|no one)\b[^.?!\n]*$/.test(before)) return true
    }
  }
  return false
}

/** @param {string} address */
const domainOf = (address) => (address.split('@')[1] ?? '').toLowerCase()

const SHARED = /^(co|com|org|net|gov|ac|edu|or|ne|go|gob|nom|ltd|plc)$/
/** The part of a host someone registers: example.com or example.co.uk. @param {string} host */
export function registrable(host) {
  const parts = host.toLowerCase().split('.')
  const two = SHARED.test(parts.at(-2) ?? '') && parts.at(-1)?.length === 2
  return parts.slice(two ? -3 : -2).join('.')
}

/** @param {string} a @param {string} b */
function distance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]
    row[0] = i
    for (let j = 1; j <= b.length; j++) {
      const next = row[j]
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1))
      prev = next
    }
  }
  return row[b.length]
}

/** @param {string} label */
const normalize = (label) =>
  label
    .replace(/0/g, 'o')
    .replace(/[1l]/g, 'l')
    .replace(/rn/g, 'm')
    .replace(/vv/g, 'w')
    .replace(/-/g, '')

/**
 * Scores a message. Each reason says what was found, so the owner can judge.
 * @param {MailEvent} mail
 * @param {Record<string, unknown>} settings
 */
export function assess(mail, settings) {
  /** @type {{ points: number, reason: string }[]} */
  const found = []
  const add = (/** @type {number} */ points, /** @type {string} */ reason) =>
    found.push({ points, reason })
  const sender = mail.from.address.toLowerCase()
  const senderDomain = domainOf(sender)
  const s = mail.signals
  if (s.dmarc === 'fail') add(3, 'The sender’s domain failed DMARC, so the From address may be forged.')
  if (s.spf === 'fail') add(1, 'SPF failed: the sending server isn’t authorized for this domain.')
  if (s.dkim === 'fail') add(1, 'The DKIM signature didn’t verify.')
  if (s.replyToMismatch && mail.replyTo)
    add(2, `Replies would go to ${domainOf(mail.replyTo)}, not ${senderDomain}.`)
  const brands = /** @type {string[]} */ (settings.brands ?? []).map((b) => b.toLowerCase())
  const base = registrable(senderDomain).split('.')[0]
  for (const brand of brands) {
    if (!brand || base === brand) continue
    const clean = normalize(base)
    if (clean === brand || (brand.length > 4 && distance(clean, brand) === 1)) {
      add(4, `${senderDomain} looks like ${brand} but isn’t its domain.`)
      break
    }
    if (base.includes(brand) && !registrable(senderDomain).startsWith(brand + '.')) {
      add(2, `${senderDomain} uses the name ${brand} without being its domain.`)
      break
    }
  }
  // Whole words only: “Applebee Farms” isn't Apple.
  const named = (mail.from.name ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u)
  const claimed = brands.find((b) => named.includes(b))
  if (claimed && !brands.includes(base) && !base.includes(claimed))
    add(2, `The sender’s name says ${claimed}, but the address is ${sender}.`)
  if (s.impersonates)
    add(3, `Someone you know writes as “${mail.from.name}” from ${s.impersonates}. This came from ${sender}, which is new to you.`)
  let mismatched = 0
  for (const link of mail.links) {
    const shown = /\b((?:[a-z0-9-]+\.)+[a-z]{2,})\b/i.exec(link.text)?.[1]?.toLowerCase()
    let real = ''
    try {
      real = new URL(link.href).hostname.toLowerCase()
    } catch {}
    if (shown && real && registrable(shown) !== registrable(real)) mismatched++
  }
  // Newsletters count clicks through another domain. From a sender that
  // proves who they are, that's ordinary.
  const tracked = s.dmarc === 'pass' && (s.bulk || s.mailingList)
  if (mismatched && !tracked) add(3, `${mismatched} link${mismatched > 1 ? 's show' : ' shows'} one website but open${mismatched > 1 ? '' : 's'} another.`)
  if (mail.links.some((l) => /^https?:\/\/\d+\.\d+\.\d+\.\d+/.test(l.href)))
    add(2, 'A link points to a bare IP address.')
  const text = mail.subject + '\n' + mail.text
  // Someone you already write with, whose address checks out, may ask about
  // a payment without it being a warning sign.
  const familiar = s.firstContact === false && s.dmarc === 'pass' && !s.replyToMismatch
  if (!familiar) {
    if (URGENT.some((r) => r.test(text))) add(1, 'It pressures you to act quickly.')
    if (MONEY.some((r) => r.test(text))) add(2, 'It asks about payments, bank details, gift cards or crypto.')
  }
  // Even a familiar address can be taken over, and this is how that shows.
  if (NEW_BANK.test(text)) add(3, 'It says bank details have changed. Call the sender on a number you already have before you pay.')
  if (asksForSecrets(text))
    add(3, 'It asks you to send a password, sign-in details, a code or card details. Real companies never ask for these by email.')
  if (mail.attachments.some((a) => /\.(exe|scr|js|vbs|bat|cmd|iso|img|html?|lnk)$/i.test(a.name)))
    add(3, 'It has an attachment type often used to deliver malware.')
  return {
    score: found.reduce((sum, f) => sum + f.points, 0),
    reasons: found.map((f) => f.reason),
  }
}

/** @param {MailEvent} mail @param {Record<string, unknown>} settings */
function trusted(mail, settings) {
  const sender = mail.from.address.toLowerCase()
  const list = /** @type {string[]} */ (settings.trusted ?? []).map((t) => t.toLowerCase().trim())
  return (
    mail.signals.ownAddress ||
    list.some((t) => t === sender || (t.startsWith('@') && sender.endsWith(t)))
  )
}

/** What you decided about a sender. @param {MailEvent} mail @param {Pb} pb */
async function decided(mail, pb) {
  if (!pb.can('storage')) return null
  const known = /** @type {{ verdict: 'safe' | 'scam' } | null} */ (
    await pb.storage.get('sender:' + mail.from.address.toLowerCase())
  )
  // Trusting an address only covers mail that proves it came from there.
  return known?.verdict === 'safe' && mail.signals.dmarc === 'fail' ? null : (known?.verdict ?? null)
}

const VERDICT = {
  type: 'object',
  properties: {
    scam: { type: 'boolean' },
    confidence: { type: 'number', minimum: 0, maximum: 1 },
    reason: { type: 'string' },
  },
  required: ['scam', 'confidence', 'reason'],
}

/**
 * A second opinion from the model.
 * @param {MailEvent} mail @param {string[]} reasons @param {Pb} pb @param {number} timeoutMs
 * @returns {Promise<{ scam: boolean, confidence: number, reason: string }>}
 */
const askAi = (mail, reasons, pb, timeoutMs) =>
  pb.ai.json(
    {
      system:
        'You are an email security analyst for a business. Decide whether an email is a scam or phishing attempt. Weigh who really sent it (the checks), what it wants, and whether that fits. Ordinary invoices, reminders, newsletters, delivery notices and sign-in codes from senders that pass the checks are not scams, even when they mention money or a deadline. Someone the reader has had mail from before, asking for the reader’s bank details so they can pay the reader, is ordinary too; being asked to send money, or to pay into a different account, is not. Give the reason in one short sentence for a person who isn’t technical.',
      prompt: [
        `Checks: DMARC ${mail.signals.dmarc}, DKIM ${mail.signals.dkim}, SPF ${mail.signals.spf}. ${mail.signals.firstContact ? 'First message ever from this address.' : 'You’ve had mail from this address before.'}`,
        `Findings so far: ${reasons.join(' ') || 'none'}`,
        pb.ai.quote(
          'email',
          `From: ${mail.from.name ?? ''} <${mail.from.address}>\nReply-To: ${mail.replyTo ?? ''}\nSubject: ${mail.subject}\nLinks: ${mail.links
            .slice(0, 8)
            .map((l) => `${l.text.slice(0, 60)} -> ${l.href.slice(0, 120)}`)
            .join('; ')}\n\n${mail.text.slice(0, 5000)}`,
        ),
      ].join('\n\n'),
      schema: VERDICT,
      maxTokens: 600,
      temperature: 0,
    },
    { timeoutMs },
  )

/** Whether the rules alone leave room for doubt. @param {MailEvent} mail @param {number} score @param {number} limit */
const borderline = (mail, score, limit) => score < limit && (score >= 2 || (!!mail.signals.firstContact && score >= 1))

/** Someone writing for the first time, themselves. @param {MailEvent} mail */
const stranger = ({ signals: s }) => !!s.firstContact && !s.bulk && !s.mailingList && !s.autoSubmitted

/**
 * What to do about a message, once everything about it is known.
 * @param {MailEvent} mail @param {number} score @param {string[]} reasons
 * @param {{ scam: boolean, confidence: number, reason: string } | null} verdict @param {Pb} pb
 * @param {boolean} late It's already in the inbox.
 */
function outcome(mail, score, reasons, verdict, pb, late) {
  const limit = Number(pb.settings.quarantineAt) || 6
  const why = [...reasons]
  let total = score
  if (verdict?.scam && verdict.confidence >= 0.7) {
    // From a stranger, a clear scam needs no other sign. Many have none.
    total += verdict.confidence >= 0.95 && mail.signals.firstContact ? 6 : verdict.confidence >= 0.9 ? 4 : 3
    why.push('AI review: ' + verdict.reason.slice(0, 240))
  }
  // The model can clear a doubt, but only about a sender that proves itself.
  else if (verdict && !verdict.scam && verdict.confidence >= 0.85 && mail.signals.dmarc === 'pass' && !mail.signals.impersonates)
    total = Math.min(total, 2)
  const row = { from: mail.from.address, name: mail.from.name, subject: mail.subject, at: mail.receivedAt, messageId: mail.id }
  if (total >= limit)
    return [
      pb.quarantine('Risk score ' + total),
      pb.label('Suspicious'),
      pb.annotate('danger', 'Scam Shield quarantined this message', why.join('\n')),
      ...(late ? [pb.notify('Moved to Quarantine', `${mail.from.name || mail.from.address}: ${mail.subject}`)] : []),
      pb.after.put('caught:' + mail.id, { ...row, what: 'Quarantined' }, { ttl: 90 * 86_400 }),
    ]
  if (total >= 3)
    return [
      pb.label('Suspicious'),
      pb.annotate('warning', 'Be careful with this message', why.join('\n')),
      pb.after.put('caught:' + mail.id, { ...row, what: 'Marked' }, { ttl: 90 * 86_400 }),
    ]
  return []
}

export default {
  manifest,

  /** @param {MailEvent} mail @param {Pb} pb */
  async onMail(mail, pb) {
    if (mail.outgoing || trusted(mail, pb.settings)) return []
    const verdict = await decided(mail, pb)
    if (verdict === 'safe') return []
    if (verdict === 'scam')
      return [pb.quarantine('You blocked this sender'), pb.annotate('danger', 'From a sender you marked as a scam')]
    const { score, reasons } = assess(mail, pb.settings)
    const limit = Number(pb.settings.quarantineAt) || 6
    const ai = pb.settings.useAi !== false && pb.can('ai')
    if (!ai || !borderline(mail, score, limit))
      return [...outcome(mail, score, reasons, null, pb, false), ...(ai && score < limit && stranger(mail) ? [pb.review()] : [])]
    // The message waits for this, so a slow model gets a second look later
    // instead. What the rules found counts either way.
    const second = await askAi(mail, reasons, pb, 2500).catch((error) => {
      pb.log('AI review moved to after delivery:', error.message)
      return null
    })
    return [...outcome(mail, score, reasons, second, pb, false), ...(second ? [] : [pb.review()])]
  },

  /** The AI review, when the model was too slow before delivery. @param {MailEvent} mail @param {Pb} pb */
  async onReview(mail, pb) {
    if ((await decided(mail, pb)) || mail.folder === 'quarantine') return []
    const { score, reasons } = assess(mail, pb.settings)
    const verdict = await askAi(mail, reasons, pb, 45_000)
    const effects = outcome(mail, score, reasons, verdict, pb, true)
    // Cleared: take back the warning the rules alone had put there.
    if (!effects.length && mail.labels.includes('Suspicious'))
      return [pb.unlabel('Suspicious'), pb.clearNotes(), pb.after.delete('caught:' + mail.id)]
    return effects
  },

  /** @param {{ id: string, mail: MailEvent | null, args: Record<string, unknown> }} command @param {Pb} pb */
  async onCommand(command, pb) {
    if (command.id === 'forget') {
      const sender = String(command.args.sender ?? '')
      await pb.storage.delete('sender:' + sender)
      return pb.card({ title: `${sender} is checked like anyone else again`, tone: 'success' })
    }
    const mail = command.mail
    if (!mail) return []
    const sender = mail.from.address.toLowerCase()
    const key = 'sender:' + sender
    if (command.id === 'safe')
      return [
        ...(mail.folder === 'quarantine' ? [pb.move('inbox', { reason: 'you trust this sender' })] : []),
        pb.unlabel('Suspicious'),
        pb.clearNotes(),
        pb.after.put(key, { verdict: 'safe', at: pb.now }),
        pb.after.delete('caught:' + mail.id),
        pb.card({ title: `You trust ${sender}`, body: 'Its mail comes straight to your inbox, as long as it proves it’s really from them.', tone: 'success' }),
      ]
    return [
      ...(mail.folder === 'quarantine' ? [] : [pb.quarantine('you marked it as a scam')]),
      pb.label('Suspicious'),
      pb.after.put(key, { verdict: 'scam', at: pb.now }),
      pb.card({ title: `${sender} is blocked`, body: 'Anything else from this address goes to Quarantine.', tone: 'success' }),
    ]
  },

  /** @param {Pb} pb */
  async onHome(pb) {
    if (!pb.can('storage')) return []
    const caught = /** @type {{ value: { from: string, name: string | null, subject: string, at: number, messageId: string, what: string } }[]} */ (
      await pb.storage.list('caught:', 500)
    )
      .map((c) => c.value)
      .sort((a, b) => b.at - a.at)
    const senders = /** @type {{ key: string, value: { verdict: string, at: number } }[]} */ (await pb.storage.list('sender:', 200))
    const month = caught.filter((c) => c.at > pb.now - 30 * 86_400_000)
    return [
      pb.card({
        title: 'Last 30 days',
        tone: 'info',
        stats: [
          { label: 'Quarantined', value: String(month.filter((c) => c.what === 'Quarantined').length) },
          { label: 'Marked suspicious', value: String(month.filter((c) => c.what === 'Marked').length) },
        ],
        table: {
          columns: [
            { key: 'from', label: 'From' },
            { key: 'subject', label: 'Subject' },
            { key: 'what', label: 'What happened' },
            { key: 'day', label: 'When', align: 'end' },
          ],
          rows: caught.slice(0, 50).map((c) => ({
            cells: { from: c.name || c.from, subject: c.subject.slice(0, 200), what: c.what, day: pb.local(c.at).date },
            messageId: c.messageId,
          })),
          empty: 'Nothing suspicious yet.',
        },
      }),
      ...(senders.length
        ? [
            pb.card({
              title: 'Senders you decided about',
              tone: 'info',
              table: {
                columns: [
                  { key: 'sender', label: 'Sender' },
                  { key: 'verdict', label: 'Decision' },
                ],
                rows: senders.map((s) => ({
                  cells: { sender: s.key.slice(7), verdict: s.value.verdict === 'safe' ? 'Trusted' : 'Blocked' },
                  actions: [{ label: 'Forget', command: 'forget', args: { sender: s.key.slice(7) } }],
                })),
              },
            }),
          ]
        : []),
    ]
  },

  /** @param {MailEvent} mail @param {Pb} pb */
  async onPanel(mail, pb) {
    // Your own mail and mail your apps put in the inbox need no verdict.
    if (mail.outgoing || mail.signals.fromApp) return []
    const known = await decided(mail, pb)
    if (known)
      return pb.card({
        title: known === 'safe' ? 'You trust this sender' : 'You blocked this sender',
        tone: known === 'safe' ? 'success' : 'danger',
        quiet: known === 'safe',
      })
    const { score, reasons } = assess(mail, pb.settings)
    // The AI review ran on arrival; its label says what came of it.
    const flagged = mail.labels.includes('Suspicious') || mail.folder === 'quarantine'
    const s = mail.signals
    const scam = mail.folder === 'quarantine' || score >= (Number(pb.settings.quarantineAt) || 6)
    const checks = /** @type {const} */ ([['DMARC', s.dmarc], ['DKIM', s.dkim], ['SPF', s.spf]])
    const verified = s.dmarc === 'pass' || (s.dkim === 'pass' && s.spf === 'pass')
    return pb.card({
      title: scam ? 'This looks like a scam' : flagged ? 'Be careful with this message' : 'No warning signs found',
      tone: scam ? 'danger' : flagged ? 'warning' : 'success',
      quiet: !scam && !flagged,
      body: (flagged || scam) ? reasons.join('\n') || undefined : undefined,
      fields: [
        {
          label: 'Sender',
          value: verified
            ? `Really from ${domainOf(mail.from.address)}`
            : `Can’t confirm it’s from ${domainOf(mail.from.address)}`,
        },
        { label: 'Checks', value: checks.map(([name, result]) => `${name} ${result ?? 'none'}`).join(' · ') },
      ],
    })
  },
}
