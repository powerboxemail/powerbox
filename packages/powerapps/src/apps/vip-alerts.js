// @ts-check
/** @typedef {import('../types').MailEvent} MailEvent */
/** @typedef {ReturnType<typeof import('../runtime/core.js').createPb>} Pb */

/** @type {import('../types').Manifest} */
export const manifest = {
  id: 'vip-alerts',
  name: 'VIP Alerts',
  description:
    'Stars mail from the people who matter and alerts you right away, in powerbox and optionally on Telegram, Slack, Discord or any webhook.',
  icon: 'star',
  version: '2.0.0',
  events: ['mail.received', 'command'],
  permissions: ['mail.organize', 'notify'],
  commands: [{ id: 'test', label: 'Send a test alert', context: 'global' }],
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
      description: 'For any other host, also add it under “Websites it may contact”.',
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

/**
 * Sends to every channel that's set up. Says which ones failed, and why.
 * @param {Pb} pb @param {string} text
 */
async function push(pb, text) {
  const s = pb.settings
  /** @type {{ name: string, send: () => Promise<Response> }[]} */
  const channels = []
  const post = (/** @type {string} */ url, /** @type {object} */ body) =>
    pb.fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    })
  if (s.telegramToken && s.telegramChat)
    channels.push({
      name: 'Telegram',
      send: () => post(`https://api.telegram.org/bot${s.telegramToken}/sendMessage`, { chat_id: s.telegramChat, text, disable_web_page_preview: true }),
    })
  if (typeof s.webhook === 'string' && /^https:\/\//.test(s.webhook)) {
    const url = s.webhook
    const discord = /discord(app)?\.com\/api\/webhooks/.test(url)
    channels.push({
      name: discord ? 'Discord' : /hooks\.slack\.com/.test(url) ? 'Slack' : 'the webhook',
      // A subject can't ping everyone in the channel.
      send: () => post(url, discord ? { content: text, allowed_mentions: { parse: [] } } : { text: text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') }),
    })
  }
  const failed = []
  for (const { name, send } of channels) {
    let why = ''
    // Twice: one dropped request shouldn't cost you an alert.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await send()
        why = response.ok ? '' : response.status === 403 ? 'refused (403). Check the address and that its website is allowed' : `answered ${response.status}`
        if (response.ok || response.status < 500) break
      } catch {
        why = 'couldn’t be reached'
      }
    }
    if (why) {
      failed.push(`${name} ${why}`)
      pb.log(`Alert failed: ${name} ${why}`)
    }
  }
  return { sent: channels.length - failed.length, failed, channels: channels.length }
}

export default {
  manifest,

  /** @param {MailEvent} mail @param {Pb} pb */
  async onMail(mail, pb) {
    if (mail.outgoing) return []
    const why = matches(mail, pb.settings)
    if (!why) return []
    const who = mail.from.name || mail.from.address
    const { failed } = await push(pb, `📬 ${who}: ${mail.subject}`)
    return [
      pb.star(true),
      pb.label('VIP'),
      pb.notify(`${who} wrote to you`, mail.subject + (failed.length ? `\nThe alert elsewhere didn’t go out: ${failed.join('; ')}.` : '')),
    ]
  },

  /** @param {{ id: string }} command @param {Pb} pb */
  async onCommand(command, pb) {
    if (command.id !== 'test') return []
    const { sent, failed, channels } = await push(pb, '📬 Test alert from powerbox. VIP Alerts can reach you here.')
    if (!channels) return pb.card({ title: 'Nowhere to send it yet', body: 'Add a Telegram bot or a Slack, Discord or webhook URL under Settings. Alerts in powerbox work without one.', tone: 'info' })
    return pb.card({
      title: failed.length ? 'Some alerts didn’t go out' : 'Test alert sent',
      body: failed.length ? failed.join('\n') : `Sent to ${sent} ${sent === 1 ? 'place' : 'places'}.`,
      tone: failed.length ? 'warning' : 'success',
    })
  },
}
