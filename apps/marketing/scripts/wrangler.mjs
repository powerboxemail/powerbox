// Runs Wrangler with the Cloudflare credentials in .env.cloudflare, so deploys
// go to the account that owns the marketing site.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const credentials = join(root, '.env.cloudflare')
if (existsSync(credentials)) process.loadEnvFile(credentials)
for (const key of ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID'])
  if (!process.env[key]) delete process.env[key]
if (!process.env.CLOUDFLARE_API_TOKEN && !process.argv.includes('--local'))
  console.warn(
    'CLOUDFLARE_API_TOKEN is not set. Add it to apps/marketing/.env.cloudflare (see .env.cloudflare.example).',
  )

let dir = root
while (!existsSync(join(dir, 'node_modules/wrangler/bin/wrangler.js'))) {
  if (dirname(dir) === dir) throw new Error('Run npm ci to install Wrangler.')
  dir = dirname(dir)
}

const child = spawn(
  process.execPath,
  [join(dir, 'node_modules/wrangler/bin/wrangler.js'), ...process.argv.slice(2)],
  { cwd: root, stdio: 'inherit', env: process.env },
)
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal))
child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal)
  process.exit(code ?? 1)
})
