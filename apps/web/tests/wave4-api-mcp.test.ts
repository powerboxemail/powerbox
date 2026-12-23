import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { sqliteStore } from '@powerbox/storage/sqlite'
import { Problem, type Settings } from '../src/server/access'
import {
  assertApiKeyAddress,
  assertApiKeyMode,
  assertApiKeyRecipients,
  consumeApiKeySendQuota,
  createApiKey,
  listApiKeys,
  revokeApiKey,
  verifyApiKey,
} from '../src/server/api-keys'
import { listAudit, recordAudit, type AuditEntry } from '../src/server/audit'
import { extractOtpCode, handleMcpRpc } from '../src/server/mcp-http'
import {
  createWebhook,
  dispatchWebhookEvent,
  signWebhookPayload,
  validateWebhookUrl,
  verifyWebhookSignature,
} from '../src/server/webhooks'

function openDb() {
  const file = new DatabaseSync(':memory:')
  for (const name of readdirSync('migrations').sort()) {
    file.exec(readFileSync('migrations/' + name, 'utf8'))
  }
  return sqliteStore(file)
}

const dummyEnv = {
  BETTER_AUTH_URL: 'https://mail.acme.dev',
  OWNER_EMAIL: 'founder@acme.dev',
} as unknown as Settings

test('scoped API keys enforce SHA-256 storage, address scoping, modes, recipient allowlist, and daily quota', async () => {
  const db = openDb()
  const admin = { email: 'founder@acme.dev', admin: true, send: true }

  const readOnly = await createApiKey(db, admin, {
    name: 'CI Reader',
    mode: 'read-only',
    addresses: ['agent@acme.dev'],
  })
  assert.ok(readOnly.secret.startsWith('pb_live_'))
  // Plaintext secret is never stored in DB.
  const [rawRow] = await db.all<{ key_hash: string }>('SELECT key_hash FROM api_keys WHERE id=?', readOnly.key.id)
  assert.notEqual(rawRow.key_hash, readOnly.secret)
  assert.equal(rawRow.key_hash.length, 64)

  const verified = await verifyApiKey(db, readOnly.secret, dummyEnv)
  assert.equal(verified.key.id, readOnly.key.id)
  assert.deepEqual(verified.key.addresses, ['agent@acme.dev'])

  // Address scope allows agent@acme.dev and blocks founder@acme.dev.
  assertApiKeyAddress(verified.key, 'agent@acme.dev')
  assert.throws(() => assertApiKeyAddress(verified.key, 'founder@acme.dev'), Problem)

  // Read-only key cannot draft or send.
  assertApiKeyMode(verified.key, 'read')
  assert.throws(() => assertApiKeyMode(verified.key, 'draft'), Problem)
  assert.throws(() => assertApiKeyMode(verified.key, 'send'), Problem)

  // Send-guarded key enforces recipient allowlist and daily send cap.
  const guarded = await createApiKey(db, admin, {
    name: 'Support Bot',
    mode: 'send-guarded',
    addresses: ['support@acme.dev'],
    recipientAllowlist: ['@trusted.io', 'ops@partner.co'],
    maxSendsPerDay: 2,
  })
  const g = await verifyApiKey(db, guarded.secret, dummyEnv)
  assertApiKeyMode(g.key, 'send')
  assertApiKeyRecipients(g.key, ['alice@trusted.io', 'ops@partner.co'])
  assert.throws(() => assertApiKeyRecipients(g.key, ['stranger@evil.example']), Problem)

  await consumeApiKeySendQuota(db, g.key)
  await consumeApiKeySendQuota(db, g.key)
  await assert.rejects(() => consumeApiKeySendQuota(db, g.key), (e: unknown) => e instanceof Problem && e.status === 429)

  // Revocation immediately invalidates the key.
  assert.equal((await listApiKeys(db)).length, 2)
  assert.equal(await revokeApiKey(db, readOnly.key.id), true)
  await assert.rejects(() => verifyApiKey(db, readOnly.secret, dummyEnv), (e: unknown) => e instanceof Problem && e.status === 401)
})

test('webhooks block SSRF targets, filter by address/domain, and sign with HMAC-SHA256', async () => {
  const db = openDb()

  assert.throws(() => validateWebhookUrl('http://hooks.example.com/in'), Problem)
  assert.throws(() => validateWebhookUrl('https://127.0.0.1/hook'), Problem)
  assert.throws(() => validateWebhookUrl('https://169.254.169.254/latest/meta-data'), Problem)
  assert.equal(validateWebhookUrl('https://hooks.example.com/powerbox'), 'https://hooks.example.com/powerbox')

  const { secret } = await createWebhook(db, 'founder@acme.dev', {
    url: 'https://hooks.example.com/powerbox',
    events: ['mail.received', 'mail.sent'],
    domainFilter: 'acme.dev',
  })

  const deliveries: Array<{ url: string; event: string | null; sig: string | null; body: string }> = []
  const fakeFetch: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers)
    deliveries.push({
      url: String(input),
      event: headers.get('x-powerbox-event'),
      sig: headers.get('x-powerbox-signature'),
      body: String(init?.body ?? ''),
    })
    return new Response('ok', { status: 200 })
  }

  // Non-matching domain is ignored.
  const skipped = await dispatchWebhookEvent(
    db,
    'mail.received',
    { address: 'hi@other.io', subject: 'Ignored' },
    fakeFetch,
  )
  assert.equal(skipped.attempted, 0)

  // Matching domain delivers with a valid HMAC-SHA256 signature.
  const sent = await dispatchWebhookEvent(
    db,
    'mail.received',
    { address: 'agent@acme.dev', subject: 'Hello' },
    fakeFetch,
  )
  assert.equal(sent.delivered, 1)
  assert.equal(deliveries.length, 1)
  assert.equal(deliveries[0].event, 'mail.received')
  assert.equal(await verifyWebhookSignature(secret, deliveries[0].sig, deliveries[0].body), true)
  assert.equal(await verifyWebhookSignature('whsec_wrong', deliveries[0].sig, deliveries[0].body), false)

  // Expired signature is rejected (replay protection).
  const oldSig = await signWebhookPayload(secret, Math.floor(Date.now() / 1000) - 999, deliveries[0].body)
  assert.equal(await verifyWebhookSignature(secret, oldSig, deliveries[0].body), false)
})

