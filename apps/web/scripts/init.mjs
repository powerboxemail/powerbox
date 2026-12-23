#!/usr/bin/env node
/**
 * One-command self-host installer for powerbox.
 * Collapses docs/deployment.md (token, D1, R2, wrangler.jsonc, secrets,
 * migrations, deploy) into a single idempotent command: `npm run init`.
 */
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseEnv } from 'node:util'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const WORKER_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

export function parseInitArgs(argv) {
  const opts = {
    dryRun: false,
    withApps: false,
    yes: false,
    rotateSecrets: false,
    worker: undefined,
    owner: undefined,
    url: undefined,
    dbName: undefined,
    bucketName: undefined,
    token: undefined,
    accountId: undefined,
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--dry-run') opts.dryRun = true
    else if (a === '--with-apps') opts.withApps = true
    else if (a === '--yes' || a === '-y') opts.yes = true
    else if (a === '--rotate-secrets') opts.rotateSecrets = true
    else if (a === '--worker') opts.worker = argv[++i]
    else if (a === '--owner') opts.owner = argv[++i]
    else if (a === '--url') opts.url = argv[++i]
    else if (a === '--db') opts.dbName = argv[++i]
    else if (a === '--bucket') opts.bucketName = argv[++i]
    else if (a === '--token') opts.token = argv[++i]
    else if (a === '--account') opts.accountId = argv[++i]
  }
  return opts
}

/** Merges key=value updates into an existing .env text while preserving existing secrets. */
export function mergeEnvText(existing, updates) {
  const current = existing ? parseEnv(existing) : {}
  const merged = { ...current }
  for (const [k, v] of Object.entries(updates)) {
    if (v !== undefined && v !== '') merged[k] = v
  }
  return (
    Object.entries(merged)
      .map(([k, v]) => `${k}=${v}`)
      .join('\n') + '\n'
  )
}

/** Builds apps/web/wrangler.jsonc. Keeps APPS off by default (Workers Free compatible). */
export function renderWranglerConfig({
  workerName,
  databaseName,
  databaseId,
  bucketName,
  authUrl,
  ownerEmail,
  accountId,
  withApps = false,
}) {
  const config = {
    $schema: '../../node_modules/wrangler/config-schema.json',
    name: workerName,
    main: 'src/worker.ts',
    compatibility_date: '2026-11-27',
    compatibility_flags: ['nodejs_compat'],
    keep_vars: true,
    observability: { enabled: true, logs: { invocation_logs: false } },
    d1_databases: [
      {
        binding: 'DB',
        database_name: databaseName,
        database_id: databaseId,
      },
    ],
    r2_buckets: [{ binding: 'MAIL', bucket_name: bucketName }],
    send_email: [{ name: 'EMAIL' }],
    durable_objects: {
      bindings: [{ name: 'LIVE', class_name: 'LiveHub' }],
    },
    migrations: [{ tag: 'v1', new_sqlite_classes: ['LiveHub'] }],
    ...(withApps
      ? {
          worker_loaders: [{ binding: 'LOADER' }],
          ai: { binding: 'AI', remote: true },
          vectorize: [
            { binding: 'VECTORIZE', index_name: `${workerName}-knowledge` },
          ],
          queues: {
            producers: [
              { binding: 'APP_EVENTS', queue: `${workerName}-apps` },
            ],
            consumers: [
              {
                queue: `${workerName}-apps`,
                max_batch_size: 5,
                max_retries: 3,
              },
            ],
          },
        }
      : {}),
    triggers: { crons: ['*/5 * * * *'] },
    vars: {
      BETTER_AUTH_URL: authUrl,
      OWNER_EMAIL: ownerEmail,
      WORKER_NAME: workerName,
      CF_ACCOUNT_ID: accountId,
      ...(withApps ? { APPS: 'on' } : {}),
    },
  }
  return JSON.stringify(config, null, 2) + '\n'
}

