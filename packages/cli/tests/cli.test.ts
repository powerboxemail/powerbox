import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  formatDnsTable,
  normalizeDomain,
  requiredDnsRecords,
  verifyDomainDns,
  type DnsResolver,
} from '../src/dns.ts'
import { checkNodeVersion, runDoctor } from '../src/doctor.ts'
import { parseCli } from '../src/index.ts'

test('parseCli routes init, doctor, dns, deploy, and help cleanly', () => {
  assert.deepEqual(parseCli([]), { command: 'help', args: [] })
  assert.deepEqual(parseCli(['init', '--dry-run']), {
    command: 'init',
    args: ['--dry-run'],
  })
  assert.deepEqual(parseCli(['dns', 'acme.dev', '--verify']), {
    command: 'dns',
    args: ['acme.dev', '--verify'],
  })
  assert.deepEqual(parseCli(['doctor']), { command: 'doctor', args: [] })
})

test('requiredDnsRecords and verifyDomainDns validate MX, SPF, DKIM, and DMARC', async () => {
  assert.equal(normalizeDomain('  ACME.DEV. '), 'acme.dev')
  assert.throws(() => normalizeDomain('not a domain'))

  const cloudRecords = requiredDnsRecords('acme.dev', 'cloud')
  assert.equal(cloudRecords.length, 7) // 2 MX + SPF + 3 DKIM + DMARC
  assert.match(formatDnsTable(cloudRecords), /mx1\.powerbox\.email/)

  const resolver: DnsResolver = {
    async resolveMx() {
      return [
        { exchange: 'mx1.powerbox.email.', priority: 10 },
        { exchange: 'mx2.powerbox.email.', priority: 20 },
      ]
    },
    async resolveTxt(host) {
      if (host === '_dmarc.acme.dev') return [['v=DMARC1; p=quarantine']]
      return [['v=spf1 include:_spf.powerbox.email ~all']]
    },
    async resolveCname(host) {
      const token = host.split('.')[0]
      return [`${token}.dkim.powerbox.email.`]
    },
  }

  const verified = await verifyDomainDns('acme.dev', resolver, 'cloud')
  assert.equal(verified.every((r) => r.ok), true)
})

test('runDoctor validates wrangler.jsonc and catches overly broad secret file permissions', () => {
  assert.equal(checkNodeVersion('22.21.0').status, 'ok')
  assert.equal(checkNodeVersion('20.11.0').status, 'fail')

  const dir = mkdtempSync(join(tmpdir(), 'powerbox-cli-test-'))
  try {
    const webDir = join(dir, 'apps', 'web')
    mkdirSync(webDir, { recursive: true })
    writeFileSync(
      join(webDir, 'wrangler.jsonc'),
      JSON.stringify({
        d1_databases: [{ binding: 'DB' }],
        r2_buckets: [{ binding: 'MAIL' }],
        vars: { BETTER_AUTH_URL: 'https://mail.acme.dev' },
      }),
    )
    const secretsPath = join(webDir, '.env.secrets')
    writeFileSync(secretsPath, 'BETTER_AUTH_SECRET=test\n')
    chmodSync(secretsPath, 0o644)

    const report1 = runDoctor(dir)
    assert.equal(
      report1.find((c) => c.name === 'apps/web/.env.secrets')?.status,
      'warn',
    )

    chmodSync(secretsPath, 0o600)
    const report2 = runDoctor(dir)
    assert.equal(
      report2.find((c) => c.name === 'apps/web/.env.secrets')?.status,
      'ok',
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
