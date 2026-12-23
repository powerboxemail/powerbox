// @ts-check
/** @typedef {import('../types').MailEvent} MailEvent */
/** @typedef {ReturnType<typeof import('../runtime/core.js').createPb>} Pb */

/** @type {import('../types').Manifest} */
export const manifest = {
  id: 'scam-shield',
  name: 'Scam Shield',
  description:
    'Checks every message before it reaches your inbox for spoofing, look-alike domains, mismatched links, payment pressure and requests for passwords or codes. Risky mail goes to Quarantine with an explanation.',
  icon: 'shield',
  version: '1.1.0',
  events: ['mail.received', 'panel'],
  gate: true,
  permissions: ['mail.read', 'mail.organize', 'mail.annotate', 'ai', 'notify'],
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
      label: 'Ask AI about borderline messages',
      type: 'boolean',
      default: true,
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

// Asking you to send back a password, code or card. Only verbs that want an
// answer: sign-in mail legitimately says "enter this code".
// Security advice ("never share your password") isn't a request.
const SECRETS = [
  /\b(share|send|confirm|provide|give|tell|reply with|email)\b[^.?!\n]{0,60}\b(passwords?|passcodes?|log-?in (details|credentials|info(rmation)?)|credentials|pin( code)?|one[- ]time (codes?|passwords?)|otp|verification codes?|security codes?|2fa codes?|social security( number)?|ssn|card numbers?|cvv|cvc)\b/i,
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
/** @param {string} host */
const registrable = (host) => host.split('.').slice(-2).join('.')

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
  if (brands.some((b) => (mail.from.name ?? '').toLowerCase().includes(b)) && !brands.some((b) => base === b))
    add(2, `The sender’s name mentions a brand, but the address is ${sender}.`)
  let mismatched = 0
  for (const link of mail.links) {
    const shown = /\b((?:[a-z0-9-]+\.)+[a-z]{2,})\b/i.exec(link.text)?.[1]?.toLowerCase()
    let real = ''
    try {
      real = new URL(link.href).hostname.toLowerCase()
    } catch {}
    if (shown && real && registrable(shown) !== registrable(real)) mismatched++
  }
  if (mismatched) add(3, `${mismatched} link${mismatched > 1 ? 's show' : ' shows'} one website but open${mismatched > 1 ? '' : 's'} another.`)
  if (mail.links.some((l) => /^https?:\/\/\d+\.\d+\.\d+\.\d+/.test(l.href)))
    add(2, 'A link points to a bare IP address.')
  const text = mail.subject + '\n' + mail.text
  if (URGENT.some((r) => r.test(text))) add(1, 'It pressures you to act quickly.')
  if (MONEY.some((r) => r.test(text))) add(2, 'It asks about payments, bank details, gift cards or crypto.')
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

export default {
  manifest,

  /** @param {MailEvent} mail @param {Pb} pb */
  async onMail(mail, pb) {
    if (mail.outgoing || trusted(mail, pb.settings)) return []
    let { score, reasons } = assess(mail, pb.settings)
    const limit = Number(pb.settings.quarantineAt) || 6
    if (pb.settings.useAi !== false && score >= 2 && score < limit) {
      const verdict = await pb.ai
        .json({
          system:
            'You are an email security analyst. Decide if the email is a scam or phishing attempt. Answer only with JSON {"scam": boolean, "confidence": 0-1, "reason": "one short sentence"}.',
          prompt: `From: ${mail.from.name ?? ''} <${mail.from.address}>\nReply-To: ${mail.replyTo ?? ''}\nSubject: ${mail.subject}\nFindings: ${reasons.join(' ')}\n\n${mail.text.slice(0, 4000)}`,
          maxTokens: 200,
          temperature: 0,
        })
        .catch(() => null)
      if (verdict?.scam && Number(verdict.confidence) >= 0.7) {
        score += 3
        if (verdict.reason) reasons.push('AI review: ' + String(verdict.reason).slice(0, 200))
      }
    }
    if (score >= limit)
      return [
        pb.quarantine('Risk score ' + score),
        pb.label('Suspicious'),
        pb.annotate('danger', 'Scam Shield quarantined this message', reasons.join('\n')),
      ]
    if (score >= 3)
      return [
        pb.label('Suspicious'),
        pb.annotate('warning', 'Be careful with this message', reasons.join('\n')),
      ]
    return []
  },

  /** @param {MailEvent} mail @param {Pb} pb */
  async onPanel(mail, pb) {
    // Your own mail and mail your apps put in the inbox need no verdict.
    if (mail.outgoing || mail.signals.fromApp) return []
    const { score, reasons } = assess(mail, pb.settings)
    const s = mail.signals
    const limit = Number(pb.settings.quarantineAt) || 6
    const checks = /** @type {const} */ ([['DMARC', s.dmarc], ['DKIM', s.dkim], ['SPF', s.spf]])
    const verified = s.dmarc === 'pass' || (s.dkim === 'pass' && s.spf === 'pass')
    return pb.card({
      title: score >= limit ? 'This looks like a scam' : score >= 3 ? 'Be careful with this message' : 'No warning signs found',
      tone: score >= limit ? 'danger' : score >= 3 ? 'warning' : 'success',
      body: reasons.join('\n') || undefined,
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
