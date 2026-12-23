import type { Store } from '@powerbox/storage'
import {
  PATHS,
  createSecret,
  readLimited,
  signRequest,
  toBase64,
  verifyResponse,
  type HealthReport,
  type SendResult,
} from '@powerbox/relay-protocol'
import * as bundle from '@powerbox/relay/bundle'
import edition from '#edition'
import { Problem, type Settings } from './access'
import { recordAudit } from './audit'
import {
  CloudError,
  cloud,
  deleteRelay,
  hostsPowerbox,
  listAccounts,
  uploadRelay,
  verifyToken,
  type RelayRelease,
} from './cloudflare'
import type { Check } from './domains'
import {
  NotSent,
  cloudflareTransport,
  passes,
  type MailTransport,
  type OutgoingMessage,
} from './transport'
import { open, seal } from './vault'

/** The Cloudflare account powerbox itself runs on. */
export const HOME = 'home'

/** The relay build this powerbox deploys. */
export const RELEASE: RelayRelease = {
  version: bundle.version,
  hash: bundle.hash,
  compatibilityDate: bundle.compatibilityDate,
  script: bundle.script,
}

export type AccountRow = {
  id: string
  label: string
  relay_url: string | null
  relay_secret: string | null
  api_token: string | null
  cloudflare_account: string | null
  worker: string | null
  status: string
  checked_at: number | null
  last_inbound_at: number | null
  created_at: number
  managed: number
  relay_hash: string | null
  relay_version: string | null
  deployed_at: number | null
  previous_secret: string | null
  previous_until: number | null
  fallback_forward: string | null
  token_expires_at: number | null
}

export type AccountChecks = Partial<
  Record<'token' | 'relay' | 'sending' | 'inbound' | 'origin', Check>
>

export type Account = {
  id: string
  label: string
  home: boolean
  /** Cloudflare API token for this account, if any. */
  token: string | null
  /** Cloudflare account ID. Narrows zone lookups; required to deploy. */
  cloudflareAccount: string | null
  /** Worker that Email Routing rules on this account deliver to. */
  worker: string
  /** The current relay secret, and the one before it during a rotation. */
  secret: string | null
  previous: string | null
  relay: { url: string; secret: string; previous: string | null } | null
  row: AccountRow
}

export const workerPattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
export const accountIdPattern = /^[a-f0-9]{32}$/
export const tokenPattern = /^[A-Za-z0-9_-]{20,200}$/
const RELAY_TIMEOUT_MS = 35_000
const DEFAULT_RELAY_WORKER = 'powerbox-relay'
/** How long the old secret keeps working once the relay has the new one. */
const ROTATION_GRACE_MS = 15 * 60 * 1000
/** How long a fresh deploy may take to answer on workers.dev. */
const SETTLE_DELAYS_MS = [0, 2_000, 3_000, 4_000, 5_000, 6_000]

const secretContext = (id: string) => 'accounts/' + id + '/relay_secret'
const previousContext = (id: string) => 'accounts/' + id + '/previous_secret'
const tokenContext = (id: string) => 'accounts/' + id + '/api_token'
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export function relayOrigin(value: string) {
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    throw new Problem(
      400,
      'Enter the relay URL, such as https://powerbox-relay.you.workers.dev.',
    )
  }
  const local = ['localhost', '127.0.0.1'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))
    throw new Problem(400, 'The relay URL must use https.')
  if (url.username || url.password)
    throw new Problem(400, 'The relay URL cannot contain credentials.')
  return url.origin
}

export const powerboxOrigin = (env: Settings) =>
  env.BETTER_AUTH_URL ? new URL(env.BETTER_AUTH_URL).origin : ''

export async function accountRow(db: Store, id: string) {
  const [row] = await db.all<AccountRow>(
    'SELECT * FROM accounts WHERE id=?',
    id,
  )
  if (!row) throw new Problem(404, 'Unknown Cloudflare account.')
  return row
}

/** Whether the old secret from a rotation is still accepted. */
export const previousValid = (row: AccountRow, now = Date.now()) =>
  !!row.previous_secret &&
  (row.previous_until === null || row.previous_until > now)

