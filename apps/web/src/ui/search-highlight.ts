/**
 * Marks what a search found inside an open message.
 *
 * Follows the search itself (server/search.ts): words match from their start,
 * in any case and with or without accents, "quoted phrases" match exactly,
 * and left-out words and filters mark nothing.
 */

/** Operators that filter, or that look somewhere other than the body. */
const FILTERS =
  /^(?:from|to|subject|assigned|label|has|is|after|before|newer_than|older_than|in)$/
const LETTER = '[\\p{L}\\p{N}]'
const words = (text: string) => text.match(/[\p{L}\p{N}]+/gu) ?? []

/** One character without case or accents, and still one character long. */
function plain(char: string) {
  const folded = char.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  return folded.length === char.length ? folded : char
}
const fold = (text: string) => text.replace(/[^\x00-\x40\x5b-\x7f]/gu, plain)

/** A pattern for the body words a query looks for, or null when there are none. */
export function searchPattern(query: string): RegExp | null {
  const found = new Set<string>()
  const add = (text: string, exact: boolean) => {
    const parts = words(fold(text.normalize('NFC')))
    if (parts.length)
      found.add(
        parts.join(`[^\\p{L}\\p{N}]+`) +
          (exact ? `(?!${LETTER})` : `${LETTER}*`),
      )
  }
  const terms = /(-?)(?:([a-z_]+):)?(?:"([^"]*)"?|(\S+))/gi
  for (const [, not, op, phrase, word] of query.slice(0, 500).matchAll(terms)) {
    const name = op?.toLowerCase()
    if (not || (name && FILTERS.test(name))) continue
    if (phrase !== undefined) add(phrase, true)
    else add(name && name !== 'body' ? `${name}:${word}` : word!, false)
  }
  if (!found.size) return null
  // Longest first, so a phrase wins over a word it starts with.
  const any = [...found].sort((a, b) => b.length - a.length).join('|')
  return new RegExp(`(?<!${LETTER})(?:${any})`, 'gu')
}

/** Elements that don't separate the words around them. */
const INLINE =
  /^(?:A|ABBR|ACRONYM|B|BDI|BDO|BIG|CITE|CODE|DEL|DFN|EM|FONT|I|INS|KBD|LABEL|MARK|Q|S|SAMP|SMALL|SPAN|STRIKE|STRONG|SUB|SUP|TIME|TT|U|VAR|WBR)$/
const LIMIT = 2000

/** Where a pattern matches in an element's text, also across its markup. */
export function findRanges(
  root: Element,
  pattern: RegExp,
  /** Elements to pass over. */
  skip = 'style',
): Range[] {
  const nodes: { node: Text; at: number }[] = []
  let text = ''
  const read = (parent: Node) => {
    for (const node of parent.childNodes) {
      if (node.nodeType === 3) {
        nodes.push({ node: node as Text, at: text.length })
        text += (node as Text).data
      } else if (node.nodeType === 1 && !(node as Element).matches(skip)) {
        const apart = !INLINE.test((node as Element).tagName)
        if (apart) text += '\n'
        read(node)
        if (apart) text += '\n'
      }
    }
  }
  read(root)
  const ranges: Range[] = []
  let i = 0
  for (const match of fold(text).matchAll(pattern)) {
    if (ranges.length >= LIMIT) break
    const end = match.index + match[0].length
    while (i + 1 < nodes.length && nodes[i + 1]!.at <= match.index) i++
    let last = i
    while (last + 1 < nodes.length && nodes[last + 1]!.at < end) last++
    const range = root.ownerDocument.createRange()
    range.setStart(nodes[i]!.node, match.index - nodes[i]!.at)
    range.setEnd(nodes[last]!.node, end - nodes[last]!.at)
    ranges.push(range)
  }
  return ranges
}

const NAME = 'powerbox-search'
/** Dark on yellow, readable whatever colours the message brings. */
export const highlightStyles = `::highlight(${NAME}){background-color:#ffe07a;color:#1f2328}`

type HighlightWindow = Window & {
  CSS?: { highlights?: Map<string, unknown> }
  Highlight?: new (...ranges: Range[]) => unknown
}

/**
 * Highlights matches in a document, replacing earlier ones, and returns them.
 * The browser paints them over the page, so the message itself isn't touched.
 */
export function highlight(
  doc: Document,
  pattern: RegExp | null,
  skip?: string,
): Range[] {
  const view = doc.defaultView as HighlightWindow | null
  const registry = view?.CSS?.highlights
  if (!registry || !view?.Highlight) return []
  const ranges = pattern && doc.body ? findRanges(doc.body, pattern, skip) : []
  if (ranges.length) registry.set(NAME, new view.Highlight(...ranges))
  else registry.delete(NAME)
  return ranges
}
