// Manage relay Workers, one per extra Cloudflare account.
//
//   npm run relay:deploy -- <name> [--dry-run]   deploy and upload secrets
//   npm run relay -- <name> <wrangler args...>   run Wrangler for that account
//
// <name> selects apps/relay/.env.<name>, or pass a path to an env file.
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const deploy = args[0] === 'deploy'
if (deploy) args.shift()
const dryRun = deploy && args.includes('--dry-run')
const target = args.shift()

function fail(message) {
  console.error(message)
  process.exit(1)
}
if (!target || target.startsWith('-'))
  fail(
    'Usage:\n  npm run relay:deploy -- <name> [--dry-run]\n  npm run relay -- <name> <wrangler args...>\n\n<name> reads apps/relay/.env.<name>. Copy apps/relay/.env.example to start.',
  )

const file = /[/\\]|^\.env/.test(target)
  ? resolve(process.env.INIT_CWD || process.cwd(), target)
  : join(root, '.env.' + target)
if (!existsSync(file)) fail(`Relay env file not found: ${file}`)
const values = parseEnv(readFileSync(file, 'utf8'))

const worker = values.RELAY_WORKER || 'powerbox-relay'
if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(worker))
  fail(
    'RELAY_WORKER must be a valid Worker name (lowercase letters, digits, -).',
  )
if (!values.CLOUDFLARE_API_TOKEN) fail(`Set CLOUDFLARE_API_TOKEN in ${file}.`)

let dir = root
while (!existsSync(join(dir, 'node_modules/wrangler/bin/wrangler.js'))) {
  if (dirname(dir) === dir) fail('Run npm ci to install Wrangler.')
  dir = dirname(dir)
}
const bin = join(dir, 'node_modules/wrangler/bin/wrangler.js')
const env = { ...process.env }
for (const key of ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID']) {
  delete env[key]
  if (values[key]) env[key] = values[key]
}

function wrangler(argv, input) {
  return new Promise((done) => {
    const child = spawn(process.execPath, [bin, ...argv], {
      cwd: root,
      env,
      stdio: [input === undefined ? 'inherit' : 'pipe', 'inherit', 'inherit'],
    })
    if (input !== undefined) child.stdin.end(input)
    for (const signal of ['SIGINT', 'SIGTERM'])
      process.on(signal, () => child.kill(signal))
    child.on('exit', (code) => done(code ?? 1))
  })
}

if (!deploy) process.exit(await wrangler([...args, '--name', worker]))

const problems = []
if (!/^[A-Za-z0-9_-]{1,64}$/.test(values.RELAY_ID || ''))
  problems.push(
    'RELAY_ID is missing. Copy it from the account page in Powerbox.',
  )
if ((values.RELAY_SECRET || '').length < 32)
  problems.push('RELAY_SECRET is missing or shorter than 32 characters.')
try {
  const url = new URL(values.POWERBOX_URL || '')
  if (
    url.protocol !== 'https:' &&
    !['localhost', '127.0.0.1'].includes(url.hostname)
  )
    problems.push('POWERBOX_URL must use https.')
} catch {
  problems.push(
    'POWERBOX_URL must be your Powerbox address, such as https://inbox.example.com.',
  )
}
if (problems.length) fail(`Fix ${file}:\n  ${problems.join('\n  ')}`)

const secrets = {
  RELAY_ID: values.RELAY_ID,
  RELAY_SECRET: values.RELAY_SECRET,
  POWERBOX_URL: new URL(values.POWERBOX_URL).origin,
  ...(values.FALLBACK_FORWARD
    ? { FALLBACK_FORWARD: values.FALLBACK_FORWARD }
    : {}),
}
console.log(
  `${dryRun ? 'Would deploy' : 'Deploying'} Worker "${worker}"${values.CLOUDFLARE_ACCOUNT_ID ? ' to account ' + values.CLOUDFLARE_ACCOUNT_ID : ''}` +
    `\n  relay ${secrets.RELAY_ID} → ${secrets.POWERBOX_URL}` +
    (secrets.FALLBACK_FORWARD
      ? `\n  fallback → ${secrets.FALLBACK_FORWARD}`
      : ''),
)
if (dryRun) process.exit(0)

const deployed = await wrangler(['deploy', '--name', worker])
if (deployed) fail('Deploy failed. Nothing else was changed.')
const uploaded = await wrangler(
  ['secret', 'bulk', '--name', worker],
  JSON.stringify(secrets),
)
if (uploaded)
  fail(
    'The Worker deployed but its secrets did not upload. Run the command again.',
  )
console.log(
  '\nRelay deployed. In Powerbox, paste the workers.dev URL printed above into the account page and select Check connection.',
)