/** Secrets that may sign a relay's requests: current first. */
export async function relaySecrets(env: Settings, row: AccountRow) {
  const secrets: string[] = []
  if (row.relay_secret)
    secrets.push(await open(env, secretContext(row.id), row.relay_secret))
  if (previousValid(row))
    secrets.push(await open(env, previousContext(row.id), row.previous_secret!))
  return secrets
}

export async function account(
  env: Settings,
  row: AccountRow,
): Promise<Account> {
  const home = row.id === HOME
  const stored = row.api_token
    ? await open(env, tokenContext(row.id), row.api_token)
    : null
  const [secret = null, previous = null] = home
    ? []
    : await relaySecrets(env, row)
  return {
    id: row.id,
    label: row.label,
    home,
    token: (home && env.CF_API_TOKEN) || stored,
    cloudflareAccount:
      (home && env.CF_ACCOUNT_ID) || row.cloudflare_account || null,
    worker: home
      ? env.WORKER_NAME || 'powerbox'
      : row.worker || DEFAULT_RELAY_WORKER,
    secret,
    previous,
    relay:
      !home && row.relay_url && secret
        ? { url: row.relay_url, secret, previous }
        : null,
    row,
  }
}

export async function loadAccount(db: Store, env: Settings, id: string) {
  return account(env, await accountRow(db, id))
}

/**
 * Whether this workspace's main account is the Cloudflare account powerbox
 * runs on (see `Edition.mainAccount`).
 */
export const hasMainAccount = (env: Settings) =>
  typeof edition.mainAccount === 'function'
    ? edition.mainAccount(env)
    : edition.mainAccount !== false

/** The account that owns the domain of `address`. */
export async function accountForAddress(
  db: Store,
  env: Settings,
  address: string,
) {
  const [domain] = await db.all<{ account_id: string }>(
    'SELECT account_id FROM domains WHERE name=?',
    address.split('@')[1] ?? '',
  )
  if (!domain)
    throw new Problem(403, 'Connect this address’s domain before sending.')
  // Without a main account, the Worker's own sender isn't this workspace's.
  if (domain.account_id === HOME && !hasMainAccount(env))
    throw new Problem(
      403,
      'Connect this address’s domain through your own Cloudflare account before sending.',
    )
  return loadAccount(db, env, domain.account_id)
}

export async function audit(
  db: Store,
  actor: string,
  accountId: string | null,
  action: string,
  detail?: string,
) {
  await db.run(
    'INSERT INTO audit_log(at,actor,account_id,action,detail) VALUES (?,?,?,?,?)',
    Date.now(),
    actor,
    accountId,
    action,
    detail?.slice(0, 500) ?? null,
  )
  const [account] = accountId
    ? await db.all<{ label: string }>(
        'SELECT label FROM accounts WHERE id=?',
        accountId,
      )
    : []
  await recordAudit(
    db,
    { actor, via: 'web' },
    {
      category: 'accounts',
      action: 'account.change',
      target: account?.label ?? accountId,
      detail: detail ? `${action}: ${detail}` : action,
    },
  )
}

export async function auditTrail(db: Store, accountId: string) {
  return db.all<{
    at: number
    actor: string
    action: string
    detail: string | null
  }>(
    'SELECT at,actor,action,detail FROM audit_log WHERE account_id=? ORDER BY at DESC, id DESC LIMIT 20',
    accountId,
  )
}

/**
 * Checks that `token` is active and can act on `cloudflareAccount`, choosing
 * the account when the token reaches exactly one. Returns the account ID and
 * when the token expires.
 */
export async function checkToken(
  token: string,
  cloudflareAccount?: string | null,
) {
  const reachable = await listAccounts(token)
  let id = cloudflareAccount || null
  if (!id) {
    if (reachable.length !== 1)
      throw new Problem(
        400,
        reachable.length
          ? 'This token reaches several Cloudflare accounts. Choose one.'
          : 'This token can’t reach any Cloudflare account.',
      )
    id = reachable[0].id
  } else if (!reachable.some((a) => a.id === id))
    throw new Problem(
      400,
      'That API token can’t reach this Cloudflare account. Check its account resources.',
    )
  const { expiresAt } = await verifyToken(token, id)
  if (expiresAt !== null && expiresAt <= Date.now())
    throw new Problem(400, 'That API token has expired.')
  return {
    cloudflareAccount: id,
    expiresAt,
    name: reachable.find((a) => a.id === id)?.name,
  }
}

