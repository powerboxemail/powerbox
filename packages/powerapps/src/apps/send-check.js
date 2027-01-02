// @ts-check
/** @typedef {import('../types').OutgoingDraft} OutgoingDraft */
/** @typedef {ReturnType<typeof import('../runtime/core.js').createPb>} Pb */

/** @type {import('../types').Manifest} */
export const manifest = {
  id: 'send-check',
  name: 'Send Check',
  description:
    'Looks over a message as you send it and stops you when something’s off: a forgotten attachment, a blank you meant to fill in, a mistyped address, or a card number. You can always send it anyway.',
  icon: 'eye',
  version: '1.0.0',
  events: ['mail.beforeSend'],
  permissions: ['mail.read'],
  settings: [
    { key: 'files', label: 'Forgotten attachments', type: 'boolean', default: true, description: 'You mention an attachment, and nothing is attached.' },
    { key: 'blanks', label: 'Blanks left to fill in', type: 'boolean', default: true, description: 'Like [date], {name} or XXX.' },
    { key: 'addresses', label: 'Mistyped addresses', type: 'boolean', default: true, description: 'Like gmial.com.' },
    { key: 'secrets', label: 'Card numbers and passwords', type: 'boolean', default: true },
    { key: 'subject', label: 'No subject', type: 'boolean', default: true },
    { key: 'many', label: 'Too many people in To and Cc', type: 'number', default: 20, description: 'They all see each other’s addresses; Bcc hides them. 0 turns this off.' },
  ],
}

// “I've attached”, “see attachment”, in the languages people here write.
const ATTACHED =
  /\b(attached|attaching|attachments?|enclosed)\b|\b(angehängt|im anhang|anbei|beigefügt)\b|\b(vedhæftet|vedhæftede|vedlagt|vedlagte|bifogat|bifogad|bifogade)\b|\b(ci-joint|ci-jointe|pièces? jointes?)\b|\b(adjunto|adjunta|adjuntos)\b|\b(in allegato|allegato|allegata)\b|\b(bijgevoegd|bijlage)\b/iu
// Talking about one that isn't promised: “no attachment”, “your attachment”, “the file you attached”.
const NOT_MINE = /\b(no|without|your|you|didn[’']?t|not|forgot|missing|can[’']?t open|ohne|dein|deine|ihr|ihre|ingen|din|dit|uden)\b[^.,!?\n]{0,14}$/iu

/** @param {string} text */
export function promisesFile(text) {
  return text.split(/(?<=[.!?])\s|\n/).some((line) => {
    const found = ATTACHED.exec(line)
    return !!found && !NOT_MINE.test(line.slice(0, found.index))
  })
}

/**
 * A blank left in the text, or null. Subjects keep their brackets: lists and
 * ticket systems tag them, like “[support]”.
 * @param {string} text @param {boolean=} subject
 */
export function blank(text, subject) {
  const found =
    // [date], [your price], but not [1], [sic] or a link's [text](…).
    (subject ? null : /\[(?!sic\]|x\])\p{L}[^\]\n]{0,40}\](?!\()/iu.exec(text)) ?? /\{\{?\s*\p{L}[\p{L} _-]{0,30}\}?\}/u.exec(text) ?? /\bX{3,}\b/.exec(text)
  return found?.[0] ?? null
}

/** @type {Record<string, string>} */
const TYPOS = {
  'gmial.com': 'gmail.com', 'gmal.com': 'gmail.com', 'gmai.com': 'gmail.com', 'gamil.com': 'gmail.com', 'gnail.com': 'gmail.com', 'gmaill.com': 'gmail.com',
  'gmail.co': 'gmail.com', 'gmail.con': 'gmail.com', 'gmail.cm': 'gmail.com', 'gmail.om': 'gmail.com', 'googlemail.con': 'googlemail.com',
  'hotmial.com': 'hotmail.com', 'hotmal.com': 'hotmail.com', 'hotmai.com': 'hotmail.com', 'hotmail.con': 'hotmail.com', 'hotmail.co': 'hotmail.com',
  'outlok.com': 'outlook.com', 'outloo.com': 'outlook.com', 'outlook.con': 'outlook.com', 'outlook.co': 'outlook.com',
  'yaho.com': 'yahoo.com', 'yahooo.com': 'yahoo.com', 'yahoo.con': 'yahoo.com',
  'iclod.com': 'icloud.com', 'icoud.com': 'icloud.com', 'icloud.con': 'icloud.com', 'protonmail.con': 'protonmail.com',
}

/** Whether a number passes the check every payment card does. @param {string} digits */
export function isCard(digits) {
  if (!/^[3-6]\d{12,18}$/.test(digits)) return false
  let sum = 0
  for (let i = 0; i < digits.length; i++) {
    const n = Number(digits[digits.length - 1 - i]) * (i % 2 ? 2 : 1)
    sum += n > 9 ? n - 9 : n
  }
  return sum % 10 === 0
}

/** @param {string} text */
const hasCard = (text) => [...text.matchAll(/(?<![\d-])\d(?:[ -]?\d){12,18}(?![\d-])/g)].some((m) => isCard(m[0].replace(/\D/g, '')))
/** @param {string} text */
const hasPassword = (text) => /\b(password|passwort|kodeord|adgangskode|lösenord|mot de passe|contraseña)\b\s*(is|ist|er|est|es)?\s*[:=]\s*\S{4,}/iu.test(text)

export default {
  manifest,

  /** @param {OutgoingDraft} draft @param {Pb} pb */
  async onBeforeSend(draft, pb) {
    const on = (/** @type {string} */ key) => pb.settings[key] !== false
    const text = draft.written
    const warnings = []
    // What a forward carries is attached to it already.
    if (on('files') && !draft.attachments.length && promisesFile(text)) warnings.push('You mention an attachment, but nothing is attached.')
    const gap = on('blanks') ? (blank(text) ?? blank(draft.subject, true)) : null
    if (gap) warnings.push(`“${gap}” still needs filling in.`)
    if (on('addresses'))
      for (const address of [...draft.to, ...draft.cc, ...draft.bcc]) {
        const [name, host] = address.toLowerCase().split('@')
        if (TYPOS[host]) warnings.push(`${address} looks mistyped. Did you mean ${name}@${TYPOS[host]}?`)
      }
    if (on('secrets') && hasCard(text)) warnings.push('It has a card number in it. Email isn’t a safe place for one.')
    else if (on('secrets') && hasPassword(text)) warnings.push('It has a password in it. Email isn’t a safe place for one.')
    if (on('subject') && !draft.subject.trim()) warnings.push('It has no subject.')
    const many = Number(pb.settings.many ?? 20)
    const seen = draft.to.length + draft.cc.length
    if (many > 0 && seen > many) warnings.push(`${seen} people will see each other’s addresses. Put them in Bcc to hide them.`)
    return warnings.slice(0, 5).map((w) => pb.warn(w))
  },
}
