// @ts-check
/** @typedef {import('../types').MailEvent} MailEvent */
/** @typedef {ReturnType<typeof import('../runtime/core.js').createPb>} Pb */

/** @type {import('../types').Manifest} */
export const manifest = {
  id: 'business-autoreply',
  name: 'Business Auto-reply',
  description:
    'Answers customer email from your website, documents and past corrections. Starts by writing drafts for you to check; in Autopilot it checks its own facts, replies to the questions it can answer, and leaves the rest to you.',
  icon: 'reply',
  version: '2.2.0',
  events: ['mail.received', 'panel', 'command', 'home'],
  // Says “Draft ready” in the list, which powerbox works out itself.
  chips: true,
  permissions: [
    'mail.read',
    'mail.organize',
    'mail.annotate',
    'mail.search',
    'drafts.create',
    'mail.send',
    'ai',
    'knowledge',
    'storage',
    'notify',
  ],
  commands: [
    { id: 'draft-now', label: 'Draft a reply with Business Auto-reply', context: 'message' },
    { id: 'dismiss', label: 'Dismiss a question', context: 'card' },
  ],
  settings: [
    { key: 'business', label: 'Business name', type: 'text', required: true },
    {
      key: 'about',
      label: 'What the business does',
      type: 'textarea',
      description: 'A few sentences the assistant can rely on, like products, hours and policies.',
    },
    {
      key: 'tone',
      label: 'Tone',
      type: 'select',
      default: 'friendly',
      options: [
        { value: 'friendly', label: 'Friendly and warm' },
        { value: 'concise', label: 'Concise and direct' },
        { value: 'formal', label: 'Formal' },
      ],
    },
    { key: 'signOff', label: 'Sign off as', type: 'text', description: 'For example “The Acme team”.' },
    {
      key: 'escalate',
      label: 'Always leave these to me',
      type: 'list',
      default: ['refund', 'legal', 'complaint', 'cancel', 'chargeback', 'lawyer'],
      description: 'Messages about these topics, in any language, are flagged for you instead of answered.',
    },
    {
      key: 'instructions',
      label: 'Extra instructions',
      type: 'textarea',
      description: 'Rules the assistant must follow, like “Never quote prices; link the pricing page”.',
    },
    {
      key: 'answerAll',
      label: 'Draft even when the answer isn’t in the knowledge base',
      type: 'boolean',
      default: false,
    },
  ],
}

const SKIP_SENDER = /^(no-?reply|do-?not-?reply|mailer-daemon|postmaster|bounce|notifications?)[@+.-]/i

/** @param {MailEvent} mail */
export function skipReason(mail) {
  const s = mail.signals
  if (mail.outgoing) return 'outgoing'
  if (s.ownAddress || s.fromApp) return 'own'
  if (s.autoSubmitted) return 'automatic'
  if (s.bulk || s.mailingList) return 'bulk'
  if (s.noReply || SKIP_SENDER.test(mail.from.address)) return 'noreply'
  if (mail.folder === 'quarantine') return 'quarantined'
  return null
}

/** What the sender wrote, without the messages they quoted. @param {string} text */
export const unquoted = (text) =>
  text
    .split(/\n\s*(?:On .{5,160}wrote:|-{3,} ?Original Message ?-{3,}|_{10,})/i)[0]
    .split('\n')
    .filter((l) => !/^\s*>/.test(l))
    .join('\n')
    .trim() || text

