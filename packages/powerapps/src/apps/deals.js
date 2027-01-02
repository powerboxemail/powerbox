// @ts-check
/** @typedef {import('../types').MailEvent} MailEvent */
/** @typedef {ReturnType<typeof import('../runtime/core.js').createPb>} Pb */

/** @type {import('../types').Manifest} */
export const manifest = {
  id: 'deals',
  name: 'Deals',
  description:
    'A board for work you might win. Add a message to it, move it from stage to stage, and see which conversations have gone quiet and what they’re worth.',
  icon: 'briefcase',
  version: '1.0.0',
  events: ['mail.received', 'mail.sent', 'schedule', 'command', 'panel', 'home', 'widget'],
  permissions: ['storage'],
  schedule: { every: 720 },
  commands: [
    { id: 'track', label: 'Add to my deals', context: 'message' },
    { id: 'add', label: 'Add', context: 'card' },
    { id: 'move', label: 'Move', context: 'card' },
    { id: 'edit', label: 'Save', context: 'card' },
    { id: 'remove', label: 'Remove', context: 'card' },
  ],
  chips: true,
  widgets: [
    { id: 'pipeline', title: 'Open deals', size: 'wide' },
    { id: 'quiet', title: 'Deals gone quiet' },
  ],
  settings: [
    { key: 'stages', label: 'Stages', type: 'list', description: 'In order, up to six. Won and Lost come after them.', default: ['New', 'Talking', 'Quote sent'] },
    { key: 'quiet', label: 'Quiet after this many days without mail', type: 'number', default: 7 },
    { key: 'currency', label: 'Currency', type: 'text', default: 'EUR' },
  ],
}

/** `last` is when either side wrote last. @typedef {{ title: string, who: string, amount: number | null, stage: string, at: number, last: number, closed?: number | null, messageId?: string, threadId?: string }} Deal */
/** @typedef {Deal & { id: string }} Listed */

const WON = 'Won'
const LOST = 'Lost'
const DAY = 86_400_000
const MOST = 500
/** How long a finished deal stays on the board. */
const SHOWN_FOR = 30 * DAY

/** @param {Pb} pb */
const stages = (pb) => {
  const own = /** @type {unknown[]} */ (Array.isArray(pb.settings.stages) ? pb.settings.stages : [])
  const names = [...new Set(own.map((s) => String(s).trim().slice(0, 30)).filter((s) => s && s !== WON && s !== LOST))].slice(0, 6)
  return names.length ? names : ['Open']
}

/** Newest first. @param {Pb} pb @returns {Promise<Listed[]>} */
const deals = async (pb) => {
  const names = stages(pb)
  return (await pb.storage.list('d:', 5000))
    .map(({ key, value }) => ({ id: key.slice(2), .../** @type {Deal} */ (value) }))
    // A stage that was renamed leaves its deals at the start, not nowhere.
    .map((d) => (d.closed || names.includes(d.stage) ? d : { ...d, stage: names[0] }))
    .sort((a, b) => b.last - a.last)
}

/** @param {Listed} d @param {Pb} pb */
const quiet = (d, pb) => !d.closed && pb.now - d.last > Math.max(1, Number(pb.settings.quiet) || 7) * DAY

/** @param {number} n @param {Pb} pb */
const money = (n, pb) => `${n.toLocaleString('en-US', { maximumFractionDigits: 2 })} ${String(pb.settings.currency || 'EUR').slice(0, 5)}`
/** @param {Listed[]} all */
const total = (all) => all.reduce((sum, d) => sum + (d.amount ?? 0), 0)
/** @param {number} n */
const count = (n) => (n === 1 ? '1 deal' : `${n} deals`)

/** What was typed as an amount, or null for none. @param {unknown} v */
export const amountOf = (v) => {
  if (v === '' || v === null || v === undefined) return null
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 ? Math.min(Math.round(n * 100) / 100, 1e12) : null
}

/** @param {string} subject */
const topic = (subject) => subject.replace(/^((re|fwd?|aw|wg|sv|tr)\s*:\s*)+/i, '').trim() || '(No subject)'

