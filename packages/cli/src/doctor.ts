import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

export interface DoctorCheck {
  name: string
  status: 'ok' | 'warn' | 'fail'
  detail: string
}

export function checkNodeVersion(version = process.versions.node): DoctorCheck {
  const [major, minor] = version.split('.').map(Number)
  const ok = major > 22 || (major === 22 && minor >= 21)
  return {
    name: 'Node.js runtime',
    status: ok ? 'ok' : 'fail',
    detail: ok ? `v${version} (>= 22.21 required)` : `v${version} — upgrade to Node >= 22.21`,
  }
}

export function runDoctor(repoRoot: string): DoctorCheck[] {
  const checks: DoctorCheck[] = [checkNodeVersion()]
  const webRoot = join(repoRoot, 'apps', 'web')
  const wranglerPath = join(webRoot, 'wrangler.jsonc')

  if (existsSync(wranglerPath)) {
    const raw = readFileSync(wranglerPath, 'utf8')
    const hasDb = raw.includes('"d1_databases"')
    const hasR2 = raw.includes('"r2_buckets"')
    const hasAuthUrl = raw.includes('BETTER_AUTH_URL')
    checks.push({
      name: 'apps/web/wrangler.jsonc',
      status: hasDb && hasR2 && hasAuthUrl ? 'ok' : 'warn',
      detail:
        hasDb && hasR2 && hasAuthUrl
          ? 'D1, R2, and BETTER_AUTH_URL configured'
          : 'Missing D1, R2, or BETTER_AUTH_URL — run `powerbox init`',
    })
  } else {
    checks.push({
      name: 'apps/web/wrangler.jsonc',
      status: 'fail',
      detail: 'Missing — run `powerbox init` to generate Cloudflare config',
    })
  }

  for (const envFile of ['.env.cloudflare', '.env.secrets']) {
    const full = join(webRoot, envFile)
    if (!existsSync(full)) {
      checks.push({
        name: `apps/web/${envFile}`,
        status: 'warn',
        detail: 'Not created yet (generated automatically by `powerbox init`)',
      })
      continue
    }
    const mode = statSync(full).mode & 0o777
    const safe = (mode & 0o077) === 0
    checks.push({
      name: `apps/web/${envFile}`,
      status: safe ? 'ok' : 'warn',
      detail: safe
        ? `Present with strict mode 0${mode.toString(8)}`
        : `Permissions 0${mode.toString(8)} are too broad — run \`chmod 600 apps/web/${envFile}\``,
    })
  }

  return checks
}

export function formatDoctorReport(checks: DoctorCheck[]): string {
  return checks
    .map((c) => {
      const icon = c.status === 'ok' ? '✓' : c.status === 'warn' ? '!' : '✗'
      return `  ${icon} ${c.name.padEnd(26)} ${c.detail}`
    })
    .join('\n')
}
