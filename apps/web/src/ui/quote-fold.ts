/**
 * Folds the quoted history at the end of a reply behind a "•••" button, as
 * Gmail does. It works on the sanitized HTML before the reader's frame shows
 * it, and only marks nodes (nothing moves, so the mail's own CSS still
 * applies). The toggle is a <details>; the frame's stylesheet hides marked
 * nodes while it's closed.
 *
 * It folds only what is safely history: a quote at the very end, after text
 * of the message's own. Answers written between or below quoted parts stay
 * in view, and so do forwards and messages that are nothing but a quote.
 */

/** Marks a folded node. */
export const FOLDED = 'data-pb-folded'
/** Marks the toggle, a <details>; its <summary> has `data-pb-fold`. */
export const FOLD_BAR = 'data-pb-fold-bar'

/** Containers mail apps put a reply's quoted original in. */
const QUOTE =
  '.gmail_quote, .yahoo_quoted, .protonmail_quote, .pb_text_quote, blockquote'
/** An attribution line: "On …, Name <email> wrote:" and its translations. */
const WROTE =
  /(?:wrote|writes|a écrit|schrieb|escribió|ha scritto|escreveu|schreef|skrev|kirjoitti|napisał|написал|написала|yazdı|写道|寫道|のメッセージ|님이 작성)\s*:?\s*$/i
const FORWARD =
  /-{3,}\s*(?:Forwarded message|Original Message)|^\s*Begin forwarded message/i
const FORWARD_SUBJECT = /^\s*(?:fwd?|fw)\s*:/i

const TEXT_NODE = 3
const ELEMENT_NODE = 1

function meaningful(node: Node): boolean {
  if (node.nodeType === TEXT_NODE) return !!node.textContent?.trim()
  if (node.nodeType !== ELEMENT_NODE) return false
  const el = node as Element
  if (el.tagName === 'STYLE') return false
  return (
    !!el.textContent?.trim() ||
    el.tagName === 'IMG' ||
    !!el.querySelector('img, table, hr')
  )
}

const isQuote = (node: Node) =>
  node.nodeType === ELEMENT_NODE && (node as Element).matches(QUOTE)

/** Where the quoted history starts, and whether everything after it at that level belongs to it. */
function quoteStart(
  body: HTMLElement,
): { start: Element; rest: boolean } | null {
  const gmail = body.querySelector('div.gmail_quote_container, div.gmail_quote')
  if (gmail) {
    const head = (
      gmail.firstElementChild?.textContent ??
      gmail.textContent ??
      ''
    ).slice(0, 300)
    return FORWARD.test(head) ? null : { start: gmail, rest: false }
  }
  const container = body.querySelector(
    '.yahoo_quoted, .protonmail_quote, .pb_text_quote',
  )
  if (container) return { start: container, rest: false }
  // Outlook on the web: an <hr>, then the From/Sent/To/Subject header, then the original.
  const outlook = body.querySelector('#divRplyFwdMsg')
  if (outlook) {
    if (FORWARD.test((outlook.textContent ?? '').slice(0, 300))) return null
    const before = outlook.previousElementSibling
    return { start: before?.tagName === 'HR' ? before : outlook, rest: true }
  }
  // Outlook on Windows: a header box with a top border, then the original.
  const desktop = [...body.querySelectorAll('div[style*="border-top"]')].find(
    (d) => {
      const text = (d.textContent ?? '').trim().slice(0, 500)
      return /^From:/.test(text) && /\bSent:/.test(text)
    },
  )
  if (desktop) return { start: desktop, rest: true }
  const quote =
    body.querySelector('blockquote[type="cite"]') ??
    body.querySelector('blockquote')
  if (!quote) return null
  let start: Element = quote
  // Take the attribution line above it along.
  const prev = quote.previousElementSibling
  const line = prev?.textContent?.trim() ?? ''
  if (prev && line.length < 400 && WROTE.test(line)) start = prev
  return { start, rest: false }
}

/**
 * The message's HTML with its trailing quote folded, or null when there's
 * nothing to fold. Needs a DOMParser (the browser's, or jsdom's in tests).
 */
export function foldQuote(html: string, subject = ''): string | null {
  if (FORWARD_SUBJECT.test(subject) || !/<(?:blockquote|div)\b/i.test(html))
    return null
  // An explicit <body> keeps leading <style> elements in the body.
  const doc = new DOMParser().parseFromString(
    '<!doctype html><html><head></head><body>' + html,
    'text/html',
  )
  const body = doc.body
  const found = quoteStart(body)
  if (!found) return null
  const { start, rest } = found
  const parent = start.parentElement
  if (
    !parent ||
    /^(?:TABLE|TBODY|THEAD|TFOOT|TR|UL|OL|DL)$/.test(parent.tagName)
  )
    return null

  // Something of the message's own has to come first.
  let own = false
  for (let n: Node | null = start; n && n !== body && !own; n = n.parentNode)
    for (let s = n.previousSibling; s && !own; s = s.previousSibling)
      own = meaningful(s)
  if (!own) return null

  // Everything after it has to be quote too (or blank).
  const fold: Node[] = [start]
  for (let s = start.nextSibling; s; s = s.nextSibling) {
    if (!rest && meaningful(s) && !isQuote(s)) return null
    fold.push(s)
  }
  for (let n: Node | null = parent; n && n !== body; n = n.parentNode)
    for (let s = n.nextSibling; s; s = s.nextSibling) {
      if (meaningful(s) && !isQuote(s)) return null
      fold.push(s)
    }

  for (const node of fold) {
    if (node.nodeType === ELEMENT_NODE)
      (node as Element).setAttribute(FOLDED, '')
    else if (node.nodeType === TEXT_NODE && node.textContent?.trim()) {
      const span = doc.createElement('span')
      span.setAttribute(FOLDED, '')
      node.parentNode!.replaceChild(span, node)
      span.appendChild(node)
    }
  }
  // A native <details>: it opens and closes without scripts, which the
  // reader's frame doesn't run (and Safari won't run the app's for it).
  const bar = doc.createElement('details')
  bar.setAttribute(FOLD_BAR, '')
  const summary = doc.createElement('summary')
  summary.setAttribute('data-pb-fold', '')
  summary.setAttribute('aria-label', 'Quoted text')
  summary.title = 'Show or hide quoted text'
  summary.textContent = '•••'
  bar.appendChild(summary)
  parent.insertBefore(bar, start)
  return body.innerHTML
}

/** The frame's rules for folded quotes and the toggle, in the reader's colours. */
export const foldStyles = (p: { muted: string; rule: string }) => `
body:has([${FOLD_BAR}]:not([open])) [${FOLDED}]{display:none!important}
[${FOLD_BAR}]{display:block!important;margin:10px 0 4px!important;padding:0!important;border:0!important}
[data-pb-fold]{all:unset;box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;height:16px;min-width:28px;padding:0 6px 3px;border-radius:8px;background:${p.rule};color:${p.muted};font:700 13px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;letter-spacing:1px;cursor:pointer}
[data-pb-fold]::-webkit-details-marker{display:none}
[data-pb-fold]::marker{content:''}
[data-pb-fold]:hover{filter:brightness(0.92)}
[data-pb-fold]:focus-visible{outline:2px solid ${p.muted};outline-offset:2px}
`
