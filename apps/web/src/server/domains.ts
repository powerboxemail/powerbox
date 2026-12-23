import type { Store } from '@powerbox/storage'
import { Problem, type Settings } from './access'
import type { Account } from './accounts'
import { cloud } from './cloudflare'

export type Check = { ok: boolean | null; detail: string }
export type Checks = Partial<
  Record<
    | 'mx'
    | 'spf'
    | 'routing'
    | 'catchAll'
    | 'bounce'
    | 'dkim'
    | 'sending'
    | 'dmarc'
    | 'tlsrpt'
    | 'relay',
    Check
  >
>
export type DomainRow = {
  name: string
  zone_id: string | null
  zone_name: string | null
  catch_all: number
  sending_id: string | null
  checks: string
  checked_at: number | null
  created_at: number
  account_id: string
}
export type DnsRecord = {
  type: 'MX' | 'TXT' | 'CNAME'
  name: string
  content: string
  priority?: string
  purpose: string
}

const ROUTES = [
  'route1.mx.cloudflare.net',
  'route2.mx.cloudflare.net',
  'route3.mx.cloudflare.net',
]
const SPF = 'v=spf1 include:_spf.mx.cloudflare.net ~all'
export const hostname =
  /^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/

export const simulated = (row: Pick<DomainRow, 'zone_id'>) =>
  row.zone_id === 'local'

