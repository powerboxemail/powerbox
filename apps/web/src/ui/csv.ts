/** Reads CSV or TSV: quoted fields, doubled quotes, and any line ending. */
export function parseCsv(text: string, maxRows = 1000, maxColumns = 60) {
  const head = text.slice(0, 5000).split(/\r?\n/, 1)[0] ?? ''
  const count = (c: string) => head.split(c).length
  // Spreadsheets in much of Europe save with semicolons.
  const separator = ['\t', ';', ','].reduce((a, b) =>
    count(b) >= count(a) ? b : a,
  )
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  let more = false
  const endField = () => {
    if (row.length < maxColumns) row.push(field)
    else more = true
    field = ''
  }
  const endRow = () => {
    endField()
    if (row.length > 1 || row[0]) rows.push(row)
    row = []
  }
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0
  for (; i < text.length && rows.length < maxRows; i++) {
    const c = text[i]!
    if (quoted) {
      if (c !== '"') field += c
      else if (text[i + 1] === '"') {
        field += '"'
        i++
      } else quoted = false
    } else if (c === '"' && !field) quoted = true
    else if (c === separator) endField()
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      endRow()
    } else field += c
  }
  if (i < text.length) more = true
  else if (field || row.length) endRow()
  return { rows, more }
}
