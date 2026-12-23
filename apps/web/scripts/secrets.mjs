import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const target = args.find((a) => !a.startsWith('--'))
const file = target
  ? resolve(process.env.INIT_CWD || process.cwd(), target)
  : join(root, '.env.secrets')
if (!existsSync(file)) {
  console.error(
    `Secrets file not found: ${file}\nUsage: npm run secrets:push -- [path/to/.env] [--dry-run]`,
  )
  process.exit(1)
}

const secrets = Object.fromEntries(
  Object.entries(parseEnv(readFileSync(file, 'utf8'))).filter(
    ([key, value]) => value !== '' && !key.startsWith('CLOUDFLARE_'),
  ),
)
const names = Object.keys(secrets)
if (!names.length) {
  console.error(`No non-empty secrets in ${relative(process.cwd(), file)}.`)
  process.exit(1)
}
if (names.length > 100) {
  console.error('Wrangler accepts at most 100 secrets per upload.')
  process.exit(1)
}
console.log(
  `${dryRun ? 'Would upload' : 'Uploading'} ${names.length} secret(s) from ${file}:\n  ${names.join('\n  ')}`,
)
if (dryRun) process.exit(0)

const child = spawn(
  process.execPath,
  [join(root, 'scripts/wrangler.mjs'), 'secret', 'bulk'],
  { cwd: root, stdio: ['pipe', 'inherit', 'inherit'] },
)
child.stdin.end(JSON.stringify(secrets))
child.on('exit', (code) => process.exit(code ?? 1))
