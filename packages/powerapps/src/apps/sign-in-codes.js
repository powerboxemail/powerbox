// @ts-check
/** @typedef {import('../types').MailEvent} MailEvent */
/** @typedef {ReturnType<typeof import('../runtime/core.js').createPb>} Pb */

/** @type {import('../types').Manifest} */
export const manifest = {
  id: 'sign-in-codes',
  name: 'Sign-in Codes',
  description:
    'Finds one-time sign-in and verification codes, shows them in your message list and at the top of the message, and can tidy them away once they expire.',
  icon: 'key',
  version: '2.1.0',
  events: ['mail.received', 'schedule', 'panel'],
  chips: true,
  schedule: { every: 15 },
  gate: true,
  permissions: ['mail.read', 'mail.organize', 'mail.annotate', 'storage'],
  settings: [
    {
      key: 'tidy',
      label: 'Archive codes',
      type: 'select',
      default: 'never',
      options: [
        { value: 'never', label: 'Leave them in the inbox' },
        { value: 'hour', label: 'After an hour, when they’ve expired' },
        { value: 'now', label: 'As soon as they arrive' },
      ],
      description: 'Archived codes still show in the message and in search.',
    },
  ],
}

// Words that say a code is what the message is about.
const CONTEXT = /\b(code|passcode|one[- ]time|otp|verification|2fa|two[- ](factor|step)|authentication|pin)\b/i
// Numbers that are something else: “invoice 10234”, “order #48213”, “$1200”.
const OTHER = /(#|no\.?|number|invoice|order|ref(erence)?|case|ticket|id|zip|postal|promo|discount|coupon|gift|error|[$€£])\s*(code)?\s*[:#]?\s*$/i

// “20% off with code DRUM20”.
const PROMO = /\d\s?%|\b(off|discount|coupon|promo(tion)?|voucher|sale|save|checkout|shipping|deal)\b/i
// “Your verification code for checkout is 482913” isn't one.
const SIGN_IN = /\b(verif\w*|sign[- ]?in|log[- ]?in|one[- ]time|passcode|otp|2fa|security)\b/i

/** @param {MailEvent} mail */
export function findCode(mail) {
  const text = mail.subject + '\n' + mail.text.slice(0, 5000)
  if (!CONTEXT.test(text)) return null
  const patterns = [
    /(?:code|passcode|otp|pin)\s*(?:is|:)?\s*[:\-]?\s*([A-Z0-9]{3,4}[- ]?[A-Z0-9]{3,4})\b/gi,
    // “X7K-29Q”, alone on its line. Capitals only, so it isn't a word.
    /^\s*([A-Z0-9]{3,4}-?[A-Z0-9]{3,4})\s*$/g,
    /(?<![\d.,-])(\d{3}[- ]\d{3})(?![\d-])/g,
    /(?<![\d.,+-])(\d{4,8})(?![\d.,-]*\d)/g,
  ]
  const lines = text.split('\n')
  for (const pattern of patterns) {
    for (const [i, line] of lines.entries()) {
      for (const match of line.matchAll(pattern)) {
        const code = match[1].trim()
        if (!/\d/.test(code)) continue
        if (/^(19|20)\d{2}$/.test(code)) continue
        if (OTHER.test(line.slice(0, line.indexOf(match[1], match.index)))) continue
        if (PROMO.test(line) && !SIGN_IN.test(line)) continue
        // A bare number counts next to the words, or alone on its own line.
        const near = [line, ...lines.slice(0, i).filter((l) => l.trim()).slice(-2)].join(' ')
        if (pattern !== patterns[0] && !CONTEXT.test(near)) continue
        return code
      }
    }
  }
  return null
}

export default {
  manifest,

  /** @param {MailEvent} mail @param {Pb} pb */
  async onMail(mail, pb) {
    if (mail.outgoing) return []
    const code = findCode(mail)
    if (!code) return []
    const tidy = pb.settings.tidy
    return [
      pb.label('Code'),
      pb.annotate('success', 'Code: ' + code),
      // Most stop working within minutes.
      pb.chip(code, { tone: 'success', ttl: 15 * 60 }),
      ...(tidy === 'now' ? [pb.archive()] : []),
      ...(tidy === 'hour' ? [pb.after.put('code:' + mail.id, { at: pb.now }, { ttl: 7 * 86_400 })] : []),
    ]
  },

  /** @param {Pb} pb */
  async onSchedule(pb) {
    if (pb.settings.tidy !== 'hour') return []
    const effects = []
    for (const { key, value } of await pb.storage.list('code:', 30)) {
      if (/** @type {{ at: number }} */ (value).at > pb.now - 3_600_000) continue
      const mail = await pb.mail.get(key.slice(5))
      // Only from the inbox: you may have moved or deleted it since.
      if (mail?.folder === 'inbox') effects.push(pb.archive(mail.id), pb.markRead(true, mail.id))
      effects.push(pb.after.delete(key))
    }
    return effects
  },

  /** @param {MailEvent} mail @param {Pb} pb */
  async onPanel(mail, pb) {
    const code = findCode(mail)
    if (!code) return []
    const old = pb.now - mail.receivedAt > 3_600_000
    return pb.card({
      title: code,
      body: old ? 'One-time code from this message. It has probably expired.' : 'One-time code from this message.',
      tone: old ? 'info' : 'success',
      copy: code,
    })
  },
}
