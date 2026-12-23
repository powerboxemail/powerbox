/**
 * What the editor does to its text beyond the browser's own commands.
 * Everything visible is an inline style, since mail apps drop stylesheets.
 */

/** Applied by a browser command, then turned into the real value or removed. */
export const COLOR_SENTINEL = '#010203'
const COLOR_RGB = 'rgb(1, 2, 3)'
export const FONT_SENTINEL = 'pb-none'
/** The largest of the browser's seven sizes, as the browser writes it. */
const SIZE_SENTINEL = /^(?:-webkit-)?xxx-large$/

export const FONTS = [
  ['Default', ''],
  ['Sans serif', 'Arial, Helvetica, sans-serif'],
  ['Serif', 'Georgia, serif'],
  ['Times', 'Times New Roman, Times, serif'],
  ['Tahoma', 'Tahoma, Geneva, sans-serif'],
  ['Verdana', 'Verdana, Geneva, sans-serif'],
  ['Monospace', 'Courier New, Courier, monospace'],
] as const
export const SIZES = [
  ['Small', '13px'],
  ['Normal', ''],
  ['Large', '18px'],
  ['Huge', '26px'],
] as const

const BORDER = '1px solid #c4c9d1'
export const CELL = `border:${BORDER};padding:6px 10px;vertical-align:top;`
const HEAD = CELL + 'background-color:#f1f3f6;color:#1f2328;text-align:left;'
export const PRE =
  'margin:8px 0;padding:10px 12px;border-radius:8px;background-color:#f1f3f6;color:#1f2328;font-family:Courier New,Courier,monospace;font-size:13px;white-space:pre-wrap;'
export const CODE =
  'padding:1px 5px;border-radius:4px;background-color:#f1f3f6;color:#1f2328;font-family:Courier New,Courier,monospace;font-size:0.92em;'
export const RULE = `<hr style="border:0;border-top:${BORDER};margin:16px 0"><div><br></div>`

const dropIfEmpty = (n: Element, attr: string) => {
  if (!n.getAttribute(attr)?.trim()) n.removeAttribute(attr)
}

/**
 * Turns the stand-ins that commands leave into what was asked for. Runs after
 * every change, since text typed after a command carries them too.
 */