export async function seedDomains(db: Store, env: Settings) {
  const entries = (env.MAIL_DOMAINS || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
  for (const entry of entries) {
    const [name, zone] = entry.split('=')
    if (!hostname.test(name)) continue
    await db.run(
      `INSERT INTO domains(name,zone_id,zone_name,created_at) VALUES (?,?,?,?)
      ON CONFLICT(name) DO UPDATE SET zone_id=excluded.zone_id, zone_name=excluded.zone_name, checked_at=NULL
      WHERE domains.zone_id IS NULL AND excluded.zone_id IS NOT NULL`,
      name,
      zone || null,
      zone === 'local' ? name : null,
      Date.now(),
    )
  }
}

export async function findZone(
  domain: string,
  apiToken: string,
  cloudflareAccount?: string | null,
) {
  const labels = domain.split('.')
  for (let i = 0; i < labels.length - 1; i++) {
    const candidate = labels.slice(i).join('.')
    const [zone] = await cloud<{ id: string; name: string }[]>(
      'zones?name=' +
        encodeURIComponent(candidate) +
        (cloudflareAccount ? '&account.id=' + cloudflareAccount : ''),
      apiToken,
    )
    if (zone) return zone
  }
  return null
}

export async function lookup(name: string, type: 'MX' | 'TXT' | 'CNAME') {
  try {
    const res = await fetch(
      'https://cloudflare-dns.com/dns-query?' +
        new URLSearchParams({ name, type }),
      { headers: { accept: 'application/dns-json' } },
    )
    const data = (await res.json()) as {
      Answer?: { type: number; data: string }[]
    }
    const code = type === 'MX' ? 15 : type === 'TXT' ? 16 : 5
    return (data.Answer ?? [])
      .filter((a) => a.type === code)
      .map((a) =>
        type === 'TXT'
          ? a.data.replace(/"\s*"/g, '').replace(/^"|"$/g, '')
          : type === 'MX'
            ? a.data.split(/\s+/).pop()!.replace(/\.$/, '').toLowerCase()
            : a.data.trim().replace(/\.$/, '').toLowerCase(),
      )
  } catch {
    return null
  }
}

export function records(domain: string, report?: string): DnsRecord[] {
  return [
    ...ROUTES.map((content) => ({
      type: 'MX' as const,
      name: domain,
      content,
      priority: 'Set by Cloudflare',
      purpose: 'receiving',
    })),
    { type: 'TXT', name: domain, content: SPF, purpose: 'receiving' },
    ...ROUTES.map((content) => ({
      type: 'MX' as const,
      name: 'cf-bounce.' + domain,
      content,
      priority: 'Set by Cloudflare',
      purpose: 'sending',
    })),
    {
      type: 'TXT',
      name: 'cf-bounce.' + domain,
      content: SPF,
      purpose: 'sending',
    },
    {
      type: 'TXT',
      name: 'cf-bounce._domainkey.' + domain,
      content: 'DKIM key shown by Cloudflare when you enable sending',
      purpose: 'sending',
    },
    {
      type: 'TXT',
      name: '_dmarc.' + domain,
      content: dmarc(report),
      purpose: 'security',
    },
  ]
}

const dmarc = (report?: string) =>
  'v=DMARC1; p=none;' + (report ? ' rua=mailto:' + report + ';' : '')

const has = (list: string[] | null, test: (v: string) => boolean): Check =>
  list === null
    ? { ok: null, detail: 'DNS lookup failed. Try again.' }
    : list.some(test)
      ? { ok: true, detail: 'Found' }
      : { ok: false, detail: 'Not found' }

export async function checkDomain(
  db: Store,
  row: DomainRow,
  account: Account,
): Promise<Checks> {
  const d = row.name
  let checks: Checks
  if (simulated(row)) {
    const ok = { ok: true, detail: 'Simulated locally' }
    checks = {
      mx: ok,
      spf: ok,
      routing: ok,
      catchAll: row.catch_all ? ok : { ok: false, detail: 'Off' },
      bounce: ok,
      dkim: ok,
      sending: ok,
      dmarc: ok,
      tlsrpt: { ok: false, detail: 'Not published' },
    }
  } else {
    const [mx, txt, bounceMx, bounceTxt, dkim, ownDmarc, tlsrpt] =
      await Promise.all([
        lookup(d, 'MX'),
        lookup(d, 'TXT'),
        lookup('cf-bounce.' + d, 'MX'),
        lookup('cf-bounce.' + d, 'TXT'),
        lookup('cf-bounce._domainkey.' + d, 'TXT'),
        lookup('_dmarc.' + d, 'TXT'),
        lookup('_smtp._tls.' + d, 'TXT'),
      ])
    const parentDmarc =
      ownDmarc && !ownDmarc.length && row.zone_name && row.zone_name !== d
        ? await lookup('_dmarc.' + row.zone_name, 'TXT')
        : null
    const allMx = (mx ?? []).filter((v) => v && v !== '.')
    const nullMx = !!mx?.length && !allMx.length
    checks = {
      mx:
        mx === null
          ? { ok: null, detail: 'DNS lookup failed. Try again.' }
          : ROUTES.every((r) => allMx.includes(r))
            ? { ok: true, detail: 'Points to Cloudflare Email Routing' }
            : nullMx
              ? {
                  ok: false,
                  detail: 'Domain publishes a null MX and refuses mail',
                }
              : allMx.length
                ? {
                    ok: false,
                    detail: 'MX points elsewhere: ' + allMx.join(', '),
                  }
                : { ok: false, detail: 'No MX records' },
      spf: has(txt, (v) => v.includes('include:_spf.mx.cloudflare.net')),
      bounce:
        bounceMx === null || bounceTxt === null
          ? { ok: null, detail: 'DNS lookup failed. Try again.' }
          : bounceMx.some((v) => ROUTES.includes(v)) &&
              bounceTxt.some((v) =>
                v.includes('include:_spf.mx.cloudflare.net'),
              )
            ? { ok: true, detail: 'Bounce MX and SPF found' }
            : { ok: false, detail: 'Bounce records missing' },
      dkim: has(dkim, (v) =>
        /\bp=[A-Za-z0-9+/]{40,}/.test(v.replace(/\s/g, '')),
      ),
      dmarc: has([...(ownDmarc ?? []), ...(parentDmarc ?? [])], (v) =>
        v.startsWith('v=DMARC1'),
      ),
      tlsrpt: has(tlsrpt, (v) => v.startsWith('v=TLSRPTv1')),
    }
    const apiToken = account.token
    if (apiToken && row.zone_id) {
      const apex = row.zone_name === d
      const [routing, catchAll, sending] = await Promise.all([
        apex
          ? cloud<{ enabled: boolean; status: string }>(
              'zones/' + row.zone_id + '/email/routing',
              apiToken,
            ).catch(() => null)
          : null,
        apex
          ? cloud<{
              enabled: boolean
              actions: { type: string; value?: string[] }[]
            }>(
              'zones/' + row.zone_id + '/email/routing/rules/catch_all',
              apiToken,
            ).catch(() => null)
          : null,
        sendingDomains(row.zone_id, apiToken).catch(() => null),
      ])
      if (routing)
        checks.routing = {
          ok: routing.enabled && routing.status === 'ready',
          detail: routing.enabled ? 'Status: ' + routing.status : 'Disabled',
        }
      if (catchAll) {
        const ours =
          catchAll.enabled &&
          catchAll.actions.some(
            (a) => a.type === 'worker' && a.value?.includes(account.worker),
          )
        checks.catchAll = {
          ok: ours,
          detail: ours ? 'Delivers to powerbox' : 'Off',
        }
        if (!!row.catch_all !== ours)
          await db.run(
            'UPDATE domains SET catch_all=? WHERE name=?',
            ours ? 1 : 0,
            d,
          )
      }
      const match = sending && findSending(sending, d)
      if (sending)
        checks.sending = match?.enabled
          ? { ok: true, detail: 'Enabled in Email Sending' }
          : { ok: false, detail: 'Not onboarded' }
      if (match && match.tag !== row.sending_id)
        await db.run(
          'UPDATE domains SET sending_id=? WHERE name=?',
          match.tag,
          d,
        )
      // Public resolvers cache "no such record" for up to the zone's negative
      // TTL (often 30 minutes), so a record powerbox just published can look
      // missing. Cloudflare's DNS API is authoritative; trust it for these.
      const published = async (name: string, prefix: string) =>
        (
          await cloud<{ content: string }[]>(
            `zones/${row.zone_id}/dns_records?type=TXT&name=${encodeURIComponent(name)}`,
            apiToken,
          ).catch(() => [])
        ).some((r) => r.content.replace(/"/g, '').startsWith(prefix))
      const pending = {
        ok: true,
        detail: 'Published. Public DNS can take up to 30 minutes to show it',
      }
      const [dmarcLive, tlsLive] = await Promise.all([
        checks.dmarc?.ok === false
          ? published('_dmarc.' + d, 'v=DMARC1')
          : false,
        checks.tlsrpt?.ok === false
          ? published('_smtp._tls.' + d, 'v=TLSRPTv1')
          : false,
      ])
      if (dmarcLive) checks.dmarc = pending
      if (tlsLive) checks.tlsrpt = pending
    }
  }
  await db.run(
    'UPDATE domains SET checks=?, checked_at=? WHERE name=?',
    JSON.stringify(checks),
    Date.now(),
    d,
  )
  return checks
}

export function summarize(checks: Checks) {
  const state = (...keys: (keyof Checks)[]) => {
    const values = keys.map((k) => checks[k]?.ok).filter((v) => v !== undefined)
    if (!values.length) return 'unknown'
    if (values.every((v) => v === true)) return 'ready'
    if (values.some((v) => v === null)) return 'unknown'
    return 'action'
  }
  return {
    receiving: state('mx', 'spf', 'routing', 'relay'),
    sending: state('bounce', 'dkim', 'sending'),
    security: state('dmarc'),
  }
}

async function ensureRecord(
  zone: string,
  apiToken: string,
  record: { type: string; name: string; content: string; priority?: number },
) {
  const existing = await cloud<{ content: string }[]>(
    `zones/${zone}/dns_records?type=${record.type}&name=${encodeURIComponent(record.name)}`,
    apiToken,
  )
  if (existing.some((r) => r.content.replace(/"/g, '') === record.content))
    return
  if (record.type === 'TXT' && existing.length && /^v=/.test(record.content)) {
    const prefix = record.content.split(/[;\s]/)[0]
    if (existing.some((r) => r.content.replace(/"/g, '').startsWith(prefix)))
      throw new Problem(
        409,
        `${record.name} already has a ${prefix} record. Review it in Cloudflare DNS.`,
      )
  }
  await cloud(`zones/${zone}/dns_records`, apiToken, {
    body: { ...record, ttl: 1 },
  })
}

export async function enableReceiving(row: DomainRow, apiToken: string) {
  if (row.zone_name !== row.name)
    throw new Problem(
      400,
      `Turn on Email Routing for ${row.name} under ${row.zone_name} → Email → Email Routing → Settings → Subdomains in the Cloudflare dashboard, then check again.`,
    )
  await cloud(`zones/${row.zone_id}/email/routing/dns`, apiToken, { body: {} })
}

type SendingDomain = { name: string; enabled: boolean; tag: string }
const bare = (name: string) => name.trim().toLowerCase().replace(/\.$/, '')

/** Every sending domain on a zone, across pages. */
export async function sendingDomains(zone: string, apiToken: string) {
  const found: SendingDomain[] = []
  for (let page = 1; page <= 10; page++) {
    const batch = await cloud<SendingDomain[]>(
      `zones/${zone}/email/sending/subdomains?per_page=50&page=${page}`,
      apiToken,
    )
    found.push(...(batch ?? []))
    if (!batch || batch.length < 50) break
  }
  return found
}

export const findSending = (list: SendingDomain[], domain: string) =>
  list.find((s) => bare(s.name) === bare(domain))

/** DNS record names from Email Sending may be relative or `@` for the apex. */
function absolute(name: string, zone: string) {
  const n = bare(name)
  if (n === '@' || n === '') return zone
  return n === zone || n.endsWith('.' + zone) ? n : n + '.' + zone
}

export async function enableSending(
  db: Store,
  row: DomainRow,
  apiToken: string,
) {
  let sending: SendingDomain
  try {
    // Creating also re-enables a sending domain that was turned off.
    sending = await cloud<SendingDomain>(
      `zones/${row.zone_id}/email/sending/subdomains`,
      apiToken,
      { body: { name: row.name } },
    )
  } catch (error) {
    // The domain may already be onboarded, for example from the dashboard.
    if (!(error instanceof Problem) || error.status === 403) throw error
    const existing = findSending(
      await sendingDomains(row.zone_id!, apiToken),
      row.name,
    )
    if (!existing)
      throw new Problem(
        409,
        `${error.message} ${row.name} isn’t listed under Email Sending for its zone, though. Check Email Service → Email Sending in the Cloudflare dashboard.`,
      )
    sending = existing.enabled
      ? existing
      : await cloud<SendingDomain>(
          `zones/${row.zone_id}/email/sending/subdomains/${existing.tag}`,
          apiToken,
          { method: 'PATCH', body: { enabled: true } },
        )
  }
  await db.run(
    'UPDATE domains SET sending_id=? WHERE name=?',
    sending.tag,
    row.name,
  )
  const expected = await cloud<
    { type: string; name: string; content: string; priority?: number }[]
  >(
    `zones/${row.zone_id}/email/sending/subdomains/${sending.tag}/dns`,
    apiToken,
  ).catch(() => [])
  for (const record of expected) {
    if (!['MX', 'TXT'].includes(record.type) || !record.content) continue
    try {
      await ensureRecord(row.zone_id!, apiToken, {
        type: record.type,
        name: absolute(record.name, row.zone_name ?? row.name),
        content: record.content.replace(/"/g, ''),
        ...(record.priority !== undefined ? { priority: record.priority } : {}),
      })
    } catch (error) {
      // Email Routing locks a zone's MX records and manages them itself, so
      // those are left to Cloudflare. The domain checks show if one is missing.
      const locked =
        record.type === 'MX' &&
        error instanceof Problem &&
        /managed by Email Routing/i.test(error.message)
      if (!locked) throw error
    }
  }
}

export async function setCatchAll(
  row: DomainRow,
  enabled: boolean,
  account: Account,
  apiToken: string,
) {
  if (row.zone_name !== row.name)
    throw new Problem(
      400,
      'Catch-all applies to a whole zone. Create individual addresses for subdomains.',
    )
  await cloud(`zones/${row.zone_id}/email/routing/rules/catch_all`, apiToken, {
    method: 'PUT',
    body: {
      name: 'powerbox catch-all',
      enabled,
      matchers: [{ type: 'all' }],
      actions: enabled
        ? [{ type: 'worker', value: [account.worker] }]
        : [{ type: 'drop' }],
    },
  })
}

export async function publishDmarc(
  row: DomainRow,
  apiToken: string,
  report?: string,
) {
  await ensureRecord(row.zone_id!, apiToken, {
    type: 'TXT',
    name: '_dmarc.' + row.name,
    content: dmarc(report),
  })
}

export async function publishTlsReporting(
  row: DomainRow,
  address: string,
  apiToken: string,
) {
  await ensureRecord(row.zone_id!, apiToken, {
    type: 'TXT',
    name: '_smtp._tls.' + row.name,
    content: 'v=TLSRPTv1; rua=mailto:' + address,
  })
}

export async function provisionRoute(
  address: string,
  row: DomainRow,
  account: Account,
) {
  const apiToken = account.token
  if (!apiToken || !row.zone_id || simulated(row)) return null
  const name = account.worker
  const path = 'zones/' + row.zone_id + '/email/routing/rules'
  type Rule = {
    id: string
    enabled: boolean
    matchers: { field?: string; value?: string }[]
    actions: { type: string; value?: string[] }[]
  }
  for (let page = 1; ; page++) {
    const matches = await cloud<Rule[]>(
      path + '?per_page=50&page=' + page,
      apiToken,
    )
    const existing = matches.find((rule) =>
      rule.matchers.some(
        (m) => m.field === 'to' && m.value?.toLowerCase() === address,
      ),
    )
    if (existing) {
      if (
        existing.enabled &&
        existing.actions.some(
          (a) => a.type === 'worker' && a.value?.includes(name),
        )
      )
        return existing.id
      throw new Problem(
        409,
        'This address already has a different routing rule in Cloudflare.',
      )
    }
    if (matches.length < 50) break
  }
  return (
    await cloud<Rule>(path, apiToken, {
      body: {
        name: 'powerbox ' + address,
        enabled: true,
        matchers: [{ type: 'literal', field: 'to', value: address }],
        actions: [{ type: 'worker', value: [name] }],
      },
    })
  ).id
}

export async function changeConfiguration<T>(
  db: Store,
  resource: string,
  change: () => Promise<T>,
) {
  const lease = crypto.randomUUID(),
    now = Date.now()
  const claimed = await db.run(
    `INSERT INTO config_leases VALUES (?,?,?)
    ON CONFLICT(resource) DO UPDATE SET token=excluded.token, expires_at=excluded.expires_at
    WHERE config_leases.expires_at<=?`,
    resource,
    lease,
    now + 300000,
    now,
  )
  if (!claimed)
    throw new Problem(
      409,
      'A change is already in progress. Try again shortly.',
    )
  try {
    return await change()
  } finally {
    await db.run(
      'DELETE FROM config_leases WHERE resource=? AND token=?',
      resource,
      lease,
    )
  }
}