test('hosted MCP RPC enforces address scope, extracts OTP codes, creates drafts, and logs audit entries', async () => {
  const db = openDb()
  const now = Date.now()
  await db.run("INSERT INTO domains(name, created_at) VALUES ('acme.dev', ?)", now)
  await db.run(
    "INSERT INTO addresses(address, created_by, created_at, source, active) VALUES ('agent@acme.dev','founder@acme.dev',?,'manual',1), ('founder@acme.dev','founder@acme.dev',?,'manual',1)",
    now,
    now,
  )
  await db.run(
    `INSERT INTO messages(id,address,folder,sender,recipient,subject,body,created_at,unread,starred,thread_id,delivery,attachments,raw_bytes)
     VALUES
     ('m-agent','agent@acme.dev','inbox','noreply@github.com','agent@acme.dev','Your verification code','Use verification code 842913 to sign in.',?,1,0,'t-agent','received','[]',120),
     ('m-founder','founder@acme.dev','inbox','ceo@board.io','founder@acme.dev','Confidential term sheet','Secret numbers inside',?,1,0,'t-founder','received','[]',120)`,
    now,
    now - 1000,
  )

  const { secret } = await createApiKey(db, { email: 'founder@acme.dev', admin: true, send: true }, {
    name: 'Agent Draft Key',
    mode: 'draft-only',
    addresses: ['agent@acme.dev'],
  })
  const { actor, key } = await verifyApiKey(db, secret, dummyEnv)

  const log = (entry: AuditEntry) =>
    recordAudit(db, { actor: actor.email, via: 'api-key', keyId: key.id }, entry)
  const initRes = await handleMcpRpc({ jsonrpc: '2.0', id: 1, method: 'initialize' }, { env: dummyEnv, db, actor, apiKey: key, log })
  assert.equal((initRes.result as { serverInfo: { name: string } }).serverInfo.name, 'powerbox-mcp')

  const listRes = await handleMcpRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, { env: dummyEnv, db, actor, apiKey: key, log })
  assert.equal((listRes.result as { tools: unknown[] }).tools.length, 10)

  // OTP extraction sees agent@acme.dev and extracts 842913.
  assert.equal(extractOtpCode('Your login OTP is 492018.'), '492018')
  const otpRes = await handleMcpRpc(
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'extract_verification_code', arguments: { senderContains: 'github.com' } } },
    { env: dummyEnv, db, actor, apiKey: key, log },
  )
  const otp = (otpRes.result as { structuredContent: { found: boolean; code: string } }).structuredContent
  assert.equal(otp.found, true)
  assert.equal(otp.code, '842913')

  // Scoped key CANNOT read founder@acme.dev's thread!
  const blockedThread = await handleMcpRpc(
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'read_thread', arguments: { threadId: 't-founder' } } },
    { env: dummyEnv, db, actor, apiKey: key, log },
  )
  assert.equal((blockedThread.result as { isError?: boolean }).isError, true)

  // Draft-only key CAN create a draft from agent@acme.dev, but CANNOT send_email.
  const draftRes = await handleMcpRpc(
    {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'create_draft',
        arguments: { from: 'agent@acme.dev', to: 'user@example.com', subject: 'Draft reply', body: 'Hello from MCP!' },
      },
    },
    { env: dummyEnv, db, actor, apiKey: key, log },
  )
  assert.equal((draftRes.result as { structuredContent: { status: string } }).structuredContent.status, 'draft_saved')

  const sendDenied = await handleMcpRpc(
    {
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: {
        name: 'send_email',
        arguments: { from: 'agent@acme.dev', to: 'user@example.com', subject: 'Direct send', body: 'Blocked' },
      },
    },
    { env: dummyEnv, db, actor, apiKey: key, log },
  )
  assert.equal((sendDenied.result as { isError?: boolean }).isError, true)

  // Audit log captured every MCP call including the denied send.
  const { items: audit } = await listAudit(db, { limit: 20 })
  assert.ok(audit.some((a) => a.action === 'mcp:extract_verification_code' && a.status === 'ok'))
  assert.ok(audit.some((a) => a.action === 'mcp:send_email' && a.status === 'denied'))
})