async function assertUnused(
  db: Store,
  cloudflareAccount: string,
  except?: string,
) {
  const [used] = await db.all<{ id: string; label: string }>(
    'SELECT id,label FROM accounts WHERE cloudflare_account=? AND id<>?',
    cloudflareAccount,
    except ?? '',
  )
  if (used)
    throw new Problem(
      409,
      `This Cloudflare account is already connected as ${used.label}.`,
    )
}

/** Whether this token's account is the one powerbox runs on. */
export async function isHost(
  env: Settings,
  token: string,
  cloudflareAccount: string,
) {
  if (env.CF_ACCOUNT_ID) return env.CF_ACCOUNT_ID === cloudflareAccount
  const origin = powerboxOrigin(env)
  if (!origin) return false
  return hostsPowerbox(
    token,
    cloudflareAccount,
    origin,
    env.WORKER_NAME || 'powerbox',
  )
}

export async function createAccount(
  db: Store,
  env: Settings,
  input: {
    label: string
    worker?: string
    token?: string
    cloudflareAccount?: string
    fallback?: string
  },
  actor: string,
) {
  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 20)
  const verified = input.token
    ? await checkToken(input.token, input.cloudflareAccount)
    : null
  const cfAccount =
    verified?.cloudflareAccount ?? input.cloudflareAccount ?? null
  if (cfAccount) await assertUnused(db, cfAccount)
  await db.run(
    `INSERT INTO accounts(id,label,relay_secret,api_token,cloudflare_account,worker,fallback_forward,token_expires_at,created_at)
    VALUES (?,?,?,?,?,?,?,?,?)`,
    id,
    input.label,
    await seal(env, secretContext(id), createSecret()),
    input.token ? await seal(env, tokenContext(id), input.token) : null,
    cfAccount,
    input.worker || DEFAULT_RELAY_WORKER,
    input.fallback || null,
    verified?.expiresAt ?? null,
    Date.now(),
  )
  await audit(
    db,
    actor,
    id,
    'Account added',
    input.token ? 'With API token' : 'Manual relay',
  )
  return id
}

export async function updateAccount(
  db: Store,
  env: Settings,
  row: AccountRow,
  input: {
    label?: string
    worker?: string
    relayUrl?: string | null
    token?: string | null
    cloudflareAccount?: string | null
    fallback?: string | null
  },
  actor: string,
) {
  const home = row.id === HOME
  if (
    home &&
    (input.worker !== undefined ||
      input.relayUrl !== undefined ||
      input.fallback !== undefined)
  )
    throw new Problem(400, 'The main account has no relay.')
  if (
    home &&
    env.CF_API_TOKEN &&
    (input.token !== undefined || input.cloudflareAccount !== undefined)
  )
    throw new Problem(
      400,
      'The CF_API_TOKEN Worker secret sets this account’s token. Remove that secret to manage the token here.',
    )
  if (
    row.managed &&
    (input.worker !== undefined || input.relayUrl !== undefined)
  )
    throw new Problem(
      400,
      'powerbox manages this relay’s name and URL. Remove the account and add it again to change them.',
    )
  let cfAccount =
    input.cloudflareAccount !== undefined
      ? input.cloudflareAccount || null
      : row.cloudflare_account
  let expiresAt = row.token_expires_at
  if (input.token) {
    const verified = await checkToken(input.token, cfAccount)
    if (
      row.managed &&
      row.cloudflare_account &&
      verified.cloudflareAccount !== row.cloudflare_account
    )
      throw new Problem(400, 'Use a token for the same Cloudflare account.')
    cfAccount = verified.cloudflareAccount
    expiresAt = verified.expiresAt
  } else if (input.token === null) expiresAt = null
  if (row.managed && input.token === null)
    throw new Problem(
      400,
      'powerbox needs the token to update and remove this relay. Replace it instead.',
    )
  if (cfAccount && cfAccount !== row.cloudflare_account)
    await assertUnused(db, cfAccount, row.id)
  const relayUrl =
    input.relayUrl === undefined
      ? undefined
      : input.relayUrl === null || input.relayUrl === ''
        ? null
        : relayOrigin(input.relayUrl)
  const changesRelay = relayUrl !== undefined && relayUrl !== row.relay_url
  const resets = changesRelay || input.token !== undefined
  await db.run(
    `UPDATE accounts SET
      label = coalesce(?, label),
      worker = coalesce(?, worker),
      relay_url = CASE WHEN ? THEN ? ELSE relay_url END,
      api_token = CASE WHEN ? THEN ? ELSE api_token END,
      cloudflare_account = ?,
      token_expires_at = ?,
      fallback_forward = CASE WHEN ? THEN ? ELSE fallback_forward END,
      status = CASE WHEN ? THEN '{}' ELSE status END,
      checked_at = CASE WHEN ? THEN NULL ELSE checked_at END
    WHERE id=?`,
    input.label ?? null,
    input.worker ?? null,
    relayUrl !== undefined ? 1 : 0,
    relayUrl ?? null,
    input.token !== undefined ? 1 : 0,
    input.token ? await seal(env, tokenContext(row.id), input.token) : null,
    cfAccount,
    expiresAt,
    input.fallback !== undefined ? 1 : 0,
    input.fallback || null,
    resets ? 1 : 0,
    resets ? 1 : 0,
    row.id,
  )
  const changed = [
    input.label !== undefined && input.label !== row.label && 'name',
    input.token !== undefined &&
      (input.token ? 'API token replaced' : 'API token removed'),
    changesRelay && 'relay URL',
    input.fallback !== undefined &&
      (input.fallback || null) !== row.fallback_forward &&
      'fallback address',
    input.worker !== undefined && input.worker !== row.worker && 'relay name',
  ].filter(Boolean)
  if (changed.length)
    await audit(db, actor, row.id, 'Settings changed', changed.join(', '))
}

