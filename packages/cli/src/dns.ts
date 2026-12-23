export type DnsMode = 'cloud' | 'cloudflare'

export interface DnsRecordSpec {
  type: 'MX' | 'TXT' | 'CNAME'
  host: string
  value: string
  priority?: number
  purpose: string
}

export interface DnsCheckResult {
  record: DnsRecordSpec
  ok: boolean
  observed: string[]
}

export interface DnsResolver {
  resolveMx(hostname: string): Promise<Array<{ exchange: string; priority: number }>>
  resolveTxt(hostname: string): Promise<string[][]>
  resolveCname(hostname: string): Promise<string[]>
}

const DOMAIN_RE =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i

export function normalizeDomain(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/\.$/, '')
  if (!DOMAIN_RE.test(cleaned)) {
    throw new Error(`Invalid domain name: "${raw}"`)
  }
  return cleaned
}

export function requiredDnsRecords(
  rawDomain: string,
  mode: DnsMode = 'cloud',
  dkimTokens: string[] = ['pb1', 'pb2', 'pb3'],
): DnsRecordSpec[] {
  const domain = normalizeDomain(rawDomain)
  if (mode === 'cloudflare') {
    return [
      {
        type: 'MX',
        host: domain,
        value: 'route1.mx.cloudflare.net',
        priority: 10,
        purpose: 'Inbound mail routing (Cloudflare Email Routing)',
      },
      {
        type: 'MX',
        host: domain,
        value: 'route2.mx.cloudflare.net',
        priority: 20,
        purpose: 'Secondary inbound mail routing',
      },
      {
        type: 'TXT',
        host: domain,
        value: 'v=spf1 include:_spf.mx.cloudflare.net ~all',
        purpose: 'SPF sender authorization',
      },
      {
        type: 'TXT',
        host: `_dmarc.${domain}`,
        value: `v=DMARC1; p=quarantine; rua=mailto:dmarc@${domain}`,
        purpose: 'DMARC enforcement policy',
      },
    ]
  }

  return [
    {
      type: 'MX',
      host: domain,
      value: 'mx1.powerbox.email',
      priority: 10,
      purpose: 'Primary Powerbox Cloud inbound MX gateway',
    },
    {
      type: 'MX',
      host: domain,
      value: 'mx2.powerbox.email',
      priority: 20,
      purpose: 'Secondary Powerbox Cloud inbound MX gateway',
    },
    {
      type: 'TXT',
      host: domain,
      value: 'v=spf1 include:_spf.powerbox.email ~all',
      purpose: 'SPF sender authorization',
    },
    ...dkimTokens.map((token) => ({
      type: 'CNAME' as const,
      host: `${token}._domainkey.${domain}`,
      value: `${token}.dkim.powerbox.email`,
      purpose: 'DKIM cryptographic signing key',
    })),
    {
      type: 'TXT',
      host: `_dmarc.${domain}`,
      value: `v=DMARC1; p=quarantine; rua=mailto:dmarc@${domain}`,
      purpose: 'DMARC alignment and reporting',
    },
  ]
}

export async function verifyDomainDns(
  rawDomain: string,
  resolver: DnsResolver,
  mode: DnsMode = 'cloud',
): Promise<DnsCheckResult[]> {
  const records = requiredDnsRecords(rawDomain, mode)
  const results: DnsCheckResult[] = []

  for (const record of records) {
    try {
      if (record.type === 'MX') {
        const entries = await resolver.resolveMx(record.host)
        const observed = entries.map((e) => e.exchange.toLowerCase().replace(/\.$/, ''))
        results.push({
          record,
          ok: observed.includes(record.value.toLowerCase()),
          observed,
        })
      } else if (record.type === 'TXT') {
        const chunks = await resolver.resolveTxt(record.host)
        const observed = chunks.map((parts) => parts.join(''))
        const needle = record.host.startsWith('_dmarc.')
          ? 'v=dmarc1'
          : record.value.split(' ')[1]?.toLowerCase() ?? record.value.toLowerCase()
        results.push({
          record,
          ok: observed.some((val) => val.toLowerCase().includes(needle)),
          observed,
        })
      } else {
        const entries = await resolver.resolveCname(record.host)
        const observed = entries.map((e) => e.toLowerCase().replace(/\.$/, ''))
        results.push({
          record,
          ok: observed.includes(record.value.toLowerCase()),
          observed,
        })
      }
    } catch {
      results.push({ record, ok: false, observed: [] })
    }
  }

  return results
}

export function formatDnsTable(records: DnsRecordSpec[]): string {
  const lines = ['TYPE   PRIORITY  HOST                                 VALUE']
  for (const r of records) {
    const prio = r.priority != null ? String(r.priority).padEnd(8) : '-       '
    lines.push(`${r.type.padEnd(6)} ${prio}  ${r.host.padEnd(36)} ${r.value}`)
  }
  return lines.join('\n')
}
