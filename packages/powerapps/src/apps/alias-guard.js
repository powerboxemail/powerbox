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
  version: '2.0.0',
  events: ['mail.received', 'panel', 'command', 'home'],
  past: true,
  permissions: ['mail.organize', 'mail.annotate', 'storage', 'notify'],
  commands: [
    { id: 'allow', label: 'Allow this sender on this alias', context: 'message' },
    { id: 'forget', label: 'Forget an alias', context: 'card' },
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
function domainOf(address) {
  const parts = (address.split('@')[1] ?? '').toLowerCase().split('.')
  // example.co.uk is one sender's domain; co.uk is everyone's.
  const shared = /^(co|com|org|net|gov|ac|edu|or|ne|go|gob|nom|ltd|plc)$/.test(parts.at(-2) ?? '') && parts.at(-1)?.length === 2
  return parts.slice(shared ? -3 : -2).join('.')
}

/** @typedef {{ owner: string, allowed: string[], count: number, first: number, strangers?: string[] }} Alias */

export default {
  manifest,

  /** @param {MailEvent} mail @param {Pb} pb */
  async onMail(mail, pb) {
    if (mail.outgoing || mail.signals.ownAddress) return []
    if (pb.settings.onlyCatchAll !== false && mail.addressSource !== 'catch-all') return []
    const key = 'alias:' + mail.address
    const sender = domainOf(mail.from.address)
    const known = /** @type {Alias | null} */ (await pb.storage.get(key))
    if (!known) {
      // Spoofed mail doesn't get to claim a new alias.
      if (mail.signals.dmarc === 'fail') return []
      await pb.storage.put(key, { owner: sender, allowed: [sender], count: 1, first: mail.receivedAt })
      return [pb.label('Alias: ' + mail.address.split('@')[0])]
    }
    // Past mail comes newest first, so whoever wrote earliest owns the alias.
    if (mail.past && mail.receivedAt < known.first) {
      await pb.storage.put(key, { ...known, owner: sender, allowed: [...new Set([sender, ...known.allowed])], count: known.count + 1, first: mail.receivedAt })
      return [pb.label('Alias: ' + mail.address.split('@')[0])]
    }
    const stranger = !known.allowed.includes(sender)
    const strangers = known.strangers ?? []
    await pb.storage.put(key, {
      ...known,
      count: known.count + 1,
      ...(stranger && !strangers.includes(sender) ? { strangers: [...strangers, sender].slice(-20) } : {}),
    })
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

  /** @param {{ id: string, mail: MailEvent | null, args: Record<string, unknown> }} command @param {Pb} pb */
  async onCommand(command, pb) {
    if (command.id === 'forget') {
      await pb.storage.delete('alias:' + command.args.alias)
      return []
    }
    const mail = command.mail
    if (command.id !== 'allow' || !mail) return []
    const key = 'alias:' + mail.address
    const known = /** @type {Alias | null} */ (await pb.storage.get(key))
    const sender = domainOf(mail.from.address)
    if (!known) return pb.card({ title: 'This address isn’t tracked yet', tone: 'info' })
    if (!known.allowed.includes(sender)) await pb.storage.put(key, { ...known, allowed: [...known.allowed, sender], strangers: (known.strangers ?? []).filter((d) => d !== sender) })
    return [pb.unlabel('Leaked alias'), pb.clearNotes(), pb.card({ title: `${sender} is allowed on ${mail.address}`, tone: 'success' })]
  },

  /** @param {Pb} pb */
  async onHome(pb) {
    const items = (await pb.storage.list('alias:', 2000)).map(({ key, value }) => ({ alias: key.slice(6), .../** @type {Alias} */ (value) }))
    // Leaked ones first, then the busiest.
    items.sort((a, b) => (b.strangers?.length ?? 0) - (a.strangers?.length ?? 0) || b.count - a.count)
    const leaked = items.filter((i) => i.strangers?.length).length
    return pb.card({
      title: 'Your aliases',
      tone: leaked ? 'warning' : 'info',
      stats: [
        { label: 'Watched', value: String(items.length) },
        { label: 'Used by someone else', value: String(leaked) },
      ],
      table: {
        columns: [
          { key: 'alias', label: 'Alias' },
          { key: 'owner', label: 'Given to' },
          { key: 'others', label: 'Also used by' },
          { key: 'count', label: 'Messages', align: 'end' },
        ],
        rows: items.slice(0, 200).map((i) => ({
          cells: { alias: i.alias, owner: i.owner, others: (i.strangers ?? []).join(', ').slice(0, 300) || '—', count: String(i.count) },
          actions: [{ label: 'Forget', command: 'forget', args: { alias: i.alias } }],
        })),
        empty: 'Aliases appear here as mail to them arrives.',
      },
    })
  },

  /** @param {MailEvent} mail @param {Pb} pb */
  async onPanel(mail, pb) {
    if (mail.outgoing) return []
    const known = /** @type {Alias | null} */ (await pb.storage.get('alias:' + mail.address))
    if (!known) return []
    return pb.card({
      title: 'Alias of ' + known.owner,
      tone: known.allowed.includes(domainOf(mail.from.address)) ? 'success' : 'warning',
      quiet: known.allowed.includes(domainOf(mail.from.address)),
      fields: [
        { label: 'Messages', value: String(known.count) },
        { label: 'First seen', value: new Date(known.first).toDateString() },
        { label: 'Allowed senders', value: known.allowed.join(', ') },
      ],
    })
  },
}