/**
 * Deploys (or updates) the relay on an extra account with its current secret,
 * then waits until it answers with a valid signature.
 */
export async function deployRelay(
  db: Store,
  env: Settings,
  a: Account,
  actor: string,
  subdomain?: string | null,
) {
  if (a.home) throw new Problem(400, 'The main account has no relay.')
  if (!a.token || !a.cloudflareAccount)
    throw new Problem(
      400,
      'Add an API token for this account to let powerbox deploy its relay.',
    )
  const origin = powerboxOrigin(env)
  if (!origin)
    throw new Problem(503, 'Set BETTER_AUTH_URL before deploying relays.')
  if (!a.secret) throw new Problem(500, 'This account has no relay secret.')
  if (await isHost(env, a.token, a.cloudflareAccount))
    throw new Problem(
      409,
      'powerbox runs on this Cloudflare account, so it doesn’t need a relay. Add its API token to the main account instead.',
    )
  const secrets: Record<string, string> = {
    RELAY_ID: a.id,
    RELAY_SECRET: a.secret,
    POWERBOX_URL: origin,
  }
  if (a.row.fallback_forward) secrets.FALLBACK_FORWARD = a.row.fallback_forward
  const url = await uploadRelay({
    apiToken: a.token,
    cloudflareAccount: a.cloudflareAccount,
    name: a.worker,
    release: RELEASE,
    relayId: a.id,
    secrets,
    // A redeploy reuses the subdomain from the relay's current address.
    subdomain:
      subdomain ||
      /^https:\/\/[^.]+\.([a-z0-9-]+)\.workers\.dev$/.exec(
        a.row.relay_url ?? '',
      )?.[1],
  })
  await db.run(
    `UPDATE accounts SET managed=1, relay_url=?, relay_hash=?, relay_version=?, deployed_at=?, status='{}', checked_at=NULL WHERE id=?`,
    url,
    RELEASE.hash,
    RELEASE.version,
    Date.now(),
    a.id,
  )
  await audit(
    db,
    actor,
    a.id,
    a.row.deployed_at ? 'Relay updated' : 'Relay deployed',
    `${a.worker} ${RELEASE.version} at ${url}`,
  )
  // workers.dev can take a few seconds to route a new Worker.
  let checks: AccountChecks = {}
  for (const delay of SETTLE_DELAYS_MS) {
    if (delay) await sleep(delay)
    checks = await checkAccount(db, env, await loadAccount(db, env, a.id))
    if (checks.relay?.ok || checks.relay?.detail.includes('1042')) break
  }
  return checks
}