async function cfApi(path, token, init = {}) {
  const res = await fetch(`https://api.cloudflare.com/client/v4/${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok || body.success === false) {
    const msg =
      body.errors?.map((e) => e.message).join('; ') || `HTTP ${res.status}`
    throw new Error(`Cloudflare API (${path}): ${msg}`)
  }
  return body.result
}

function runScript(script, args, extraEnv = {}) {
  const result = spawnSync(process.execPath, [join(root, script), ...args], {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, ...extraEnv },
  })
  if (result.status !== 0)
    throw new Error(`Command failed: ${script} ${args.join(' ')}`)
}

function runNpm(args) {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  const result = spawnSync(npm, args, { cwd: root, stdio: 'inherit' })
  if (result.status !== 0)
    throw new Error(`Command failed: npm ${args.join(' ')}`)
}

async function ensureD1(accountId, token, name, dryRun) {
  const existing = await cfApi(
    `accounts/${accountId}/d1/database?name=${encodeURIComponent(name)}`,
    token,
  )
  const found = (existing || []).find((d) => d.name === name)
  if (found) {
    console.log(`  Reusing D1 database "${name}" (${found.uuid})`)
    return found.uuid
  }
  if (dryRun) {
    console.log(`  [dry-run] Would create D1 database "${name}"`)
    return '00000000-0000-0000-0000-000000000000'
  }
  const created = await cfApi(`accounts/${accountId}/d1/database`, token, {
    method: 'POST',
    body: JSON.stringify({ name }),
  })
  console.log(`  Created D1 database "${name}" (${created.uuid})`)
  return created.uuid
}

async function ensureR2(accountId, token, name, dryRun) {
  const res = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/r2/buckets/${encodeURIComponent(name)}`,
    { headers: { Authorization: `Bearer ${token}` } },
  )
  if (res.ok) {
    console.log(`  Reusing R2 bucket "${name}"`)
    return
  }
  if (dryRun) {
    console.log(`  [dry-run] Would create R2 bucket "${name}"`)
    return
  }
  await cfApi(`accounts/${accountId}/r2/buckets`, token, {
    method: 'POST',
    body: JSON.stringify({ name }),
  })
  console.log(`  Created R2 bucket "${name}"`)
}

