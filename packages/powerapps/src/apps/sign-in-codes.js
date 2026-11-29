// @ts-check
/** @typedef {import('../types').MailEvent} MailEvent */
/** @typedef {ReturnType<typeof import('../runtime/core.js').createPb>} Pb */

/** @type {import('../types').Manifest} */
export const manifest = {
  id: 'sign-in-codes',
  name: 'Sign-in Codes',
  description:
    'Finds one-time sign-in and verification codes, shows them at the top of the message, and can tidy them away once they expire.',
  icon: 'key',
  version: '1.0.0',
  events: ['mail.received', 'panel'],
  gate: true,
  permissions: ['mail.read', 'mail.organize', 'mail.annotate'],
  settings: [
    {
      key: 'archive',
      label: 'Archive codes after they arrive',
      type: 'boolean',
      default: false,
      description: 'The code still shows in the message and in search.',
    },
  ],
}

const CONTEXT = /\b(code|passcode|one[- ]time|otp|verification|verify|sign[- ]?in|log[- ]?in|2fa|two[- ]factor|security|confirm|pin)\b/i

/** @param {MailEvent} mail */
export function findCode(mail) {
  const text = mail.subject + '\n' + mail.text.slice(0, 5000)
  if (!CONTEXT.test(text)) return null
  const patterns = [
    /(?:code|passcode|otp|pin)\s*(?:is|:)?\s*[:\-]?\s*([A-Z0-9]{3,4}[- ]?[A-Z0-9]{3,4})\b/i,
    /\b(\d{3}[- ]\d{3})\b/,
    /\b(\d{4,8})\b/,
  ]
  for (const pattern of patterns) {
    for (const line of text.split(/\n/)) {
      const match = pattern.exec(line)
      if (!match) continue
      const code = match[1].trim()
      if (!/\d/.test(code)) continue
      if (/^(19|20)\d{2}$/.test(code)) continue
      if (pattern !== patterns[0] && !CONTEXT.test(line) && !CONTEXT.test(mail.subject)) continue
      return code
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
    return [
      pb.label('Code'),
      pb.annotate('success', 'Code: ' + code, 'Found by Sign-in Codes.'),
      ...(pb.settings.archive ? [pb.archive()] : []),
    ]
  },

  /** @param {MailEvent} mail @param {Pb} pb */
  async onPanel(mail, pb) {
    const code = findCode(mail)
    return code ? pb.card({ title: code, body: 'One-time code from this message.', tone: 'success' }) : []
  },
}