/**
 * Replaces the relay secret without dropping mail: powerbox accepts the old
 * secret until the relay proves it has the new one, then for a short grace
 * period. Managed relays get the new secret right away.
 */
export async function rotateSecret(
  db: Store,
  env: Settings,
  a: Account,
  actor: string,
) {
  if (a.home) throw new Problem(400, 'The main account has no relay.')
  const row = a.row
  // A rotation the relay never confirmed keeps the secret it actually has.
  const previous =
    row.previous_secret && row.previous_until === null
      ? row.previous_secret
      : a.secret
        ? await seal(env, previousContext(row.id), a.secret)
        : null
  await db.run(
    "UPDATE accounts SET relay_secret=?, previous_secret=?, previous_until=NULL, status='{}', checked_at=NULL WHERE id=?",
    await seal(env, secretContext(row.id), createSecret()),
    previous,
    row.id,
  )
  await audit(db, actor, row.id, 'Relay secret rotated')
  if (row.managed && a.token)
    return deployRelay(db, env, await loadAccount(db, env, row.id), actor)
  return null
}

/**
 * Forgets an account. A relay powerbox deployed is deleted first; if that
 * fails it is left inert, because its secret no longer matches anything.
 */
export async function removeAccount(db: Store, a: Account, actor: string) {
  if (a.home) throw new Problem(400, 'The main account can’t be removed.')
  const [used] = await db.all<{ n: number }>(
    'SELECT count(*) n FROM domains WHERE account_id=?',
    a.id,
  )
  if (used?.n)
    throw new Problem(
      409,
      'Disconnect this account’s domains before removing it.',
    )
  let warning: string | null = null
  if (a.row.managed && a.token && a.cloudflareAccount) {
    try {
      await deleteRelay({
        apiToken: a.token,
        cloudflareAccount: a.cloudflareAccount,
        name: a.worker,
        relayId: a.id,
      })
    } catch (error) {
      warning =
        `The ${a.worker} Worker couldn’t be deleted` +
        (error instanceof Problem ? ' (' + error.message + ')' : '') +
        '. It no longer works, but you can delete it in Cloudflare.'
    }
  }
  await db.run('DELETE FROM accounts WHERE id=?', a.id)
  await audit(
    db,
    actor,
    a.id,
    'Account removed',
    warning ?? (a.row.managed ? 'Relay deleted' : undefined),
  )
  return warning
}

/** Text of the relay env file the owner saves as apps/relay/.env.<name>. */
export function relaySetup(env: Settings, a: Account) {
  if (a.home || a.row.managed) return null
  const name =
    a.label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || a.id
  return {
    name,
    file: [
      '# Wrangler credentials for this Cloudflare account',
      'CLOUDFLARE_API_TOKEN=',
      'CLOUDFLARE_ACCOUNT_ID=' + (a.cloudflareAccount ?? ''),
      '',
      'RELAY_WORKER=' + a.worker,
      'RELAY_ID=' + a.id,
      'RELAY_SECRET=' + (a.secret ?? ''),
      'POWERBOX_URL=' + powerboxOrigin(env),
      ...(a.row.fallback_forward
        ? ['FALLBACK_FORWARD=' + a.row.fallback_forward]
        : []),
      '',
    ].join('\n'),
    command: 'npm run relay:deploy -- ' + name,
  }
}

type RelayReply = {
  status: number
  data: unknown
  verified: boolean
  /** Which secret the relay answered with. */
  secret: 'current' | 'previous' | null
  text: string
}

async function relayCallWith(
  url: string,
  relayId: string,
  secret: string,
  path: string,
  body: Uint8Array<ArrayBuffer>,
) {
  const nonce = crypto.randomUUID()
  const headers = await signRequest({
    secret,
    relay: relayId,
    method: 'POST',
    path,
    body,
    nonce,
  })
  const res = await fetch(url + path, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body,
    redirect: 'manual',
    signal: AbortSignal.timeout(RELAY_TIMEOUT_MS),
  })
  const bytes = await readLimited(res.body, 64 * 1024)
  const verified =
    !!bytes &&
    (await verifyResponse(secret, nonce, res.status, res.headers, bytes))
  const text = bytes ? new TextDecoder().decode(bytes) : ''
  let data: unknown = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = text.slice(0, 200) || null
  }
  return { status: res.status, data, verified, text: text.slice(0, 200) }
}

