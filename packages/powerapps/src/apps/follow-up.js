// @ts-check
/** @typedef {import('../types').MailEvent} MailEvent */
/** @typedef {ReturnType<typeof import('../runtime/core.js').createPb>} Pb */

/** @type {import('../types').Manifest} */
export const manifest = {
  id: 'follow-up',
  name: 'Follow-up Reminders',
  description:
    'Watches the mail you send and reminds you when nobody has replied after a few working days, with a short follow-up already drafted. It can tell which messages expect an answer, or track only the ones you pick.',
  icon: 'clock',
  version: '2.3.0',
  events: ['mail.sent', 'mail.received', 'schedule', 'command', 'panel', 'home', 'widget', 'compose'],
  schedule: { every: 60 },
  permissions: ['mail.read', 'mail.organize', 'mail.annotate', 'drafts.create', 'ai', 'storage', 'notify'],
  commands: [
    { id: 'track', label: 'Remind me if nobody replies', context: 'message' },
    { id: 'untrack', label: 'Stop the follow-up reminder', context: 'message' },
    { id: 'stop', label: 'Stop waiting', context: 'card' },
    { id: 'later', label: 'Remind me later', context: 'card' },
    { id: 'pick', label: 'Remind me if nobody replies', context: 'card' },
  ],
  chips: true,
  widgets: [{ id: 'waiting', title: 'Waiting for a reply' }],
  settings: [
    { key: 'days', label: 'Remind me after (working days)', type: 'number', default: 3 },
    {
      key: 'track',
      label: 'Which messages',
      type: 'select',
      default: 'smart',
      options: [
        { value: 'smart', label: 'The ones that expect an answer (uses AI)' },
        { value: 'all', label: 'Everything I send' },
        { value: 'picked', label: 'Only the ones I pick' },
      ],
      description: 'Pick one yourself with “Remind me if nobody replies”, under Apps while you write or on a message.',
    },
    { key: 'draft', label: 'Draft the follow-up for me', type: 'boolean', default: true, description: 'You’ll find it in Drafts. It’s never sent on its own.' },
    {
      key: 'ignore',
      label: 'Never track mail to',
      type: 'list',
      default: [],
      description: 'Addresses or @domains, like your own team.',
    },
  ],
}

const DAY = 86_400_000
/** @typedef {{ messageId: string, threadId: string, subject: string, to: string, sent: number, due: number, reminded?: boolean }} Waiting */

/**
 * `days` working days after `from`, in the owner's time zone. The hour stays
 * the same, except that weekends are skipped.
 * @param {number} from @param {number} days @param {(at: number) => { weekday: number }} local
 */
export function workingDays(from, days, local) {
  let at = from
  for (let left = days; left > 0; ) {
    at += DAY
    const { weekday } = local(at)
    if (weekday !== 0 && weekday !== 6) left--
  }
  return at
}

/** @param {Pb} pb */
const wait = (pb) => Math.max(1, Math.min(60, Math.round(Number(pb.settings.days) || 3)))

/** @param {MailEvent} mail @param {Pb} pb */
function ignored(mail, pb) {
  const list = /** @type {string[]} */ (pb.settings.ignore ?? []).map((v) => v.toLowerCase().trim())
  const people = mail.to.map((t) => t.toLowerCase())
  if (people.some((a) => /^(no-?reply|do-?not-?reply|mailer-daemon|postmaster)/.test(a))) return true
  return people.length > 0 && people.every((a) => list.some((v) => v === a || (v.startsWith('@') && a.endsWith(v))))
}

/** @param {MailEvent} mail @param {Pb} pb @returns {Waiting} */
const waitingFor = (mail, pb) => ({
  messageId: mail.id,
  threadId: mail.threadId,
  subject: mail.subject,
  to: mail.to.join(', ') || mail.from.address,
  sent: mail.receivedAt,
  due: workingDays(pb.now, wait(pb), pb.local),
})

/**
 * How many reminders are overdue, for the sidebar. `change` is one this run
 * is about to store or, when null, drop.
 * @param {Pb} pb @param {string=} key @param {Waiting | null=} change
 */