export function settleStyles(root: HTMLElement, size: string) {
  root.querySelectorAll<HTMLElement>('[style]').forEach((n) => {
    const s = n.style
    let hit = false
    if (s.color === COLOR_RGB) {
      s.removeProperty('color')
      hit = true
    }
    if (s.backgroundColor === COLOR_RGB) {
      s.removeProperty('background-color')
      hit = true
    }
    if (s.fontFamily.replace(/["']/g, '') === FONT_SENTINEL) {
      s.removeProperty('font-family')
      hit = true
    }
    if (SIZE_SENTINEL.test(s.fontSize)) {
      if (size) s.fontSize = size
      else s.removeProperty('font-size')
      hit = true
    }
    if (hit) dropIfEmpty(n, 'style')
  })
  root
    .querySelectorAll<HTMLElement>(
      `font[color="${COLOR_SENTINEL}"],font[face="${FONT_SENTINEL}"],font[size="7"]`,
    )
    .forEach((n) => {
      if (n.getAttribute('color') === COLOR_SENTINEL) n.removeAttribute('color')
      if (n.getAttribute('face') === FONT_SENTINEL) n.removeAttribute('face')
      if (n.getAttribute('size') === '7') {
        n.removeAttribute('size')
        if (size) n.style.fontSize = size
      }
    })
}

/** A table to type into, with a line after it to carry on from. */
export function tableHtml(rows: number, columns: number, header: boolean) {
  const row = (tag: 'td' | 'th') =>
    `<tr>${`<${tag} style="${tag === 'th' ? HEAD : CELL}"><br></${tag}>`.repeat(columns)}</tr>`
  return (
    '<table style="border-collapse:collapse;width:100%"><tbody>' +
    (header ? row('th') : '') +
    row('td').repeat(Math.max(0, rows - (header ? 1 : 0))) +
    '</tbody></table><div><br></div>'
  )
}

/** Gives pasted tables lines, since their own came from a stylesheet. */
export function ruleTables(html: string) {
  if (!/<table/i.test(html)) return html
  const doc = new DOMParser().parseFromString(html, 'text/html')
  doc.querySelectorAll<HTMLElement>('table').forEach((t) => {
    if (!t.style.borderCollapse) t.style.borderCollapse = 'collapse'
  })
  doc.querySelectorAll<HTMLElement>('td,th').forEach((c) => {
    if (!c.style.border)
      c.setAttribute('style', CELL + (c.getAttribute('style') ?? ''))
  })
  return doc.body.innerHTML
}

export type TableAction =
  | 'row-above'
  | 'row-below'
  | 'column-left'
  | 'column-right'
  | 'delete-row'
  | 'delete-column'
  | 'delete-table'

/** Merged cells make a "column" ambiguous, so column tools need none. */
export const hasMergedCells = (table: HTMLTableElement) =>
  [...table.querySelectorAll<HTMLTableCellElement>('td,th')].some(
    (c) => c.closest('table') === table && (c.colSpan > 1 || c.rowSpan > 1),
  )

const blank = (like: HTMLTableCellElement, tag = like.tagName) => {
  const cell = like.ownerDocument.createElement(tag) as HTMLTableCellElement
  const style = like.getAttribute('style')
  if (tag !== like.tagName) cell.setAttribute('style', CELL)
  else if (style) cell.setAttribute('style', style)
  cell.appendChild(like.ownerDocument.createElement('br'))
  return cell
}

/**
 * Changes the table around `cell`. Returns the cell to put the caret in, or
 * null when the table is gone.
 */
export function editTable(
  cell: HTMLTableCellElement,
  action: TableAction,
): HTMLTableCellElement | null {
  const table = cell.closest('table') as HTMLTableElement
  const row = cell.parentElement as HTMLTableRowElement
  const rows = [...table.rows]
  const index = cell.cellIndex
  if (action === 'delete-table') {
    table.remove()
    return null
  }
  if (action === 'row-above' || action === 'row-below') {
    const next = row.ownerDocument.createElement('tr')
    // A header row's neighbours are ordinary rows.
    for (const c of [...row.cells]) {
      const copy = blank(c, 'TD')
      copy.colSpan = c.colSpan
      next.appendChild(copy)
    }
    row.insertAdjacentElement(
      action === 'row-above' ? 'beforebegin' : 'afterend',
      next,
    )
    return next.cells[index] ?? next.cells[0] ?? null
  }
  if (action === 'delete-row') {
    if (rows.length === 1) return editTable(cell, 'delete-table')
    const at = rows.indexOf(row)
    const near = rows[at + 1] ?? rows[at - 1]!
    row.remove()
    return near.cells[Math.min(index, near.cells.length - 1)] ?? null
  }
  if (action === 'delete-column') {
    if (row.cells.length === 1) return editTable(cell, 'delete-table')
    const near = row.cells[index + 1] ?? row.cells[index - 1]!
    for (const r of rows) r.cells[index]?.remove()
    return near
  }
  let target: HTMLTableCellElement | null = null
  for (const r of rows) {
    const beside = r.cells[Math.min(index, r.cells.length - 1)]
    if (!beside) continue
    const added = blank(beside)
    beside.insertAdjacentElement(
      action === 'column-left' ? 'beforebegin' : 'afterend',
      added,
    )
    if (r === row) target = added
  }
  return target
}

/** The cell Tab goes to, or null past either end. */
export function nextCell(cell: HTMLTableCellElement, back: boolean) {
  const table = cell.closest('table') as HTMLTableElement
  const cells = [...table.rows].flatMap((r) => [...r.cells])
  return cells[cells.indexOf(cell) + (back ? -1 : 1)] ?? null
}

/** A web address just typed, before the caret: its text, or null. */
export function typedUrl(before: string) {
  const found = /(?:^|[\s(])((?:https?:\/\/|www\.)[^\s<>"]+)$/i.exec(before)
  if (!found) return null
  // Punctuation that ends a sentence isn't part of the address.
  let url = found[1]!.replace(/[.,;:!?'"]+$/, '')
  if (url.endsWith(')') && !url.includes('(')) url = url.slice(0, -1)
  return /\.[a-z0-9-]{2,}/i.test(url) ? url : null
}

/** What starting a line with "- " or "1. " turns it into. */
export const typedList = (line: string) =>
  /^[-*•]\s$/.test(line)
    ? 'insertUnorderedList'
    : /^1[.)]\s$/.test(line)
      ? 'insertOrderedList'
      : null

const SIGNATURE_BYTES = 45_000

/**
 * Makes an image small enough to keep inside a signature, as a data: address.
 * It's sent as part of the message, so it shows without being downloaded.
 */
export async function signatureImage(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error('That image couldn’t be read. Try a PNG or JPEG.')
  })
  try {
    // Twice what's shown, so it's sharp on dense screens.
    let scale = Math.min(1, 640 / bitmap.width, 320 / bitmap.height)
    for (let i = 0; i < 8; i++, scale *= 0.75) {
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(bitmap.width * scale))
      canvas.height = Math.max(1, Math.round(bitmap.height * scale))
      const draw = canvas.getContext('2d')!
      draw.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      const png = canvas.toDataURL('image/png')
      if (png.length <= SIGNATURE_BYTES) return png
      if (file.type === 'image/jpeg') {
        const jpeg = canvas.toDataURL('image/jpeg', 0.82)
        if (jpeg.length <= SIGNATURE_BYTES) return jpeg
      }
    }
  } finally {
    bitmap.close()
  }
  throw new Error(
    'That image is too detailed for a signature. Try a simpler one.',
  )
}