/** @param {Listed} d @param {Pb} pb */
const chip = (d, pb) => (d.messageId ? [pb.chip(d.stage === LOST ? '' : d.stage, { messageId: d.messageId, tone: d.stage === WON ? 'success' : 'info' })] : [])

const STYLE = `
.add{display:grid;grid-template-columns:2fr 1.4fr 1fr auto;gap:8px;margin-bottom:16px}
.board{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(200px,1fr);gap:10px;overflow-x:auto;padding:3px;margin:-3px}
.col{display:grid;grid-template-columns:minmax(0,1fr);align-content:start;gap:8px;padding:10px;border-radius:14px;background:var(--surface-2)}
.col header{display:flex;justify-content:space-between;gap:8px;padding:0 2px 2px;font-size:.93em}
.col header span{color:var(--text-3);font-variant-numeric:tabular-nums}
.deal{display:grid;grid-template-columns:minmax(0,1fr);gap:6px;padding:10px 12px;border:1px solid var(--border);border-radius:12px;background:var(--surface)}
.deal h3 a{color:inherit;text-decoration:none}
.deal h3 a:not([data-gone]):hover{text-decoration:underline}
.line{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px}
.line b{font-variant-numeric:tabular-nums}
.deal select{width:100%}
.edit summary{color:var(--text-3);font-size:.88em}
.edit form{display:flex;gap:6px;margin:8px 0 6px}
.edit input{flex:1}
.none{padding:6px 2px;color:var(--text-3);font-size:.93em}
@media (max-width:640px){
  .add{grid-template-columns:1fr 1fr auto}.add input:first-child{grid-column:1/-1}
  .board{grid-auto-flow:row;grid-auto-columns:auto}
}`

/** @param {Listed} d @param {string[]} names @param {Pb} pb */
const dealCard = (d, names, pb) => pb.html`<article class="deal">
  <h3>${d.messageId ? pb.html`<a data-message="${d.messageId}">${d.title}</a>` : d.title}</h3>
  ${d.who && pb.html`<small>${d.who}</small>`}
  ${(d.amount !== null || quiet(d, pb)) && pb.html`<div class="line">
    ${d.amount !== null && pb.html`<b>${money(d.amount, pb)}</b>`}
    ${quiet(d, pb) && pb.html`<span class="tag" data-tone="warning">Quiet since <time>${pb.local(d.last).date}</time></span>`}
  </div>`}
  <select name="stage" aria-label="Stage of ${d.title}" data-command="move" data-args="${{ id: d.id }}">
    ${[...names, WON, LOST].map((s) => (s === d.stage ? pb.html`<option selected>${s}</option>` : pb.html`<option>${s}</option>`))}
  </select>
  <details class="edit"><summary aria-label="Edit ${d.title}">Edit</summary>
    <form>
      <input name="amount" type="number" min="0" step="any" value="${d.amount ?? ''}" placeholder="Worth" aria-label="What ${d.title} is worth">
      <button data-command="edit" data-args="${{ id: d.id }}">Save</button>
    </form>
    <button class="ghost danger" data-command="remove" data-args="${{ id: d.id }}" data-confirm="Take “${d.title}” off your board? The messages stay.">Remove</button>
  </details>
</article>`

/** @param {string} name @param {Listed[]} all @param {string[]} names @param {Pb} pb */
const column = (name, all, names, pb) => pb.html`<section class="col">
  <header><h3>${name}</h3><span>${all.length}${total(all) > 0 && ' · ' + money(total(all), pb)}</span></header>
  ${all.slice(0, 50).map((d) => dealCard(d, names, pb))}
  ${!all.length && pb.html`<p class="none">Nothing here.</p>`}
  ${all.length > 50 && pb.html`<p class="none">And ${all.length - 50} more.</p>`}
</section>`

/** @param {Listed[]} all @param {Pb} pb */
const badge = (all, pb) => pb.badge(all.filter((d) => quiet(d, pb)).length, 'warning')