/**
 * Calls the relay signed with the current secret. A relay that still has the
 * previous secret refuses with 401 before doing anything, so that one case is
 * safe to repeat with the previous secret, even for a send.
 */
async function relayCall(
  a: Account,
  path: string,
  payload: unknown,
): Promise<RelayReply> {
  if (!a.relay)
    throw new NotSent('Add the relay URL on the account page first.')
  const body = new Uint8Array(new TextEncoder().encode(JSON.stringify(payload)))
  const first = await relayCallWith(
    a.relay.url,
    a.id,
    a.relay.secret,
    path,
    body,
  )
  if (first.verified || first.status !== 401 || !a.relay.previous)
    return { ...first, secret: first.verified ? 'current' : null }
  const second = await relayCallWith(
    a.relay.url,
    a.id,
    a.relay.previous,
    path,
    body,
  )
  return { ...second, secret: second.verified ? 'previous' : null }
}

/** The relay's version: recorded at deploy, or from its last health check. */
export function relayVersionOf(row: AccountRow) {
  if (row.managed && row.relay_version) return row.relay_version
  try {
    const detail = (JSON.parse(row.status) as AccountChecks).relay?.detail ?? ''
    return /relay (\d+\.\d+\.\d+)/.exec(detail)?.[1] ?? null
  } catch {
    return null
  }
}
/** Whether version `a` is newer than `b`. */
const newer = (a: string, b: string) => {
  const x = a.split('.').map(Number),
    y = b.split('.').map(Number)
  for (let i = 0; i < 3; i++)
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0)
  return false
}

function relayTransport(a: Account): MailTransport {
  return {
    async send(message: OutgoingMessage) {
      if (!a.relay)
        throw new NotSent(
          `Finish connecting the ${a.label} relay before sending from it.`,
        )
      // Relays before 1.3.0 can't carry attachments or several recipients.
      const rich =
        !!message.attachments?.length ||
        !!message.cc?.length ||
        !!message.bcc?.length ||
        Array.isArray(message.to)
      const version = relayVersionOf(a.row)
      if (rich && (!version || newer('1.3.0', version)))
        throw new NotSent(
          `The ${a.label} relay${version ? ' (' + version + ')' : ''} is too old for attachments, Cc, Bcc or several recipients. Update it from its account page, then send again.`,
        )
      let reply: RelayReply
      try {
        reply = await relayCall(a, PATHS.send, {
          ...message,
          attachments: message.attachments?.map((f) => ({
            ...f,
            content: toBase64(f.content),
          })),
        })
      } catch (error) {
        if (error instanceof NotSent) throw error
        // The request may have reached the relay before the connection broke.
        throw new Error('The relay did not answer.')
      }
      const result = reply.data as Partial<SendResult> | null
      if (reply.verified && result?.ok && 'messageId' in result)
        return { messageId: String(result.messageId) }
      if (
        reply.verified &&
        result &&
        result.ok === false &&
        result.sent === false
      )
        throw new NotSent(
          result.error || 'The relay refused the message.',
          passes(result.code),
        )
      // The relay rejects a request it can't authenticate before doing
      // anything else, so an unsigned 401 also means nothing was sent.
      if (reply.status === 401)
        throw new NotSent(
          a.row.managed
            ? 'The relay rejected powerbox’s signature. Update the relay from its account page.'
            : 'The relay rejected powerbox’s signature. Deploy the relay again with the current RELAY_SECRET.',
        )
      // Cloudflare refuses Worker-to-Worker calls within one account before
      // the relay runs, so nothing was sent.
      if (reply.status === 404 && reply.text.includes('1042'))
        throw new NotSent(
          'This relay runs on the same Cloudflare account as powerbox.',
        )
      throw new Error(
        result && 'error' in result && result.error
          ? String(result.error)
          : 'The relay answered without confirming the send.',
      )
    },
  }
}