async function overdue(pb, key, change) {
  const others = (await pb.storage.list('wait:', 1000)).filter((i) => i.key !== key).map((i) => /** @type {Waiting} */ (i.value))
  const late = [...others, ...(change ? [change] : [])].filter((i) => i.reminded).length
  return pb.badge(late, late ? 'warning' : undefined)
}

/** Shown on the message while you wait. Once it's overdue, its label says so. */
const WAITING = 'Waiting for a reply'

/** Whether a sent message leaves someone owing an answer. @param {MailEvent} mail @param {Pb} pb */
async function expectsReply(mail, pb) {
  const { expects } = await pb.ai.json({
    system:
      'You read an email someone sent and decide whether they’re now waiting for an answer: they asked a question, requested something, proposed a time, or sent something for approval. Answers, thank-yous, confirmations, news, and “let me know if you have questions” don’t expect one.',
    prompt: pb.ai.quote('email', `To: ${mail.to.join(', ')}\nSubject: ${mail.subject}\n\n${mail.text.split(/\n\s*On .{5,160}wrote:/)[0].slice(0, 4000)}`),
    schema: { type: 'object', properties: { expects: { type: 'boolean' } }, required: ['expects'] },
    maxTokens: 300,
    temperature: 0,
  })
  return expects === true
}

/** @param {Waiting} item @param {Pb} pb */
async function writeFollowUp(item, pb) {
  const thread = (await pb.mail.thread(item.threadId)).slice(0, 6).reverse()
  const lessons = await pb.memory.list()
  const text = await pb.ai.text({
    system: [
      'You write a short follow-up to an email that got no answer, in the voice and language of the person who sent it. Two to four sentences. Say what you’re waiting for in a way that’s easy to answer. Friendly, no guilt, no “just checking in” or “per my last email”. Don’t add facts, dates or promises that aren’t in the conversation. Answer with only the email text, without a subject. Sign off the way they did.',
      lessons.length ? 'Follow these lessons from their edits:\n' + lessons.map((l) => '- ' + l.fact).join('\n') : '',
    ]
      .filter(Boolean)
      .join('\n\n'),
    prompt: pb.ai.quote('conversation', thread.map((m) => `${m.outgoing ? 'Me' : m.from.name || m.from.address}:\n${m.text.split(/\n\s*On .{5,160}wrote:/)[0].slice(0, 2500)}`).join('\n---\n')),
    maxTokens: 800,
    temperature: 0.4,
  })
  return text.trim()
}

