import { spawnSync } from 'node:child_process'
import { promises as dns } from 'node:dns'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  formatDnsTable,
  requiredDnsRecords,
  verifyDomainDns,
  type DnsMode,
} from './dns.ts'
import { formatDoctorReport, runDoctor } from './doctor.ts'

export interface ParsedCli {
  command: 'init' | 'doctor' | 'dns' | 'deploy' | 'help'
  args: string[]
}

export function parseCli(argv: string[]): ParsedCli {
  const [first, ...rest] = argv
  if (!first || first === '-h' || first === '--help' || first === 'help') {
    return { command: 'help', args: rest }
  }
  if (first === 'init' || first === 'doctor' || first === 'dns' || first === 'deploy') {
    return { command: first, args: rest }
  }
  return { command: 'help', args: argv }
}

export function findRepoRoot(start = process.cwd()): string {
  let cur = resolve(start)
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(cur, 'apps', 'web', 'scripts', 'init.mjs'))) {
      return cur
    }
    const parent = dirname(cur)
    if (parent === cur) break
    cur = parent
  }
  const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
  return pkgRoot
}

export function helpText(): string {
  return [
    'powerbox — self-host installer & workspace diagnostics',
    '',
    'Usage:',
    '  powerbox init [options]       1-command Cloudflare Workers + D1 + R2 setup',
    '  powerbox doctor               Check Node, Wrangler config, and secret permissions',
    '  powerbox dns <domain>         Print required MX/SPF/DKIM/DMARC records',
    '    --mode cloud|cloudflare     Choose Powerbox Cloud or Cloudflare Email Routing',
    '    --verify                    Query live DNS to verify records',
    '  powerbox deploy               Build & deploy apps/web to Cloudflare Workers',
    '',
    'Init options:',
    '  --worker <name> --owner <email> --url <origin> [--with-apps] [--dry-run] [--yes]',
  ].join('\n')
}

export async function runCli(argv: string[], repoRoot = findRepoRoot()): Promise<number> {
  const parsed = parseCli(argv)
  if (parsed.command === 'help') {
    console.log(helpText())
    return 0
  }

  if (parsed.command === 'doctor') {
    const checks = runDoctor(repoRoot)
    console.log('\nPowerbox Doctor\n')
    console.log(formatDoctorReport(checks) + '\n')
    return checks.some((c) => c.status === 'fail') ? 1 : 0
  }

  if (parsed.command === 'dns') {
    const domain = parsed.args.find((a) => !a.startsWith('-'))
    if (!domain) {
      console.error('Usage: powerbox dns <domain> [--mode cloud|cloudflare] [--verify]')
      return 1
    }
    const modeIdx = parsed.args.indexOf('--mode')
    const mode: DnsMode =
      modeIdx !== -1 && parsed.args[modeIdx + 1] === 'cloudflare'
        ? 'cloudflare'
        : 'cloud'
    const verify = parsed.args.includes('--verify')
    const records = requiredDnsRecords(domain, mode)
    console.log(`\nRequired DNS records for ${domain} (${mode}):\n`)
    console.log(formatDnsTable(records) + '\n')

    if (verify) {
      const results = await verifyDomainDns(domain, dns, mode)
      let allOk = true
      for (const r of results) {
        const mark = r.ok ? '✓' : '✗'
        if (!r.ok) allOk = false
        console.log(
          `  ${mark} ${r.record.type.padEnd(5)} ${r.record.host} -> ${r.ok ? 'verified' : `expected ${r.record.value}`}`,
        )
      }
      console.log('')
      return allOk ? 0 : 1
    }
    return 0
  }

  if (parsed.command === 'init') {
    const initScript = join(repoRoot, 'apps', 'web', 'scripts', 'init.mjs')
    const res = spawnSync(process.execPath, [initScript, ...parsed.args], {
      cwd: repoRoot,
      stdio: 'inherit',
    })
    return res.status ?? 1
  }

  if (parsed.command === 'deploy') {
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
    const res = spawnSync(npm, ['run', 'deploy'], {
      cwd: repoRoot,
      stdio: 'inherit',
    })
    return res.status ?? 1
  }

  return 0
}