async function main() {
  const opts = parseInitArgs(process.argv.slice(2))
  const rl =
    opts.yes || !process.stdin.isTTY
      ? null
      : createInterface({ input: process.stdin, output: process.stdout })
  const ask = async (label, fallback = '') => {
    if (!rl) return fallback
    const suffix = fallback ? ` [${fallback}]` : ''
    const answer = (await rl.question(`${label}${suffix}: `)).trim()
    return answer || fallback
  }

  try {
    console.log('\npowerbox self-host setup\n')

    const cfEnvPath = join(root, '.env.cloudflare')
    const existingCf = existsSync(cfEnvPath)
      ? parseEnv(readFileSync(cfEnvPath, 'utf8'))
      : {}
    const token =
      opts.token ||
      process.env.CLOUDFLARE_API_TOKEN ||
      existingCf.CLOUDFLARE_API_TOKEN ||
      (await ask('Cloudflare API token (Workers, D1, R2, Email Sending)'))
    if (!token) throw new Error('A Cloudflare API token is required.')

    console.log('Checking Cloudflare account…')
    const accounts = await cfApi('accounts?per_page=50', token)
    if (!accounts?.length)
      throw new Error('This API token cannot reach any Cloudflare account.')

    let accountId =
      opts.accountId ||
      process.env.CLOUDFLARE_ACCOUNT_ID ||
      existingCf.CLOUDFLARE_ACCOUNT_ID
    if (!accountId || !accounts.some((a) => a.id === accountId)) {
      if (accounts.length === 1) {
        accountId = accounts[0].id
      } else {
        console.log('Available Cloudflare accounts:')
        accounts.forEach((a, i) => console.log(`  ${i + 1}. ${a.name} (${a.id})`))
        const pick = Number(await ask('Choose account number', '1')) - 1
        accountId = (accounts[pick] || accounts[0]).id
      }
    }
    const account = accounts.find((a) => a.id === accountId)
    console.log(`  Account: ${account.name} (${accountId})`)

    const workerName = (
      opts.worker || (await ask('Worker name', 'powerbox'))
    ).toLowerCase()
    if (!WORKER_RE.test(workerName))
      throw new Error('Worker name must be lowercase letters, numbers, and hyphens.')

    const ownerEmail = (
      opts.owner || (await ask('Owner email address (used to sign in)'))
    ).toLowerCase()
    if (!EMAIL_RE.test(ownerEmail))
      throw new Error('Enter a valid owner email address.')

    let defaultUrl = `https://${workerName}.workers.dev`
    try {
      const sub = await cfApi(
        `accounts/${accountId}/workers/subdomain`,
        token,
      )
      if (sub?.subdomain)
        defaultUrl = `https://${workerName}.${sub.subdomain}.workers.dev`
    } catch {}

    const rawUrl = opts.url || (await ask('App origin URL', defaultUrl))
    const authUrl = new URL(rawUrl).origin
    const dbName = opts.dbName || workerName
    const bucketName = opts.bucketName || `${workerName}-mail`

    console.log('\n1. Provisioning Cloudflare storage…')
    const databaseId = await ensureD1(accountId, token, dbName, opts.dryRun)
    await ensureR2(accountId, token, bucketName, opts.dryRun)

    console.log('\n2. Writing configuration and secrets…')
    const secretsPath = join(root, '.env.secrets')
    const existingSecretsRaw = existsSync(secretsPath)
      ? readFileSync(secretsPath, 'utf8')
      : ''
    const existingSecrets = existingSecretsRaw
      ? parseEnv(existingSecretsRaw)
      : {}
    const authSecret =
      !opts.rotateSecrets && existingSecrets.BETTER_AUTH_SECRET?.length >= 32
        ? existingSecrets.BETTER_AUTH_SECRET
        : randomBytes(32).toString('hex')
    const setupKey =
      !opts.rotateSecrets && existingSecrets.SETUP_KEY?.length >= 32
        ? existingSecrets.SETUP_KEY
        : randomBytes(32).toString('hex')

    const wranglerText = renderWranglerConfig({
      workerName,
      databaseName: dbName,
      databaseId,
      bucketName,
      authUrl,
      ownerEmail,
      accountId,
      withApps: opts.withApps,
    })

    if (opts.dryRun) {
      console.log('  [dry-run] Would write apps/web/.env.cloudflare')
      console.log('  [dry-run] Would write apps/web/.env.secrets')
      console.log('  [dry-run] Would write apps/web/wrangler.jsonc:\n')
      console.log(wranglerText)
      return
    }

    writeFileSync(
      cfEnvPath,
      mergeEnvText(
        existsSync(cfEnvPath) ? readFileSync(cfEnvPath, 'utf8') : '',
        { CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: accountId },
      ),
      { mode: 0o600 },
    )
    writeFileSync(
      secretsPath,
      mergeEnvText(existingSecretsRaw, {
        BETTER_AUTH_SECRET: authSecret,
        SETUP_KEY: setupKey,
      }),
      { mode: 0o600 },
    )
    writeFileSync(join(root, 'wrangler.jsonc'), wranglerText)

    console.log('\n3. Applying remote D1 migrations…')
    runScript('scripts/wrangler.mjs', [
      'd1',
      'migrations',
      'apply',
      'DB',
      '--remote',
    ])

    console.log('\n4. Deploying Worker…')
    runNpm(['run', 'deploy'])

    console.log('\n5. Uploading Worker secrets…')
    runScript('scripts/secrets.mjs', [])

    console.log('\nPowerbox is live!\n')
    console.log(`  Claim your inbox: ${authUrl}/setup`)
    console.log(`  Owner email:      ${ownerEmail}`)
    console.log(`  Setup key:        ${setupKey}`)
    console.log(
      '\nKeep the setup key somewhere safe (or delete it with `npm run wrangler -- secret delete SETUP_KEY` after setup).\n',
    )
  } finally {
    rl?.close()
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error) => {
    console.error('\nSetup failed:', error.message)
    process.exit(1)
  })
}