export default {
  manifest,

  /** @param {MailEvent} mail @param {Pb} pb */
  async onSent(mail, pb) {
    // Writing again starts the wait over.
    const already = await pb.storage.get('wait:' + mail.threadId)
    const track = pb.settings.track ?? 'smart'
    // What you ticked, or unticked, while writing it goes before everything else.
    const pick = mail.draftId ? /** @type {{ on: boolean } | null} */ (await pb.storage.get('pick:' + mail.draftId)) : null
    if (pick) await pb.storage.delete('pick:' + mail.draftId)
    if (pick?.on === false || (!pick && ignored(mail, pb))) return []
    if (!pick && !already && track === 'picked') return []
    if (!pick && !already && track === 'smart' && pb.can('ai') && !(await expectsReply(mail, pb))) return []
    const item = waitingFor(mail, pb)
    return [
      pb.after.put('wait:' + mail.threadId, item),
      await overdue(pb, 'wait:' + mail.threadId, item),
      ...(already ? [pb.chip('', { messageId: /** @type {Waiting} */ (already).messageId })] : []),
      pb.chip(WAITING, { tone: 'info' }),
    ]
  },

  /** @param {MailEvent} mail @param {Pb} pb */
  async onMail(mail, pb) {
    if (mail.outgoing) return []
    const waiting = /** @type {Waiting | null} */ (await pb.storage.get('wait:' + mail.threadId))
    // An out-of-office isn't an answer.
    if (!waiting || mail.signals.autoSubmitted || mail.signals.noReply) return []
    return [
      ...(waiting.reminded ? [pb.unlabel('Follow up', waiting.messageId), pb.clearNotes(waiting.messageId)] : []),
      pb.after.delete('wait:' + mail.threadId),
      pb.chip('', { messageId: waiting.messageId }),
      await overdue(pb, 'wait:' + mail.threadId, null),
    ]
  },

  /** @param {Pb} pb */
  async onSchedule(pb) {
    const { hour, weekday } = pb.local()
    if (hour < 8 || hour > 18 || weekday === 0 || weekday === 6) return []
    const effects = []
    let drafted = 0
    let late = 0
    for (const { key, value } of await pb.storage.list('wait:', 1000)) {
      const item = /** @type {Waiting} */ (value)
      if (item.reminded) late++
      if (item.reminded || item.due > pb.now) continue
      // A few at a time; the rest get theirs within the hour.
      if (++drafted > 10) break
      const mail = await pb.mail.get(item.messageId)
      if (!mail || mail.folder === 'trash') {
        effects.push(pb.after.delete(key))
        continue
      }
      const draft =
        pb.settings.draft !== false && pb.can('ai') && pb.can('drafts.create')
          ? await writeFollowUp(item, pb).catch((error) => {
              pb.log('No draft:', error.message)
              return ''
            })
          : ''
      const days = Math.max(1, Math.round((pb.now - item.sent) / DAY))
      const since = `${days} day${days === 1 ? '' : 's'}`
      effects.push(
        pb.label('Follow up', item.messageId),
        pb.chip('', { messageId: item.messageId }),
        pb.annotate('warning', `No reply in ${since}`, `You wrote to ${item.to}.${draft ? ' A follow-up is ready in Drafts.' : ' Consider following up.'}`, item.messageId),
        ...(draft ? [pb.draft(draft, { messageId: item.messageId, intent: 'follow_up' })] : []),
        pb.notify('Time to follow up', `${item.subject}: no reply from ${item.to} in ${since}.`, item.messageId),
        pb.after.put(key, { ...item, reminded: true }),
      )
      late++
    }
    return effects.length ? [...effects, pb.badge(late, late ? 'warning' : undefined)] : []
  },

  /** @param {{ id: string, mail: MailEvent | null, args: Record<string, unknown>, draft?: import('../types').WritingDraft | null }} command @param {Pb} pb */
  async onCommand(command, pb) {
    if (command.id === 'pick') {
      // Kept until it's sent, which can be weeks away.
      if (command.draft) await pb.storage.put('pick:' + command.draft.draftId, { on: command.args.on === true }, { ttl: 60 * 86_400 })
      return []
    }
    if (command.id === 'stop' || command.id === 'later') {
      const key = 'wait:' + command.args.thread
      const item = /** @type {Waiting | null} */ (await pb.storage.get(key))
      if (!item) return []
      const next = command.id === 'stop' ? null : { ...item, reminded: false, due: workingDays(pb.now, wait(pb), pb.local) }
      return [
        ...(item.reminded ? [pb.unlabel('Follow up', item.messageId), pb.clearNotes(item.messageId)] : []),
        next ? pb.after.put(key, next) : pb.after.delete(key),
        pb.chip(next ? WAITING : '', { tone: 'info', messageId: item.messageId }),
        await overdue(pb, key, next),
      ]
    }
    const mail = command.mail
    if (!mail) return []
    if (command.id === 'untrack')
      return [
        pb.unlabel('Follow up'),
        pb.clearNotes(),
        pb.after.delete('wait:' + mail.threadId),
        ...(await pb.mail.thread(mail.threadId)).filter((m) => m.outgoing).slice(0, 10).map((m) => pb.chip('', { messageId: m.id })),
        await overdue(pb, 'wait:' + mail.threadId, null),
        pb.card({ title: 'Reminder removed', tone: 'success' }),
      ]
    const thread = await pb.mail.thread(mail.threadId)
    const last = thread.find((m) => m.outgoing) ?? mail
    const item = waitingFor(last, pb)
    return [
      pb.after.put('wait:' + mail.threadId, item),
      pb.chip(WAITING, { tone: 'info', messageId: item.messageId }),
      pb.card({
        title: 'Reminder set',
        body: `If nobody replies by ${pb.local(item.due).date}, you’ll get a reminder.`,
        tone: 'success',
      }),
    ]
  },

  /** @param {import('../types').WritingDraft} draft @param {Pb} pb */
  async onCompose(draft, pb) {
    const pick = /** @type {{ on: boolean } | null} */ (await pb.storage.get('pick:' + draft.draftId))
    const track = pb.settings.track ?? 'smart'
    const on = pick ? pick.on : track === 'all'
    const days = wait(pb)
    return pb.card({
      title: 'Follow up',
      list: {
        items: [
          {
            title: 'Remind me if nobody replies',
            detail: `After ${days} working day${days === 1 ? '' : 's'}.${!pick && track === 'smart' ? ' Messages that ask for an answer are watched anyway.' : ''}`,
            check: { done: on, command: 'pick', args: { on: !on } },
          },
        ],
      },
    })
  },

  /** @param {Pb} pb */
  async onHome(pb) {
    const items = (await pb.storage.list('wait:', 1000)).map((i) => /** @type {Waiting} */ (i.value)).sort((a, b) => a.due - b.due)
    const late = items.filter((i) => i.reminded).length
    return [pb.badge(late, late ? 'warning' : undefined), pb.card({
      title: 'Waiting for a reply',
      tone: late ? 'warning' : 'info',
      stats: [
        { label: 'Waiting', value: String(items.length) },
        { label: 'Overdue', value: String(late) },
      ],
      table: {
        columns: [
          { key: 'subject', label: 'Subject' },
          { key: 'to', label: 'Waiting on' },
          { key: 'due', label: 'Reminder', align: 'end' },
        ],
        rows: items.slice(0, 200).map((i) => ({
          cells: { subject: i.subject.slice(0, 200) || '(No subject)', to: i.to.slice(0, 200), due: i.reminded ? 'Overdue' : pb.local(i.due).date },
          messageId: i.messageId,
          actions: [
            { label: 'Later', command: 'later', args: { thread: i.threadId } },
            { label: 'Stop waiting', command: 'stop', args: { thread: i.threadId } },
          ],
        })),
        empty: 'Nobody owes you a reply.',
      },
    })]
  },

  /** @param {{ id: string }} _widget @param {Pb} pb */
  async onWidget(_widget, pb) {
    const items = (await pb.storage.list('wait:', 1000)).map((i) => /** @type {Waiting} */ (i.value)).sort((a, b) => Number(!!b.reminded) - Number(!!a.reminded) || a.due - b.due)
    return pb.card({
      title: 'Waiting for a reply',
      list: {
        items: items.slice(0, 20).map((i) => {
          const days = Math.max(0, Math.round((pb.now - i.sent) / DAY))
          return {
            title: i.subject.slice(0, 200) || '(No subject)',
            detail: `${days ? `${days} day${days === 1 ? '' : 's'}` : 'Today'} · ${i.to.slice(0, 200)}`,
            tag: i.reminded ? { label: 'Overdue', tone: /** @type {const} */ ('warning') } : undefined,
            messageId: i.messageId,
            actions: i.reminded ? [{ label: 'Later', command: 'later', args: { thread: i.threadId } }] : undefined,
          }
        }),
        empty: 'Nobody owes you a reply.',
      },
    })
  },

  /** @param {MailEvent} mail @param {Pb} pb */
  async onPanel(mail, pb) {
    const item = /** @type {Waiting | null} */ (await pb.storage.get('wait:' + mail.threadId))
    if (!item)
      // Only worth offering on something you sent.
      return mail.outgoing
        ? pb.card({
            title: 'Not waiting for a reply',
            quiet: true,
            actions: [{ label: 'Remind me if nobody replies', command: 'track' }],
          })
        : []
    const days = Math.max(0, Math.round((pb.now - item.sent) / DAY))
    return pb.card({
      title: item.reminded ? `No reply in ${days} day${days === 1 ? '' : 's'}` : 'Waiting for a reply',
      tone: item.reminded ? 'warning' : 'info',
      body: item.reminded ? `You wrote to ${item.to}.` : `You’ll get a reminder on ${pb.local(item.due).date}.`,
      actions: [
        { label: 'Later', command: 'later', args: { thread: item.threadId } },
        { label: 'Stop waiting', command: 'stop', args: { thread: item.threadId } },
      ],
    })
  },
}
