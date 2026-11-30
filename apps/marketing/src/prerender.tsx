import { renderToString } from 'react-dom/server'
import { islands } from './islands'

/** Server entry for the build: the HTML of every island, by element id. */
export function renderIslands(): Record<string, string> {
  return Object.fromEntries(
    islands().map(([id, node]) => [id, renderToString(node)]),
  )
}
