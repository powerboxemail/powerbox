// @ts-check
/** @typedef {import('../types').MailEvent} MailEvent */
/** @typedef {ReturnType<typeof import('../runtime/core.js').createPb>} Pb */

/** @type {import('../types').Manifest} */
export const manifest = {
  id: 'alias-guard',
  name: 'Alias Guard',
  description:
    'For catch-all domains: give every website its own address, like shop-name@your.domain. Alias Guard remembers who each alias belongs to and warns you when someone else starts using it, which usually means it leaked or was sold.',
  icon: 'at-sign',
  version: '1.0.0',
  events: ['mail.received', 'panel', 'command'],
  permissions: ['mail.organize', 'mail.annotate', 'storage', 'notify'],
  commands: [
    { id: 'allow', label: 'Allow this sender on this alias', context: 'message' },
    { id: 'aliases', label: 'Show aliases and their senders', context: 'global' },
  ],
  settings: [
    {
      key: 'onlyCatchAll',
      label: 'Only watch addresses created by catch-all',
      type: 'boolean',
      default: true,
    },
    { key: 'quarantine', label: 'Quarantine mail from new senders on an alias', type: 'boolean', default: false },
  ],
}

/** @param {string} address */
const domainOf = (address) => (address.split('@')[1] ?? '').toLowerCase().split('.').slice(-2).join('.')

export default {
  manifest,

  /** @param {MailEvent} mail @param {Pb} pb */
  async onMail(mail, pb) {
    if (mail.outgoing || mail.signals.ownAddress) return []
    if (pb.settings.onlyCatchAll !== false && mail.addressSource !== 'catch-all') return []
    const key = 'alias:' + mail.address
    const sender = domainOf(mail.from.address)
    const known = /** @type {{ owner: string, allowed: string[], count: number, first: number } | null} */ (await pb.storage.get(key))
    if (!known) {
      await pb.storage.put(key, { owner: sender, allowed: [sender], count: 1, first: mail.receivedAt })
      return [pb.label('Alias: ' + mail.address.split('@')[0])]
    }
    await pb.storage.put(key, { ...known, count: known.count + 1 })
    if (known.allowed.includes(sender)) return [pb.label('Alias: ' + mail.address.split('@')[0])]
    return [
      pb.label('Leaked alias'),
      pb.annotate(
        'warning',
        'This alias may have leaked',
        `${mail.address} was first used by ${known.owner}, but this message comes from ${sender}. If you trust it, choose “Allow this sender on this alias”.`,
      ),
      pb.notify('Alias used by a new sender', `${sender} wrote to ${mail.address}, which belongs to ${known.owner}.`),
      ...(pb.settings.quarantine ? [pb.quarantine('New sender on alias')] : []),
    ]
  },

  /** @param {{ id: string, mail: MailEvent | null }} command @param {Pb} pb */
  async onCommand(command, pb) {
    if (command.id === 'aliases') {
      const items = await pb.storage.list('alias:', 500)
      return pb.card({
        title: `${items.length} alias${items.length === 1 ? '' : 'es'} tracked`,
        fields: items.map(({ key, value }) => {
          const v = /** @type {{ owner: string, allowed: string[], count: number }} */ (value)
          return { label: key.slice(6), value: `${v.owner} · ${v.count} message${v.count === 1 ? '' : 's'}${v.allowed.length > 1 ? ' · also ' + v.allowed.slice(1).join(', ') : ''}` }
        }),
      })
    }
    const mail = command.mail
    if (command.id !== 'allow' || !mail) return []
    const key = 'alias:' + mail.address
    const known = /** @type {{ owner: string, allowed: string[], count: number } | null} */ (await pb.storage.get(key))
    const sender = domainOf(mail.from.address)
    if (!known) return pb.card({ title: 'This address isn’t tracked yet', tone: 'info' })
    if (!known.allowed.includes(sender)) await pb.storage.put(key, { ...known, allowed: [...known.allowed, sender] })
    return [pb.unlabel('Leaked alias'), pb.card({ title: `${sender} is allowed on ${mail.address}`, tone: 'success' })]
  },

  /** @param {MailEvent} mail @param {Pb} pb */
  async onPanel(mail, pb) {
    if (mail.outgoing) return []
    const known = /** @type {{ owner: string, allowed: string[], count: number, first: number } | null} */ (await pb.storage.get('alias:' + mail.address))
    if (!known) return []
    return pb.card({
      title: 'Alias of ' + known.owner,
      tone: known.allowed.includes(domainOf(mail.from.address)) ? 'success' : 'warning',
      fields: [
        { label: 'Messages', value: String(known.count) },
        { label: 'First seen', value: new Date(known.first).toDateString() },
        { label: 'Allowed senders', value: known.allowed.join(', ') },
      ],
    })
  },
}
