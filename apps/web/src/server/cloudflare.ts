import { Problem } from './access'

/**
 * Cloudflare API client. Every call has a timeout. Reads and idempotent
 * writes (GET, PUT, DELETE) retry briefly on rate limits, server errors and
 * network failures; POSTs never retry, so nothing is created twice. Tokens
 * only ever travel in the Authorization header and never appear in errors.
 */
const API = 'https://api.cloudflare.com/client/v4/'
const TIMEOUT_MS = 20_000
const RETRY_MS = [400, 1500]

type Envelope<T> = {
  success?: boolean
  result: T
  result_info?: { page: number; total_pages?: number }
  errors?: { code: number; message: string }[]
}

export class CloudError extends Problem {
  constructor(
    status: number,
    message: string,
    public code?: number,
    public httpStatus?: number,
  ) {
    super(status, message)
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function request<T>(
  path: string,
  apiToken: string,
  init: { method?: string; body?: object | FormData } = {},
): Promise<Envelope<T>> {
  const method = init.method ?? (init.body ? 'POST' : 'GET')
  const retryable = method !== 'POST'
  const form = init.body instanceof FormData
  for (let attempt = 0; ; attempt++) {
    let res: Response
    try {
      res = await fetch(API + path, {
        method,
        headers: {
          Authorization: 'Bearer ' + apiToken,
          ...(init.body && !form ? { 'Content-Type': 'application/json' } : {}),
        },
        body: form
          ? (init.body as FormData)
          : init.body
            ? JSON.stringify(init.body)
            : undefined,
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
    } catch (error) {
      if (retryable && attempt < RETRY_MS.length) {
        await sleep(RETRY_MS[attempt])
        continue
      }
      throw new CloudError(
        502,
        error instanceof Error && error.name === 'TimeoutError'
          ? 'Cloudflare did not answer in time. Try again.'
          : 'Cloudflare could not be reached. Try again.',
      )
    }
    if (
      retryable &&
      (res.status === 429 || res.status >= 500) &&
      attempt < RETRY_MS.length
    ) {
      await res.body?.cancel().catch(() => {})
      await sleep(RETRY_MS[attempt])
      continue
    }
    const data = (await res.json().catch(() => null)) as Envelope<T> | null
    if (!res.ok || !data?.success) {
      const first = data?.errors?.[0]
      throw new CloudError(
        res.status === 401 || res.status === 403
          ? 403
          : res.status === 404
            ? 404
            : 502,
        first?.message
          ? 'Cloudflare: ' + first.message.trim().replace(/\.?$/, '.')
          : res.status === 401 || res.status === 403
            ? 'Cloudflare refused the request. Check the API token permissions.'
            : 'Cloudflare could not complete the change.',
        first?.code,
        res.status,
      )
    }
    return data
  }
}

/**
 * Runs one step of a multi-step change and, if Cloudflare refuses it, says
 * which step failed and which token permission it needs.
 */
async function step<T>(
  label: string,
  permission: string,
  work: () => Promise<T>,
) {
  try {
    return await work()
  } catch (error) {
    if (error instanceof CloudError && error.status === 403)
      throw new CloudError(
        403,
        `Cloudflare refused to ${label} (${error.message.replace(/^Cloudflare: /, '').replace(/\.$/, '')}). Give the token ${permission} on this account, including it under Account Resources.`,
        error.code,
        error.httpStatus,
      )
    if (error instanceof CloudError)
      throw new CloudError(
        error.status,
        `Couldn’t ${label}: ${error.message.replace(/^Cloudflare: /, '')}`,
        error.code,
        error.httpStatus,
      )
    throw error
  }
}

export async function cloud<T>(
  path: string,
  apiToken: string,
  init: { method?: string; body?: object | FormData } = {},
): Promise<T> {
  return (await request<T>(path, apiToken, init)).result
}

/** Every page of a paginated list, up to `max` pages. */
async function all<T>(path: string, apiToken: string, max = 10) {
  const items: T[] = []
  for (let page = 1; page <= max; page++) {
    const sep = path.includes('?') ? '&' : '?'
    const data = await request<T[]>(
      path + sep + 'per_page=50&page=' + page,
      apiToken,
    )
    items.push(...(data.result ?? []))
    const total = data.result_info?.total_pages
    if (!total || page >= total || (data.result ?? []).length < 50) break
  }
  return items
}

export type CloudAccount = { id: string; name: string }

/** The Cloudflare accounts a token can act on. */
export async function listAccounts(apiToken: string) {
  try {
    const accounts = await all<CloudAccount>('accounts', apiToken, 4)
    return accounts.map((a) => ({ id: a.id, name: a.name }))
  } catch (error) {
    if (error instanceof CloudError && error.status === 403)
      throw new Problem(
        400,
        'That API token was refused. Check that it is active and copied in full.',
      )
    throw error
  }
}

/** Status and expiry of a token, whether it belongs to a user or an account. */
export async function verifyToken(apiToken: string, cloudflareAccount: string) {
  type Verified = { status: string; expires_on?: string }
  // Account-owned and user tokens verify at different endpoints. If neither
  // answers, the token still works (the caller proved that), and only its
  // expiry date is unknown.
  const result = await cloud<Verified>(
    'accounts/' + cloudflareAccount + '/tokens/verify',
    apiToken,
  )
    .catch(() => cloud<Verified>('user/tokens/verify', apiToken))
    .catch(() => null)
  if (!result) return { expiresAt: null }
  if (result.status !== 'active')
    throw new Problem(400, 'That API token is ' + result.status + '.')
  return {
    expiresAt: result.expires_on ? Date.parse(result.expires_on) : null,
  }
}

export async function workersSubdomain(
  apiToken: string,
  cloudflareAccount: string,
) {
  const result = await cloud<{ subdomain: string }>(
    'accounts/' + cloudflareAccount + '/workers/subdomain',
    apiToken,
  ).catch((error: unknown) => {
    if (error instanceof CloudError && error.status === 404) return null
    throw error
  })
  return result?.subdomain || null
}

/**
 * Whether Powerbox itself runs on `cloudflareAccount`. Workers on one account
 * can't fetch each other over the internet (Cloudflare error 1042), so that
 * account must use Powerbox's own bindings instead of a relay.
 */
export async function hostsPowerbox(
  apiToken: string,
  cloudflareAccount: string,
  origin: string,
  worker: string,
) {
  const host = new URL(origin).hostname
  const dev = /^([^.]+)\.([^.]+)\.workers\.dev$/.exec(host)
  if (dev) {
    if (dev[1] !== worker) return false
    // An account whose subdomain can't be read isn't Powerbox's own: with a
    // token that works there, Powerbox's account always has one. A wrong
    // answer is still caught later by the relay's Cloudflare error 1042.
    const subdomain = await workersSubdomain(apiToken, cloudflareAccount).catch(
      () => null,
    )
    return subdomain === dev[2]
  }
  const domains = await cloud<{ hostname: string; service: string }[]>(
    'accounts/' +
      cloudflareAccount +
      '/workers/domains?hostname=' +
      encodeURIComponent(host),
    apiToken,
  ).catch(() => [])
  return domains.some((d) => d.hostname === host && d.service === worker)
}

type Script = { id: string; tags?: string[] | null }

/** The tag that marks a relay as deployed for one Powerbox account record. */
export const relayTag = (id: string) => 'powerbox-relay-' + id.toLowerCase()

export async function findScript(
  apiToken: string,
  cloudflareAccount: string,
  name: string,
) {
  const scripts = await all<Script>(
    'accounts/' + cloudflareAccount + '/workers/scripts',
    apiToken,
  )
  return scripts.find((s) => s.id === name) ?? null
}

/** The relay can't get an address until the owner supplies the subdomain. */
export class SubdomainNeeded extends Problem {
  constructor(message: string) {
    super(409, message)
  }
}

export const subdomainPattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

export type RelayRelease = {
  version: string
  hash: string
  compatibilityDate: string
  script: string
}

/**
 * Uploads the relay with its secrets in one request, so a new version and its
 * configuration go live together, then turns on its workers.dev URL.
 */
export async function uploadRelay(options: {
  apiToken: string
  cloudflareAccount: string
  name: string
  release: RelayRelease
  relayId: string
  secrets: Record<string, string>
  /** The account's workers.dev subdomain, for tokens that can't read it. */
  subdomain?: string | null
}) {
  const { apiToken, cloudflareAccount, name, release } = options
  const base = 'accounts/' + cloudflareAccount + '/workers/scripts/' + name
  // Check everything that can fail before changing anything. Listing Workers
  // first separates a missing permission from a missing workers.dev subdomain.
  const existing = await step(
    'list the account’s Workers',
    'Workers Scripts: Edit',
    () => findScript(apiToken, cloudflareAccount, name),
  )
  // Some tokens can manage Workers but not read the account's subdomain. The
  // owner can then supply it; a wrong one just fails the signed health check.
  let refused = false
  const found = await workersSubdomain(apiToken, cloudflareAccount).catch(
    (error: unknown) => {
      if (error instanceof CloudError && error.status === 403) {
        refused = true
        return null
      }
      throw error
    },
  )
  const subdomain = found || options.subdomain || null
  if (!subdomain)
    throw new SubdomainNeeded(
      refused
        ? 'Cloudflare won’t tell Powerbox this account’s workers.dev subdomain. Enter it under workers.dev subdomain, for example my-team for my-team.workers.dev, then deploy again.'
        : 'This Cloudflare account has no workers.dev subdomain yet. In its dashboard, open Workers & Pages and set one up, then deploy again.',
    )
  if (existing && !existing.tags?.includes(relayTag(options.relayId)))
    throw new Problem(
      409,
      `A Worker named ${name} already exists on this Cloudflare account and wasn’t deployed by Powerbox for it. Choose another relay name.`,
    )
  const metadata = {
    main_module: 'relay.mjs',
    compatibility_date: release.compatibilityDate,
    bindings: [
      { type: 'send_email', name: 'EMAIL' },
      ...Object.entries(options.secrets).map(([key, text]) => ({
        type: 'secret_text',
        name: key,
        text,
      })),
    ],
    tags: ['powerbox-relay', relayTag(options.relayId)],
    observability: {
      enabled: true,
      logs: { enabled: true, invocation_logs: false },
    },
  }
  const form = new FormData()
  form.append(
    'metadata',
    new Blob([JSON.stringify(metadata)], { type: 'application/json' }),
  )
  form.append(
    'relay.mjs',
    new Blob([release.script], { type: 'application/javascript+module' }),
    'relay.mjs',
  )
  await step('upload the relay Worker', 'Workers Scripts: Edit', () =>
    cloud(base, apiToken, { method: 'PUT', body: form }),
  )
  await step(
    'turn on the relay’s workers.dev URL',
    'Workers Scripts: Edit',
    () =>
      cloud(base + '/subdomain', apiToken, {
        method: 'POST',
        body: { enabled: true, previews_enabled: false },
      }),
  )
  return 'https://' + name + '.' + subdomain + '.workers.dev'
}

/** Deletes a relay Powerbox deployed. A relay that's already gone is fine. */
export async function deleteRelay(options: {
  apiToken: string
  cloudflareAccount: string
  name: string
  relayId: string
}) {
  const existing = await findScript(
    options.apiToken,
    options.cloudflareAccount,
    options.name,
  )
  if (!existing) return
  if (!existing.tags?.includes(relayTag(options.relayId)))
    throw new Problem(
      409,
      `The ${options.name} Worker wasn’t deployed by Powerbox, so it was left in place.`,
    )
  await cloud(
    'accounts/' +
      options.cloudflareAccount +
      '/workers/scripts/' +
      options.name +
      '?force=true',
    options.apiToken,
    { method: 'DELETE' },
  )
}
