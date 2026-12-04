import { spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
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
const args = process.argv.slice(2)

/** Runs Wrangler. With `capture`, also returns its output to inspect. */
function run(capture) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [bin, ...args], {
      cwd: root,
      stdio: capture ? ['inherit', 'pipe', 'pipe'] : 'inherit',
      env: process.env,
    })
    let output = ''
    if (capture)
      for (const [stream, out] of [
        [child.stdout, process.stdout],
        [child.stderr, process.stderr],
      ])
        stream.on('data', (chunk) => {
          out.write(chunk)
          output += chunk
        })
    for (const signal of ['SIGINT', 'SIGTERM'])
      process.on(signal, () => child.kill(signal))
    child.on('exit', (code, signal) => resolve({ code, signal, output }))
  })
}

/**
 * Apps run in Dynamic Workers, which need the Workers Paid plan. On the Free
 * plan Cloudflare refuses the Worker Loader binding (code 10195), so deploy
 * again without it: mail works and apps stay off until the account upgrades.
 */
function dropLoader() {
  const pointer = join(root, '.wrangler/deploy/config.json')
  if (!existsSync(pointer)) return false
  const path = join(dirname(pointer), JSON.parse(readFileSync(pointer, 'utf8')).configPath)
  const config = JSON.parse(readFileSync(path, 'utf8'))
  if (!config.worker_loaders) return false
  delete config.worker_loaders
  writeFileSync(path, JSON.stringify(config))
  return true
}

const deploying = args[0] === 'deploy'
let result = await run(deploying)
if (deploying && result.code && /\b10195\b|Dynamic Workers/.test(result.output) && dropLoader()) {
  console.warn(
    '\nThis account is on the Workers Free plan, so powerbox is deploying without apps. ' +
      'Mail works as usual. Upgrade to Workers Paid and deploy again to turn apps on.\n',
  )
  result = await run(true)
}
if (result.signal) process.kill(process.pid, result.signal)
process.exit(result.code ?? 1)
