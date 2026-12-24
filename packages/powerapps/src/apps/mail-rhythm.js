// @ts-check
/** @typedef {import('../types').MailEvent} MailEvent */
/** @typedef {ReturnType<typeof import('../runtime/core.js').createPb>} Pb */

/** @type {import('../types').Manifest} */
export const manifest = {
  id: 'mail-rhythm',
  name: 'Mail Rhythm',
  description: 'Shows when your mail comes in, hour by hour over the past four weeks, and when it’s quiet enough to get something done.',
  icon: 'chart',
  version: '1.0.0',
  events: ['mail.received', 'home', 'widget'],
  permissions: ['storage'],
  past: true,
  widgets: [{ id: 'week', title: 'When mail comes in' }],
  settings: [
    { key: 'from', label: 'Your day starts at', type: 'hour', default: 9 },
    { key: 'to', label: 'Your day ends at', type: 'hour', default: 17 },
  ],
}

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const DAY = 86_400_000
const KEEP = 28 * DAY
/** Below this, a pattern is a coincidence. */
const ENOUGH = 30
/** The most one list returns. */
const AT_ONCE = 5000

/** @param {number} h */
const hour = (h) => `${String(h % 24).padStart(2, '0')}:00`
/** @param {number} n */
const messages = (n) => (n === 1 ? '1 message' : `${n.toLocaleString('en-US')} messages`)

/**
 * How many messages came in each hour of the week: seven days from Monday,
 * 24 hours each. Keys are `m:<date>:<weekday>:<hour>:<message>`.
 * @param {{ key: string }[]} rows
 */
export function week(rows) {
  const counts = DAYS.map(() => /** @type {number[]} */ (Array(24).fill(0)))
  for (const { key } of rows) {
    const [, , day, h] = key.split(':')
    if (counts[+day]?.[+h] !== undefined) counts[+day][+h]++
  }
  return counts
}

/**
 * The two hours of a working day with the least mail; the earliest when
 * several are as quiet. Null when the day is shorter than that.
 * @param {number[][]} counts @param {number} from @param {number} to
 */
export function calm(counts, from, to) {
  /** @type {{ day: number, hour: number, n: number } | null} */
  let best = null
  for (let day = 0; day < 5; day++)
    for (let h = from; h + 2 <= to; h++) {
      const n = counts[day][h] + counts[day][h + 1]
      if (!best || n < best.n) best = { day, hour: h, n }
    }
  return best
}

/** @param {Pb} pb */
async function counted(pb) {
  const all = await pb.storage.list('m:', AT_ONCE)
  if (all.length < AT_ONCE) return all
  // More than one list holds, so a day at a time.
  const days = Array.from({ length: KEEP / DAY + 1 }, (_, i) => pb.local(pb.now - KEEP + i * DAY).date)
  return (await Promise.all(days.map((date) => pb.storage.list(`m:${date}:`, AT_ONCE)))).flat()
}

const STYLE = `
.heat{table-layout:fixed;border-collapse:separate;border-spacing:2px}
.heat th{padding:0;font-size:11px;font-weight:500;text-align:start;white-space:nowrap;overflow:visible}
.heat .day{width:34px}
.heat td{height:var(--cell);padding:0;border-radius:4px;background:var(--surface-2)}
.key{display:flex;align-items:center;justify-content:flex-end;gap:3px;margin-top:8px;color:var(--text-3);font-size:11px}
.key i{width:12px;height:12px;border-radius:3px;background:var(--surface-2)}
.key span{margin:0 4px}
${[14, 32, 52, 75, 100].map((p, i) => `.heat .l${i + 1},.key .l${i + 1}{background:color-mix(in oklab,var(--accent) ${p}%,var(--surface))}`).join('\n')}`

/** One hue, from pale to full. @param {number} n @param {number} most */
const level = (n, most) => (n ? 'l' + Math.max(1, Math.ceil((n / most) * 5)) : 'l0')