export function transportFor(env: Env, a: Account): MailTransport {
  return a.home ? cloudflareTransport(env.EMAIL) : relayTransport(a)
}

export function readiness(checks: AccountChecks) {
  const values = Object.values(checks).map((c) => c?.ok)
  if (!values.length) return 'unknown' as const
  if (values.every((v) => v === true)) return 'ready' as const
  if (values.some((v) => v === false)) return 'action' as const
  return 'unknown' as const
}

const day = 24 * 60 * 60 * 1000
const dateText = (ms: number) =>
  new Date(ms).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  })

async function tokenCheck(a: Account, db: Store): Promise<Check> {
  if (!a.token) return { ok: false, detail: 'No API token' }
  try {
    if (a.cloudflareAccount) {
      const { expiresAt } = await verifyToken(a.token, a.cloudflareAccount)
      if (expiresAt !== a.row.token_expires_at)
        await db.run(
          'UPDATE accounts SET token_expires_at=? WHERE id=?',
          expiresAt,
          a.id,
        )
      // Deploying and routing need these; report the first one missing.
      const probes: [string, string][] = [
        [
          'zones?per_page=5&account.id=' + a.cloudflareAccount,
          'the Zone Read permission',
        ],
        ...(!a.home
          ? [
              [
                // Listing scripts can succeed without account-level access;
                // reading the subdomain needs Workers Scripts on the account.
                'accounts/' + a.cloudflareAccount + '/workers/subdomain',
                'Workers Scripts: Edit as an account permission',
              ] as [string, string],
            ]
          : []),
      ]
      for (const [path, permission] of probes)
        await cloud(path, a.token).catch((error: unknown) => {
          throw new Problem(
            403,
            `The token is missing ${permission}` +
              (error instanceof CloudError && error.status !== 403
                ? ' (' + error.message + ')'
                : '') +
              '.',
          )
        })
      if (expiresAt !== null && expiresAt - Date.now() < 7 * day)
        return {
          ok: expiresAt > Date.now() ? null : false,
          detail:
            expiresAt > Date.now()
              ? 'API token expires ' +
                dateText(expiresAt) +
                '. Replace it soon.'
              : 'API token expired. Replace it.',
        }
      return {
        ok: true,
        detail:
          'API token works' +
          (expiresAt ? ' · expires ' + dateText(expiresAt) : ''),
      }
    }
    await cloud('zones?per_page=1', a.token)
    return { ok: true, detail: 'API token works' }
  } catch (error) {
    return {
      ok: false,
      detail: error instanceof Problem ? error.message : 'API token failed',
    }
  }
}