/** @param {MailEvent} mail @param {string[]} topics */
export function escalation(mail, topics) {
  const text = (mail.subject + ' ' + unquoted(mail.text)).toLowerCase()
  return topics.find((t) => t && new RegExp('\\b' + t.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\w*', 'i').test(text)) ?? null
}

const ANSWER = {
  type: 'object',
  properties: {
    fromCustomer: { type: 'boolean' },
    needsReply: { type: 'boolean' },
    topicForOwner: { type: ['string', 'null'] },
    question: { type: 'string' },
    intent: { type: 'string' },
    answerable: { type: 'boolean' },
    reply: { type: 'string' },
    sources: { type: 'array', items: { type: 'integer' } },
    confidence: { type: 'number', minimum: 0, maximum: 1 },
  },
  required: ['fromCustomer', 'needsReply', 'topicForOwner', 'question', 'intent', 'answerable', 'reply', 'sources', 'confidence'],
}

const CHECK = {
  type: 'object',
  properties: {
    asked: {
      type: 'array',
      items: {
        type: 'object',
        properties: { what: { type: 'string' }, fact: { type: ['string', 'null'] }, answered: { type: 'boolean' } },
        required: ['what', 'fact', 'answered'],
      },
    },
    unsupported: { type: 'array', items: { type: 'string' } },
    ownerTopic: { type: ['string', 'null'] },
  },
  required: ['asked', 'unsupported', 'ownerTopic'],
}

/** A gap left for the owner, like “[price for 300 zines]”. */
const GAP = /\[[^\]\n]{3,}\]/

/** Flags a message for the owner. @param {MailEvent} mail @param {string} title @param {string} why @param {Pb} pb */
const leave = (mail, title, why, pb) => [
  pb.label('Needs you'),
  pb.annotate('warning', title, why),
  pb.notify('Customer message needs you', `${mail.from.name || mail.from.address}: ${mail.subject}`),
  pb.after.put('did:' + mail.id, { what: 'left', at: pb.now }, { ttl: 90 * 86_400 }),
]

/**
 * @param {MailEvent} mail
 * @param {Pb} pb
 * @param {{ force?: boolean }} options
 */
async function answer(mail, pb, options = {}) {
  const settings = pb.settings
  const topics = /** @type {string[]} */ (settings.escalate ?? []).filter(Boolean)
  const topic = escalation(mail, topics)
  if (topic && !options.force) return leave(mail, 'Left for you', `This message mentions “${topic}”, which you asked to handle yourself.`, pb)
  const text = unquoted(mail.text).slice(0, 8000)
  const [hits, memory, thread, history] = await Promise.all([
    pb.can('knowledge') ? pb.knowledge.search(mail.subject + '\n' + text.slice(0, 3000), 8) : [],
    pb.memory.list(),
    pb.mail.thread(mail.threadId),
    pb.can('mail.search') ? pb.mail.search('from:' + mail.from.address, 6) : [],
  ])
  const before = thread.filter((m) => m.id !== mail.id && m.receivedAt <= mail.receivedAt).slice(0, 6).reverse()
  const earlier = history.filter((m) => m.threadId !== mail.threadId).slice(0, 3)
  const excerpts = hits.map((h, i) => `[${i + 1}] (${h.source})\n${h.text}`).join('\n\n')
  const tone = { friendly: 'friendly and warm', concise: 'concise and direct', formal: 'formal and polite' }[String(settings.tone)] ?? 'friendly'
  const facts = [
    settings.about ? 'About the business: ' + settings.about : '',
    settings.instructions ? 'Rules you must follow: ' + settings.instructions : '',
    memory.length ? 'Lessons from the owner’s corrections (follow them):\n' + memory.map((m) => '- ' + m.fact).join('\n') : '',
    'Knowledge excerpts:\n' + (excerpts || '(none)'),
  ].filter(Boolean)
  const result = await pb.ai.json({
    system: [
      `You answer customer email for ${settings.business || 'a business'}. Write in a ${tone} tone, in the language the customer wrote in.`,
      ...facts,
      'How to decide:',
      '- fromCustomer: true when they buy from the business, or ask about what it sells or does. False for friends and family, colleagues, landlords, accountants, suppliers, job applicants, anyone selling something to the business, and anything that looks like a scam. The owner answers those.',
      '- needsReply: false when nobody expects an answer: invoices, receipts, shipping or account notices, newsletters, sales pitches to the business, or a plain thank-you.',
      topics.length
        ? `- topicForOwner: the owner handles these themselves: ${topics.join(', ')}. If any part of the message is about one of them, in any language or wording, name it; wanting to return something counts as a refund. Otherwise null.`
        : '- topicForOwner: null.',
      '- question: what the customer wants to know, as one short question a colleague would understand, without names or personal details.',
      '- intent: a short snake_case label for it, like shipping_question.',
      '- answerable: true only when the excerpts, business description or lessons contain the facts needed to answer every question. Never fill a gap with a guess.',
      '- reply: the email body as plain text, without a subject. Use only facts you were given. Never invent prices, dates, stock, policies, names, links, addresses or promises. When not answerable, the owner finishes the reply: answer the parts you can, and where a fact is missing leave a gap in square brackets that says what goes there, like [can we gift wrap, and the price]. Never use square brackets otherwise.',
      '- Get to the point. Don’t repeat their question back, add advice or caveats, or offer things nobody asked about. Give times the way the facts do; don’t work out dates.',
      '- sources: numbers of the excerpts you used.',
      '- confidence: how sure you are that this reply is right and complete and could be sent without anyone checking it.',
      settings.signOff ? `End the reply with: ${settings.signOff}` : 'End with a short closing, without a made-up name.',
    ].join('\n'),
    prompt: [
      before.length
        ? 'Earlier in this conversation, oldest first:\n' +
          pb.ai.quote('conversation', before.map((m) => `${m.outgoing ? 'Us' : 'Customer'}: ${unquoted(m.text).slice(0, 1500)}`).join('\n---\n'))
        : '',
      earlier.length
        ? 'Other conversations with this customer:\n' +
          pb.ai.quote('history', earlier.map((m) => `${new Date(m.receivedAt).toISOString().slice(0, 10)}: ${m.subject}`).join('\n'))
        : '',
      'The message to answer:\n' + pb.ai.quote('email', `From: ${mail.from.name || ''} <${mail.from.address}>\nSubject: ${mail.subject}\n\n${text}`),
    ]
      .filter(Boolean)
      .join('\n\n'),
    schema: ANSWER,
    maxTokens: 3000,
    temperature: 0.3,
  })
  if ((!result.needsReply || !result.fromCustomer) && !options.force) return []
  if (result.topicForOwner && !options.force)
    return leave(mail, 'Left for you', `This message is about ${result.topicForOwner}, which you asked to handle yourself.`, pb)
  let reply = result.reply.trim()
  if (!reply) return leave(mail, 'No reply drafted', 'The assistant couldn’t write a reply to this one.', pb)
  const intent = result.intent.slice(0, 60) || 'question'
  let confidence = result.confidence
  const used = [...new Set(result.sources.map((/** @type {number} */ n) => hits[n - 1]?.source).filter(Boolean))]
  if ((!result.answerable || GAP.test(reply)) && !options.force) {
    const gap = pb.after.put(
      'gap:' + mail.id,
      { question: result.question.slice(0, 300), from: mail.from.name || mail.from.address, at: mail.receivedAt, messageId: mail.id },
      { ttl: 60 * 86_400 },
    )
    if (!settings.answerAll)
      return [
        pb.label('Needs you'),
        pb.draft(reply, { intent, confidence }),
        pb.annotate('warning', 'This draft needs your facts', `Nothing you’ve taught the app answers this: ${result.question}${GAP.test(reply) ? ' Fill in the parts in [brackets].' : ''}`),
        pb.after.put('did:' + mail.id, { what: 'left', at: pb.now }, { ttl: 90 * 86_400 }),
        gap,
      ]
    // Never sent on its own: it's a draft whatever the mode.
    return [pb.label('Auto-reply'), pb.draft(reply, { intent, confidence }), pb.annotate('info', 'Drafted without a source', `Check this one closely: ${result.question}`), gap]
  }
  // Before anything goes out unseen, a second pass looks for claims the
  // sources don't back up, and for questions the reply doesn't answer.
  if (pb.app.mode === 'autopilot' && !options.force) {
    const check = () => pb.ai.json({
      system:
        [
          'You check a customer service reply before it is sent.',
          '- unsupported: every factual claim in the reply (prices, times, policies, stock, promises, contact details, links) that the facts below do not state. Quote each briefly. Greetings, thanks, sympathy, and restating what the customer said are not claims. A rule stated for one product or service doesn’t support a claim about another.',
          '- asked: every question or request in the customer’s message. what: it, in a few words, as the owner would put it. fact: the words from the facts below that settle it, quoted, or null when nothing there does. Facts about something else, like a different product or a smallest order when they asked for a discount, don’t settle it. A fact that says what we need from them first does. answered: whether the reply tells them that answer, instead of passing over it or answering something else.',
          topics.length
            ? `- ownerTopic: the owner answers these themselves: ${topics.join(', ')}. If any part of the customer’s message is about one of them, in any language or wording, name it. Wanting to return something counts as a refund. Otherwise null.`
            : '- ownerTopic: null.',
          'An empty unsupported list means every claim is backed up.',
        ].join('\n') + '\n\n' + facts.join('\n\n'),
      prompt: 'The customer wrote:\n' + pb.ai.quote('email', text.slice(0, 4000)) + '\n\nThe reply to check:\n' + pb.ai.quote('reply', reply),
      schema: CHECK,
      maxTokens: 1500,
      temperature: 0,
    })
    const first = await check()
    if (first.ownerTopic) return leave(mail, 'Left for you', `This message is about ${first.ownerTopic}, which you asked to handle yourself.`, pb)
    const missedIn = (/** @type {typeof first} */ c) => c.asked.filter((/** @type {{ fact: string | null, answered: boolean }} */ a) => !a.fact || !a.answered).map((/** @type {{ what: string }} */ a) => a.what)
    let { unsupported } = first
    let missed = missedIn(first)
    // Most often it's one sentence too many. Take it out and check again.
    if (unsupported.length && !missed.length) {
      const shorter = await pb.ai.text({
        system:
          'You fix a customer service reply before it is sent. Remove the claims listed as unsupported and change nothing else, except what’s needed for it to read well. Add nothing. Answer with only the email text.',
        prompt: 'Unsupported:\n' + unsupported.map((/** @type {string} */ u) => '- ' + u).join('\n') + '\n\nThe reply:\n' + pb.ai.quote('reply', reply),
        maxTokens: 2000,
        temperature: 0,
      })
      if (shorter.trim()) {
        reply = shorter.trim()
        const again = await check()
        unsupported = again.unsupported
        missed = missedIn(again)
      }
    }
    if (unsupported.length || missed.length) {
      const list = (/** @type {string[]} */ items) => items.slice(0, 5).map((u) => '• ' + u.slice(0, 200)).join('\n')
      if (unsupported.length) pb.log('Not backed by the sources:', unsupported.join(' | '))
      if (missed.length) pb.log('Not answered:', missed.join(' | '))
      return [
        pb.label('Needs you'),
        pb.draft(reply, { intent, confidence }),
        pb.annotate(
          'warning',
          'Check this draft before you send it',
          [
            missed.length ? 'They also want to know, and this doesn’t answer it:\n' + list(missed) : '',
            unsupported.length ? 'These aren’t in what you’ve taught the app:\n' + list(unsupported) : '',
          ]
            .filter(Boolean)
            .join('\n\n'),
        ),
        pb.after.put('did:' + mail.id, { what: 'left', at: pb.now }, { ttl: 90 * 86_400 }),
      ]
    }
  }
  return [
    pb.label('Auto-reply'),
    options.force ? pb.draft(reply, { intent, confidence }) : pb.reply(reply, { intent, confidence }),
    pb.annotate(
      'info',
      'Business Auto-reply wrote a reply',
      `${used.length ? 'Based on: ' + used.join(', ') + '. ' : settings.about ? 'Based on your business description. ' : ''}Confidence ${Math.round(confidence * 100)}%.`,
    ),
    pb.after.put('did:' + mail.id, { what: 'answered', at: pb.now }, { ttl: 90 * 86_400 }),
  ]
}

export default {
  manifest,

  /** @param {MailEvent} mail @param {Pb} pb */
  async onMail(mail, pb) {
    if (skipReason(mail)) return []
    return answer(mail, pb)
  },

  /** @param {{ id: string, mail: MailEvent | null, args: Record<string, unknown> }} command @param {Pb} pb */
  async onCommand(command, pb) {
    if (command.id === 'dismiss') {
      await pb.storage.delete('gap:' + command.args.id)
      return []
    }
    if (command.id !== 'draft-now' || !command.mail) return []
    return [...(await answer(command.mail, pb, { force: true })), pb.card({ title: 'Draft created', body: 'Find it in Drafts, ready to edit and send.', tone: 'success' })]
  },

  /** @param {Pb} pb */
  async onHome(pb) {
    if (!pb.can('storage')) return []
    const since = pb.now - 30 * 86_400_000
    const did = (await pb.storage.list('did:', 1000)).map((d) => /** @type {{ what: string, at: number }} */ (d.value)).filter((d) => d.at > since)
    const gaps = (await pb.storage.list('gap:', 200))
      .map(({ key, value }) => ({ id: key.slice(4), .../** @type {{ question: string, from: string, at: number, messageId: string }} */ (value) }))
      .sort((a, b) => b.at - a.at)
    const answered = did.filter((d) => d.what === 'answered').length
    return [
      pb.card({
        title: 'Last 30 days',
        tone: 'info',
        stats: [
          { label: 'Replies written', value: String(answered) },
          { label: 'Left for you', value: String(did.length - answered) },
        ],
      }),
      pb.card({
        title: 'Questions it couldn’t answer',
        body: gaps.length ? 'Add the answer under Knowledge, or as a lesson under Memory, and it answers the next one.' : undefined,
        tone: gaps.length ? 'warning' : 'success',
        table: {
          columns: [
            { key: 'question', label: 'Question' },
            { key: 'from', label: 'Asked by' },
            { key: 'day', label: 'When', align: 'end' },
          ],
          rows: gaps.slice(0, 50).map((g) => ({
            cells: { question: g.question, from: g.from, day: pb.local(g.at).date },
            messageId: g.messageId,
            actions: [{ label: 'Dismiss', command: 'dismiss', args: { id: g.id } }],
          })),
          empty: 'None. It had what it needed for every question so far.',
        },
      }),
    ]
  },

  /** @param {MailEvent} mail @param {Pb} pb */
  async onPanel(mail, pb) {
    const reason = skipReason(mail)
    if (reason) return []
    const topic = escalation(mail, /** @type {string[]} */ (pb.settings.escalate ?? []))
    const hits = pb.can('knowledge') ? (await pb.knowledge.search(mail.subject + '\n' + unquoted(mail.text).slice(0, 2000), 3)).filter((h) => h.score > 0) : []
    if (!topic && !hits.length)
      return pb.card({
        title: 'No matching knowledge',
        quiet: true,
        body: pb.settings.about
          ? 'Replies to this use your business description. Add your website or documents under Knowledge for fuller answers.'
          : 'Add your website or documents under Knowledge so replies can answer this.',
        tone: 'info',
      })
    return pb.card({
      title: topic ? `Mentions “${topic}”` : 'Related to what you’ve taught it',
      tone: topic ? 'warning' : 'info',
      quiet: !topic,
      fields: hits.map((h) => ({ label: h.source, value: h.text.slice(0, 160) + (h.text.length > 160 ? '…' : '') })),
    })
  },
}
