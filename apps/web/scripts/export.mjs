// Exports the remote D1 database to a .sql file. `wrangler d1 export` refuses
// databases with virtual tables, so this drops the search index first and
// always rebuilds it afterwards (search is briefly incomplete meanwhile; mail
// keeps arriving normally). Usage: npm run db:export -- [file.sql]
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const output =
  process.argv[2] ||
  `powerbox-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.sql`
const wrangler = (...args) =>
  spawnSync(process.execPath, [join(root, 'scripts/wrangler.mjs'), ...args], {
    cwd: root,
    stdio: 'inherit',
  }).status === 0
const sql = (file) =>
  wrangler('d1', 'execute', 'DB', '--remote', '--yes', '--file', file)

if (!sql('scripts/sql/search-drop.sql')) process.exit(1)
let exported = false
try {
  exported = wrangler('d1', 'export', 'DB', '--remote', '--output', output)
} finally {
  if (!sql('scripts/sql/search-create.sql')) {
    console.error(
      'Rebuilding the search index failed. Run it again with:\n  npm run wrangler -- d1 execute DB --remote --file scripts/sql/search-create.sql',
    )
    process.exitCode = 1
  }
}
if (exported) console.log(`Exported to ${output}`)
else process.exitCode = 1
