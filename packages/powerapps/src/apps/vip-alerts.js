// @ts-check
/** @typedef {import('../types').MailEvent} MailEvent */
/** @typedef {ReturnType<typeof import('../runtime/core.js').createPb>} Pb */

/** @type {import('../types').Manifest} */
export const manifest = {
  id: 'vip-alerts',
  name: 'VIP Alerts',
  description:
    'Stars mail from the people who matter and alerts you right away, in Powerbox and optionally on Telegram, Slack, Discord or any webhook.',
  icon: 'star',
  version: '1.0.0',
  events: ['mail.received'],
  permissions: ['mail.organize', 'notify'],
  network: ['api.telegram.org', 'hooks.slack.com', 'discord.com'],
  settings: [
    {
      key: 'vips',
      label: 'VIP senders',
      type: 'list',
      default: [],
      required: true,
      description: 'Addresses or @domains.',
    },
    { key: 'keywords', label: 'Also alert on subjects containing', type: 'list', default: [] },
    { key: 'telegramToken', label: 'Telegram bot token', type: 'secret' },
    { key: 'telegramChat', label: 'Telegram chat ID', type: 'text' },
    {
      key: 'webhook',
      label: 'Slack, Discord or webhook URL',
      type: 'secret',
      description: 'Other hosts must be allowed on the app’s Permissions tab.',
    },
  ],
}

/** @param {MailEvent} mail @param {Record<string, unknown>} settings */
export function matches(mail, settings) {
  const sender = mail.from.address.toLowerCase()
  const vip = /** @type {string[]} */ (settings.vips ?? []).some((v) => {
    const value = v.toLowerCase().trim()
    return value && (value === sender || (value.startsWith('@') && sender.endsWith(value)))
  })
  const subject = mail.subject.toLowerCase()
  const keyword = /** @type {string[]} */ (settings.keywords ?? []).find(
    (k) => k.trim() && subject.includes(k.toLowerCase().trim()),
  )
  return vip ? 'vip' : keyword ? 'keyword' : null
}

/** @param {Pb} pb @param {string} text */
async function push(pb, text) {
  const s = pb.settings
  const sends = []
  if (s.telegramToken && s.telegramChat)
    sends.push(
      pb.fetch(`https://api.telegram.org/bot${s.telegramToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: s.telegramChat, text, disable_web_page_preview: true }),
      }),
    )
  if (typeof s.webhook === 'string' && /^https:\/\//.test(s.webhook)) {
    const discord = /discord(app)?\.com\/api\/webhooks/.test(s.webhook)
    sends.push(
      pb.fetch(s.webhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(discord ? { content: text } : { text }),
      }),
    )
  }
  for (const result of await Promise.allSettled(sends)) {
    if (result.status === 'rejected') pb.log('Alert failed:', String(result.reason))
    else if (!result.value.ok) pb.log('Alert failed with status', result.value.status)
  }
}

export default {
  manifest,

  /** @param {MailEvent} mail @param {Pb} pb */
  async onMail(mail, pb) {
    if (mail.outgoing) return []
    const why = matches(mail, pb.settings)
    if (!why) return []
    const who = mail.from.name || mail.from.address
    await push(pb, `📬 ${who}: ${mail.subject}`)
    return [pb.star(true), pb.label('VIP'), pb.notify(`${who} wrote to you`, mail.subject)]
  },
}
