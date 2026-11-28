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
    'CLOUDFLARE_API_TOKEN is not set. Add it to apps/web/.env.cloudflare (see .env.cloudflare.example).',
  )

let dir = root
while (!existsSync(join(dir, 'node_modules/wrangler/bin/wrangler.js'))) {
  if (dirname(dir) === dir) throw new Error('Run npm ci to install Wrangler.')
  dir = dirname(dir)
}
const bin = join(dir, 'node_modules/wrangler/bin/wrangler.js')
const child = spawn(process.execPath, [bin, ...process.argv.slice(2)], {
  cwd: root,
  stdio: 'inherit',
  env: process.env,
})
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => child.kill(signal))
child.on('exit', (code, signal) =>
  signal ? process.kill(process.pid, signal) : process.exit(code ?? 1),
)