/** Someone wrote in a conversation that's on the board. @param {MailEvent} mail @param {Pb} pb */
async function heard(mail, pb) {
  const id = await pb.storage.get('t:' + mail.threadId)
  const deal = /** @type {Deal | null} */ (id && (await pb.storage.get('d:' + id)))
  if (!deal || mail.receivedAt <= deal.last) return []
  const all = (await deals(pb)).map((d) => (d.id === id ? { ...d, last: mail.receivedAt } : d))
  return [badge(all, pb), pb.after.put('d:' + id, { ...deal, last: mail.receivedAt })]
}

export default {
  manifest,
  onMail: heard,
  onSent: heard,

  /** @param {Pb} pb */
  async onSchedule(pb) {
    return badge(await deals(pb), pb)
  },

  /** @param {{ id: string, mail: MailEvent | null, args: Record<string, unknown> }} command @param {Pb} pb */
  async onCommand({ id, mail, args }, pb) {
    const all = await deals(pb)
    const names = stages(pb)
    if (id === 'track' || id === 'add') {
      if (id === 'track' && !mail) return []
      if (mail && (await pb.storage.get('t:' + mail.threadId))) return pb.card({ title: 'It’s already on your board' })
      const title = (mail ? topic(mail.subject) : String(args.title ?? '').trim()).slice(0, 200)
      if (!title) return []
      if (all.length >= MOST) return pb.card({ title: `The board is full at ${MOST}`, body: 'Remove some old deals first.', tone: 'warning' })
      /** @type {Listed} */
      const deal = {
        id: pb.now.toString(36) + crypto.randomUUID().slice(0, 8),
        title,
        who: (mail ? (mail.outgoing ? mail.to[0] : mail.from.name || mail.from.address) || '' : String(args.who ?? '').trim()).slice(0, 120),
        amount: mail ? null : amountOf(args.amount),
        stage: names[0],
        at: pb.now,
        last: mail ? mail.receivedAt : pb.now,
        ...(mail ? { messageId: mail.id, threadId: mail.threadId } : {}),
      }
      const { id: key, ...value } = deal
      await pb.storage.put('d:' + key, value)
      if (mail) await pb.storage.put('t:' + mail.threadId, key)
      return [badge([...all, deal], pb), ...chip(deal, pb), ...(mail ? [pb.card({ title: 'Added to your deals', tone: /** @type {const} */ ('success') })] : [])]
    }
    const deal = all.find((d) => d.id === args.id)
    if (!deal) return []
    const { id: key, ...value } = deal
    if (id === 'remove') {
      await pb.storage.delete('d:' + key)
      if (deal.threadId) await pb.storage.delete('t:' + deal.threadId)
      return [badge(all.filter((d) => d !== deal), pb), ...(deal.messageId ? [pb.chip('', { messageId: deal.messageId })] : [])]
    }
    const stage = String(args.stage ?? '')
    if (id === 'move' && ![...names, WON, LOST].includes(stage)) return []
    /** @type {Listed} */
    const next = { ...deal, ...(id === 'move' ? { stage, closed: stage === WON || stage === LOST ? pb.now : null } : { amount: amountOf(args.amount) }) }
    await pb.storage.put('d:' + key, { ...value, stage: next.stage, closed: next.closed, amount: next.amount })
    return [badge(all.map((d) => (d === deal ? next : d)), pb), ...(id === 'move' ? chip(next, pb) : [])]
  },

  /** @param {MailEvent} mail @param {Pb} pb */
  async onPanel(mail, pb) {
    const id = await pb.storage.get('t:' + mail.threadId)
    const deal = id ? (await deals(pb)).find((d) => d.id === id) : undefined
    if (!deal) return []
    const steps = [...stages(pb), WON, LOST]
    return pb.card({
      title: deal.amount === null ? deal.stage : `${deal.stage}, ${money(deal.amount, pb)}`,
      quiet: !!deal.closed,
      view: pb.html`<style>
        .steps{display:flex;flex-wrap:wrap;gap:6px}
        .steps button[aria-pressed=true]{border-color:transparent;background:var(--accent-soft);color:var(--accent-text)}
      </style>
      <div class="steps" role="group" aria-label="Stage">${steps.map(
        (s) => pb.html`<button aria-pressed="${String(s === deal.stage)}" data-command="move" data-args="${{ id: deal.id, stage: s }}">${s}</button>`,
      )}</div>`,
    })
  },

  /** @param {Pb} pb */
  async onHome(pb) {
    const all = await deals(pb)
    const names = stages(pb)
    const won = all.filter((d) => d.stage === WON && Number(d.closed) > pb.now - SHOWN_FOR)
    const lost = all.filter((d) => d.stage === LOST).sort((a, b) => Number(b.closed) - Number(a.closed))
    const live = all.filter((d) => !d.closed)
    return [
      badge(all, pb),
      pb.card({
        title: 'Board',
        stats: [
          { label: 'Open', value: total(live) ? money(total(live), pb) : count(live.length), hint: total(live) ? count(live.length) : undefined },
          { label: 'Won in 30 days', value: total(won) ? money(total(won), pb) : count(won.length), hint: total(won) ? count(won.length) : undefined },
          { label: 'Gone quiet', value: String(live.filter((d) => quiet(d, pb)).length) },
        ],
        view: pb.html`<style>${STYLE}</style>
          <form class="add">
            <input name="title" required maxlength="200" placeholder="New deal…" aria-label="New deal">
            <input name="who" maxlength="120" placeholder="With" aria-label="Who it’s with">
            <input name="amount" type="number" min="0" step="any" placeholder="Worth" aria-label="What it’s worth">
            <button data-command="add">Add</button>
          </form>
          <div class="board">
            ${names.map((s) => column(s, live.filter((d) => d.stage === s), names, pb))}
            ${column(WON, won, names, pb)}
          </div>`,
      }),
      ...(lost.length
        ? [
            pb.card({
              title: LOST,
              list: {
                items: lost.slice(0, 100).map((d) => ({
                  title: d.title,
                  detail: d.who + (d.amount === null ? '' : (d.who ? ' · ' : '') + money(d.amount, pb)),
                  messageId: d.messageId,
                  actions: [{ label: 'Reopen', command: 'move', args: { id: d.id, stage: names[0] } }],
                })),
              },
            }),
          ]
        : []),
    ]
  },

  /** @param {{ id: string }} widget @param {Pb} pb */
  async onWidget({ id }, pb) {
    const live = (await deals(pb)).filter((d) => !d.closed)
    if (id === 'quiet')
      return pb.card({
        title: 'Deals gone quiet',
        list: {
          items: live
            .filter((d) => quiet(d, pb))
            .reverse()
            .map((d) => ({ title: d.title, detail: `${d.who ? d.who + ' · ' : ''}since ${pb.local(d.last).date}`, messageId: d.messageId })),
          empty: 'Nobody has gone quiet.',
        },
      })
    if (!live.length) return pb.card({ title: 'Open deals', body: 'Nothing yet. Open a message and choose “Add to my deals”.' })
    const rows = stages(pb).map((name) => ({ name, all: live.filter((d) => d.stage === name) }))
    // By worth once there are amounts; until then, by how many.
    const by = total(live) ? total : (/** @type {Listed[]} */ l) => l.length
    const most = Math.max(...rows.map((r) => by(r.all)))
    return pb.card({
      title: 'Open deals',
      view: pb.html`<style>
        .total{font-size:1.5em;font-weight:700;letter-spacing:-.01em}
        .rows{display:grid;gap:10px;margin-top:12px}
        .rows li>div{display:flex;justify-content:space-between;gap:8px;margin-bottom:4px}
        .rows span{color:var(--text-3);font-variant-numeric:tabular-nums}
        .track{height:8px;border-radius:4px;background:var(--surface-2)}
        .track i{display:block;height:100%;border-radius:4px;background:var(--accent)}
      </style>
      <p class="total">${total(live) ? money(total(live), pb) : count(live.length)}</p>
      <ul class="rows">${rows.map(
        ({ name, all }) => pb.html`<li>
          <div><b>${name}</b><span>${total(all) > 0 && money(total(all), pb) + ' · '}${count(all.length)}</span></div>
          <div class="track" aria-hidden="true">${by(all) > 0 && pb.html`<i style="width:${Math.max(2, Math.round((by(all) / most) * 100))}%"></i>`}</div>
        </li>`,
      )}</ul>`,
    })
  },
}