/** Tests the account's token and, for extra accounts, its relay both ways. */
export async function checkAccount(db: Store, env: Settings, a: Account) {
  const checks: AccountChecks = {}
  if (a.token) checks.token = await tokenCheck(a, db)
  if (a.home) {
    checks.sending = env.EMAIL
      ? { ok: true, detail: 'Email Sending binding present' }
      : { ok: false, detail: 'The Worker has no EMAIL binding' }
  } else if (!a.relay) {
    checks.relay = {
      ok: false,
      detail: a.token
        ? 'Deploy the relay.'
        : 'Deploy the relay, then add its URL here.',
    }
  } else {
    let reply: RelayReply | null = null
    try {
      reply = await relayCall(a, PATHS.health, {})
    } catch {
      checks.relay = {
        ok: false,
        detail: 'The relay is unreachable or timed out. Check the URL.',
      }
    }
    const redeploy = a.row.managed
      ? 'Update the relay.'
      : 'Deploy it again so it has this RELAY_ID and RELAY_SECRET.'
    if (reply && !reply.verified) {
      const detail =
        reply.status === 404 && reply.text.includes('1042')
          ? 'Cloudflare error 1042: this relay runs on the same Cloudflare account as powerbox. Use the main account for this account’s domains.'
          : reply.status === 401
            ? 'The relay rejected the signature. ' + redeploy
            : reply.status === 503
              ? 'The relay is missing its secrets: ' + String(reply.data ?? '')
              : reply.status === 404
                ? 'No relay answered at this URL' +
                  (a.row.managed ? ' yet. Check again in a minute.' : '.')
                : `The relay answered ${reply.status} without a valid signature.`
      checks.relay = { ok: false, detail }
    }
    if (reply?.verified) {
      const report = reply.data as HealthReport
      const outdated = a.row.managed && a.row.relay_hash !== RELEASE.hash
      checks.relay =
        reply.secret === 'previous'
          ? {
              ok: false,
              detail: 'The relay still has the old secret. ' + redeploy,
            }
          : {
              ok: true,
              detail:
                `Connected · relay ${report.version}` +
                (outdated ? ` · ${RELEASE.version} available` : ''),
            }
      checks.sending = report.sending
        ? { ok: true, detail: 'Email Sending binding present' }
        : { ok: false, detail: 'The relay has no EMAIL binding. ' + redeploy }
      const expected = powerboxOrigin(env)
      checks.origin =
        !expected || report.powerbox === expected
          ? { ok: true, detail: 'Relay points to ' + report.powerbox }
          : {
              ok: false,
              detail: `Relay delivers to ${report.powerbox}, not ${expected}. ${a.row.managed ? 'Update the relay.' : 'Fix POWERBOX_URL.'}`,
            }
      checks.inbound = report.inbound
      // The relay has the new secret, so the old one only covers deliveries
      // already in flight.
      if (reply.secret === 'current' && a.row.previous_secret) {
        if (a.row.previous_until === null)
          await db.run(
            'UPDATE accounts SET previous_until=? WHERE id=? AND previous_until IS NULL',
            Date.now() + ROTATION_GRACE_MS,
            a.id,
          )
        else if (a.row.previous_until <= Date.now())
          await db.run(
            'UPDATE accounts SET previous_secret=NULL, previous_until=NULL WHERE id=? AND previous_until<=?',
            a.id,
            Date.now(),
          )
      }
    }
  }
  await db.run(
    'UPDATE accounts SET status=?, checked_at=? WHERE id=?',
    JSON.stringify(checks),
    Date.now(),
    a.id,
  )
  return checks
}

/** The relay part of a domain's receiving checks, from the account's last check. */
export function relayCheck(row: AccountRow): Check | undefined {
  if (row.id === HOME) return undefined
  const checks = JSON.parse(row.status) as AccountChecks
  if (!row.relay_url)
    return { ok: false, detail: `Connect the ${row.label} relay first` }
  if (!row.checked_at) return { ok: null, detail: 'Relay not checked yet' }
  if (checks.relay?.ok && checks.inbound?.ok && checks.origin?.ok !== false)
    return { ok: true, detail: 'Relay on ' + row.label + ' is connected' }
  return {
    ok: false,
    detail:
      (checks.inbound?.ok === false && checks.inbound.detail) ||
      checks.relay?.detail ||
      checks.origin?.detail ||
      'Relay needs attention',
  }
}

export function accountSummary(
  env: Settings,
  row: AccountRow,
  domains: number,
) {
  const home = row.id === HOME
  const checks = JSON.parse(row.status) as AccountChecks
  return {
    id: row.id,
    label: row.label,
    home,
    worker: home
      ? env.WORKER_NAME || 'powerbox'
      : row.worker || DEFAULT_RELAY_WORKER,
    relayUrl: row.relay_url,
    automated: home ? !!env.CF_API_TOKEN || !!row.api_token : !!row.api_token,
    tokenFromEnv: home && !!env.CF_API_TOKEN,
    cloudflareAccount: (home && env.CF_ACCOUNT_ID) || row.cloudflare_account,
    managed: !!row.managed,
    relayVersion: row.relay_version,
    updateAvailable: !!row.managed && row.relay_hash !== RELEASE.hash,
    latestVersion: RELEASE.version,
    rotating: previousValid(row) && row.previous_until === null,
    fallback: row.fallback_forward,
    tokenExpiresAt: row.token_expires_at,
    state:
      home && !Object.keys(checks).length
        ? ('ready' as const)
        : !home && !row.relay_url
          ? ('action' as const)
          : readiness(checks),
    checkedAt: row.checked_at,
    lastInboundAt: row.last_inbound_at,
    domains,
  }
}