/**
 * The week as a grid, `step` hours to a square.
 * @param {number[][]} counts @param {number} step @param {Pb} pb
 */
function heat(counts, step, pb) {
  const starts = Array.from({ length: 24 / step }, (_, i) => i * step)
  const grid = counts.map((day) => starts.map((s) => day.slice(s, s + step).reduce((a, b) => a + b, 0)))
  const most = Math.max(...grid.flat(), 1)
  // A label every three hours in the big one, every six in the small one.
  const every = step === 1 ? 3 : 2
  return pb.html`<style>${STYLE}</style>
  <table class="heat" style="--cell:${step === 1 ? 26 : 20}px">
    <thead><tr><th class="day"><span class="sr-only">Day</span></th>${starts.map((s, i) => pb.html`<th scope="col">${i % every ? pb.html`<span class="sr-only">${hour(s)}</span>` : hour(s).slice(0, 2)}</th>`)}</tr></thead>
    <tbody>${grid.map(
      (row, d) => pb.html`<tr><th scope="row">${DAYS[d]}</th>${row.map(
        (n, i) => pb.html`<td class="${level(n, most)}" title="${DAYS[d]} ${hour(starts[i])} to ${hour(starts[i] + step)}: ${messages(n)}"><span class="sr-only">${n}</span></td>`,
      )}</tr>`,
    )}</tbody>
  </table>
  <p class="key" aria-hidden="true"><span>Less</span>${[0, 1, 2, 3, 4, 5].map((l) => pb.html`<i class="l${l}"></i>`)}<span>More</span></p>`
}

export default {
  manifest,

  /** @param {MailEvent} mail @param {Pb} pb */
  async onMail(mail, pb) {
    const left = mail.receivedAt + KEEP - pb.now
    if (mail.outgoing || mail.signals.fromApp || left < 60_000) return []
    const at = pb.local(mail.receivedAt)
    // One key for each message, so counting it twice changes nothing.
    return pb.after.put(`m:${at.date}:${(at.weekday + 6) % 7}:${at.hour}:${mail.id}`, 1, { ttl: Math.ceil(left / 1000) })
  },

  /** @param {Pb} pb */
  async onHome(pb) {
    const rows = await counted(pb)
    if (!rows.length)
      return pb.card({ title: 'When mail comes in', body: 'Nothing to show yet. It fills up as mail arrives, or right away if you run it on mail you already have, under Settings.' })
    const counts = week(rows)
    const flat = counts.flat()
    const top = flat.indexOf(Math.max(...flat))
    const first = Date.parse(rows[0].key.split(':')[1])
    const days = Math.min(28, Math.max(1, Math.round((Date.parse(pb.local().date) - first) / DAY) + 1))
    const from = Number(pb.settings.from ?? 9)
    const to = Number(pb.settings.to ?? 17)
    const best = rows.length >= ENOUGH ? calm(counts, from, to) : null
    return pb.card({
      title: 'When mail comes in',
      stats: [
        { label: 'A day', value: String(Math.round((rows.length / days) * 10) / 10), hint: `${messages(rows.length)} in ${days === 1 ? '1 day' : days + ' days'}` },
        { label: 'Busiest', value: `${DAYS[Math.floor(top / 24)]} ${hour(top % 24)}` },
        ...(best ? [{ label: 'Best time to focus', value: `${DAYS[best.day]} ${hour(best.hour)}`, hint: best.n ? `${messages(best.n)} in two hours` : 'No mail for two hours' }] : []),
      ],
      view: heat(counts, 1, pb),
    })
  },

  /** @param {{ id: string }} _widget @param {Pb} pb */
  async onWidget(_widget, pb) {
    const rows = await counted(pb)
    if (!rows.length) return pb.card({ title: 'When mail comes in', body: 'Nothing to show yet. It fills up as mail arrives.' })
    return pb.card({ title: 'When mail comes in', view: heat(week(rows), 3, pb) })
  },
}
