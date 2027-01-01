import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { sqliteStore } from '@powerbox/storage/sqlite'
import { Problem, type Settings } from '../src/server/access'
import { updateWorkspaceSettings } from '../src/server/access-scope'
import {
  assertApiKeyAddress,
  assertApiKeyMode,
  assertApiKeyRecipients,
  consumeApiKeySendQuota,
  createApiKey,
  listApiKeys,
  revokeApiKey,
  updateApiKeyPermissions,
  verifyApiKey,
} from '../src/server/api-keys'
import { listAudit, recordAudit, type AuditEntry } from '../src/server/audit'
import {
  createAuthCode,
  exchangeAuthCode,
  getOAuthClient,
  pkceChallenge,
  refreshDeviceToken,
  registerOAuthClient,
  validOAuthRedirectUri,
} from '../src/server/device-auth'
import { openMcpEventStream } from '../src/server/live'
import {
  extractOtpCode,
  extractVerificationLinks,
  handleMcpRpc,
  stripQuotedReply,
} from '../src/server/mcp-http'
import {
  mcpAuthorizationServerMetadata,
  mcpProtectedResourceMetadata,
  mcpUnauthorizedResponse,
} from '../src/server/mcp-oauth'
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
  const listedNames = (listRes.result as { tools: { name: string; annotations?: { readOnlyHint?: boolean } }[] }).tools.map((t) => t.name)
  assert.ok(listedNames.includes('get_context'))
  assert.ok(listedNames.includes('search_messages'))
  assert.ok(listedNames.includes('create_draft'))
  assert.ok(listedNames.includes('act_threads'))
  // Draft-only key never sees send_email or delete_draft (destructive is off by default).
  assert.ok(!listedNames.includes('send_email'))
  assert.ok(!listedNames.includes('delete_draft'))

  // OTP extraction sees agent@acme.dev and extracts 842913.
  assert.equal(extractOtpCode('Your login OTP is 492018.'), '492018')
  assert.deepEqual(
    extractVerificationLinks('Click https://app.example.com/auth/verify?token=abc to continue.'),
    ['https://app.example.com/auth/verify?token=abc'],
  )
  assert.equal(
    stripQuotedReply('Sounds good!\n\nOn Mon, Dec 28 Ana wrote:\n> Old quoted text'),
    'Sounds good!',
  )
  const otpRes = await handleMcpRpc(
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'extract_verification_code', arguments: { senderContains: 'github.com' } } },
    { env: dummyEnv, db, actor, apiKey: key, log },
  )
  const otp = (otpRes.result as { structuredContent: { found: boolean; code: string } }).structuredContent
  assert.equal(otp.found, true)
  assert.equal(otp.code, '842913')

  // Real FTS5 operator search works via search_messages.
  const searchRes = await handleMcpRpc(
    { jsonrpc: '2.0', id: 31, method: 'tools/call', params: { name: 'search_messages', arguments: { query: 'from:github.com verification' } } },
    { env: dummyEnv, db, actor, apiKey: key, log },
  )
  const searchItems = (searchRes.result as { structuredContent: { items: { threadId: string }[] } }).structuredContent.items
  assert.deepEqual(searchItems.map((i) => i.threadId), ['t-agent'])

  // get_context reports scoped mailboxes, effective permissions, and counts.
  const ctxRes = await handleMcpRpc(
    { jsonrpc: '2.0', id: 32, method: 'tools/call', params: { name: 'get_context', arguments: {} } },
    { env: dummyEnv, db, actor, apiKey: key, log },
  )
  const ctxData = (ctxRes.result as { structuredContent: { mailboxes: { address: string }[]; permissions: { drafts: boolean; send: boolean; destructive: boolean } } }).structuredContent
  assert.deepEqual(ctxData.mailboxes.map((m) => m.address), ['agent@acme.dev'])
  assert.equal(ctxData.permissions.drafts, true)
  assert.equal(ctxData.permissions.send, false)
  assert.equal(ctxData.permissions.destructive, false)

  // Scoped key CANNOT read founder@acme.dev's thread!
  const blockedThread = await handleMcpRpc(
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'read_thread', arguments: { threadId: 't-founder' } } },
    { env: dummyEnv, db, actor, apiKey: key, log },
  )
  assert.equal((blockedThread.result as { isError?: boolean }).isError, true)

  // Draft-only key CAN create, list, read, and update drafts, but CANNOT delete without destructive permission or send_email.
  const draftRes = await handleMcpRpc(
    {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'create_draft',
        arguments: { from: 'agent@acme.dev', to: 'user@example.com', cc: 'cc@example.com', subject: 'Draft reply', body: 'Hello from MCP!' },
      },
    },
    { env: dummyEnv, db, actor, apiKey: key, log },
  )
  const draftOut = (draftRes.result as { structuredContent: { draftId: string; status: string; cc: string } }).structuredContent
  assert.equal(draftOut.status, 'draft_saved')
  assert.equal(draftOut.cc, 'cc@example.com')

  const updateDraftRes = await handleMcpRpc(
    {
      jsonrpc: '2.0',
      id: 51,
      method: 'tools/call',
      params: { name: 'update_draft', arguments: { draftId: draftOut.draftId, subject: 'Updated draft reply' } },
    },
    { env: dummyEnv, db, actor, apiKey: key, log },
  )
  assert.equal((updateDraftRes.result as { structuredContent: { status: string } }).structuredContent.status, 'draft_updated')

  const deleteDenied = await handleMcpRpc(
    { jsonrpc: '2.0', id: 52, method: 'tools/call', params: { name: 'delete_draft', arguments: { draftId: draftOut.draftId } } },
    { env: dummyEnv, db, actor, apiKey: key, log },
  )
  assert.equal((deleteDenied.result as { isError?: boolean }).isError, true)

  // Batch triage supports snooze & labels, while trash requires destructive permission.
  const batchLabel = await handleMcpRpc(
    {
      jsonrpc: '2.0',
      id: 53,
      method: 'tools/call',
      params: { name: 'act_threads', arguments: { threadIds: ['t-agent'], action: 'label', label: 'otp' } },
    },
    { env: dummyEnv, db, actor, apiKey: key, log },
  )
  assert.equal((batchLabel.result as { structuredContent: { ok: boolean } }).structuredContent.ok, true)

  const trashDenied = await handleMcpRpc(
    {
      jsonrpc: '2.0',
      id: 54,
      method: 'tools/call',
      params: { name: 'act_threads', arguments: { threadIds: ['t-agent'], action: 'trash' } },
    },
    { env: dummyEnv, db, actor, apiKey: key, log },
  )
  assert.equal((trashDenied.result as { isError?: boolean }).isError, true)

  // Resources and prompts work and respect permissions.
  const resRead = await handleMcpRpc(
    { jsonrpc: '2.0', id: 55, method: 'resources/read', params: { uri: 'powerbox://threads/t-agent' } },
    { env: dummyEnv, db, actor, apiKey: key, log },
  )
  assert.match((resRead.result as { contents: { text: string }[] }).contents[0].text, /842913/)

  const promptRes = await handleMcpRpc(
    { jsonrpc: '2.0', id: 56, method: 'prompts/get', params: { name: 'daily_briefing', arguments: {} } },
    { env: dummyEnv, db, actor, apiKey: key, log },
  )
  assert.ok((promptRes.result as { messages: unknown[] }).messages.length === 1)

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

  // Enabling destructive on BOTH workspace and key unlocks delete_draft, and workspace kill switch blocks everything.
  await updateWorkspaceSettings(db, { mcp: { allowDestructive: true } }, 'founder@acme.dev')
  const updatedKey = await updateApiKeyPermissions(db, key.id, { destructive: true })
  const deleteAllowed = await handleMcpRpc(
    { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'delete_draft', arguments: { draftId: draftOut.draftId } } },
    { env: dummyEnv, db, actor, apiKey: updatedKey, log },
  )
  assert.equal((deleteAllowed.result as { structuredContent: { status: string } }).structuredContent.status, 'deleted')

  await updateWorkspaceSettings(db, { mcp: { enabled: false } }, 'founder@acme.dev')
  const disabledList = await handleMcpRpc(
    { jsonrpc: '2.0', id: 8, method: 'tools/list' },
    { env: dummyEnv, db, actor, apiKey: updatedKey, log },
  )
  assert.deepEqual((disabledList.result as { tools: unknown[] }).tools, [])
  const disabledCall = await handleMcpRpc(
    { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'list_unread', arguments: {} } },
    { env: dummyEnv, db, actor, apiKey: updatedKey, log },
  )
  assert.equal((disabledCall.result as { isError?: boolean }).isError, true)

  // Audit log captured every MCP call including the denied send.
  const { items: audit } = await listAudit(db, { limit: 30 })
  assert.ok(audit.some((a) => a.action === 'mcp:extract_verification_code' && a.status === 'ok'))
  assert.ok(audit.some((a) => a.action === 'mcp:send_email' && a.status === 'denied'))
  assert.ok(audit.some((a) => a.action === 'mcp:list_unread' && a.status === 'denied'))
})

test('MCP read_attachment reads text files and enforces workspace and key attachment permissions', async () => {
  const db = openDb()
  const now = Date.now()
  const boundary = 'pb-att-boundary'
  const rawMime = new TextEncoder().encode(
    [
      'From: billing@vendor.example',
      'To: ops@acme.dev',
      'Subject: March invoice',
      'Message-ID: <inv1@vendor.example>',
      'MIME-Version: 1.0',
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      '',
      `--${boundary}`,
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Invoice attached.',
      `--${boundary}`,
      'Content-Type: text/csv; name="invoice.csv"',
      'Content-Disposition: attachment; filename="invoice.csv"',
      '',
      'item,amount\nHosting,42.00\n',
      `--${boundary}--`,
      '',
    ].join('\r\n'),
  )
  const objects = new Map<string, Uint8Array>([['mail/m-att', rawMime]])
  const env = {
    ...dummyEnv,
    MAIL: {
      async get(key: string) {
        const buf = objects.get(key)
        return buf ? { arrayBuffer: async () => buf.slice().buffer } : null
      },
    },
  } as unknown as Settings

  await db.run("INSERT INTO domains(name, created_at) VALUES ('acme.dev', ?)", now)
  await db.run(
    "INSERT INTO addresses(address, created_by, created_at, source, active) VALUES ('ops@acme.dev','founder@acme.dev',?,'manual',1)",
    now,
  )
  await db.run(
    `INSERT INTO messages(id,address,folder,sender,recipient,subject,body,created_at,unread,starred,raw_key,thread_id,delivery,attachments,raw_bytes)
     VALUES ('m-att','ops@acme.dev','inbox','billing@vendor.example','ops@acme.dev','March invoice','Invoice attached.',?,1,0,'mail/m-att','t-att','received','["invoice.csv"]',?)`,
    now,
    rawMime.byteLength,
  )

  const { secret } = await createApiKey(
    db,
    { email: 'founder@acme.dev', admin: true, send: true },
    { name: 'Ops Reader', mode: 'read-only', addresses: ['ops@acme.dev'] },
  )
  const { actor, key } = await verifyApiKey(db, secret, env)
  const log = (entry: AuditEntry) =>
    recordAudit(db, { actor: actor.email, via: 'api-key', keyId: key.id }, entry)

  const readRes = await handleMcpRpc(
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'read_attachment', arguments: { messageId: 'm-att', index: 0 } },
    },
    { env, db, actor, apiKey: key, log },
  )
  const att = (readRes.result as { structuredContent: { name: string; text: string } }).structuredContent
  assert.equal(att.name, 'invoice.csv')
  assert.match(att.text, /Hosting,42\.00/)

  // Workspace switch blocks attachment reading across every key immediately.
  await updateWorkspaceSettings(db, { mcp: { allowAttachments: false } }, 'founder@acme.dev')
  const blocked = await handleMcpRpc(
    {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'read_attachment', arguments: { messageId: 'm-att', index: 0 } },
    },
    { env, db, actor, apiKey: key, log },
  )
  assert.equal((blocked.result as { isError?: boolean }).isError, true)

  // Re-enabling workspace toggle while revoking per-key attachment permission still blocks this key.
  await updateWorkspaceSettings(db, { mcp: { allowAttachments: true } }, 'founder@acme.dev')
  const narrowed = await updateApiKeyPermissions(db, key.id, { attachments: false })
  const keyBlocked = await handleMcpRpc(
    {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'read_attachment', arguments: { messageId: 'm-att', index: 0 } },
    },
    { env, db, actor, apiKey: narrowed, log },
  )
  assert.equal((keyBlocked.result as { isError?: boolean }).isError, true)

  // Send-guarded key supports dryRun preview without sending.
  const { secret: sendSecret } = await createApiKey(
    db,
    { email: 'founder@acme.dev', admin: true, send: true },
    {
      name: 'Guarded Sender',
      mode: 'send-guarded',
      addresses: ['ops@acme.dev'],
      recipientAllowlist: ['@vendor.example'],
    },
  )
  const sender = await verifyApiKey(db, sendSecret, env)
  const preview = await handleMcpRpc(
    {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'send_email',
        arguments: {
          from: 'ops@acme.dev',
          to: 'billing@vendor.example',
          cc: 'finance@vendor.example',
          subject: 'Receipt',
          body: 'Received, thanks!',
          dryRun: true,
        },
      },
    },
    { env, db, actor: sender.actor, apiKey: sender.key, log },
  )
  const previewOut = (preview.result as { structuredContent: { dryRun: boolean; recipientCount: number; status: string } }).structuredContent
  assert.equal(previewOut.dryRun, true)
  assert.equal(previewOut.recipientCount, 2)
  assert.equal(previewOut.status, 'would_send')
})

test('MCP attach_to_draft uploads text and base64 files, OAuth 2.1 DCR + PKCE works, and SSE stream connects', async () => {
  const db = openDb()
  const now = Date.now()
  const stored = new Map<string, Uint8Array>()
  const env = {
    ...dummyEnv,
    MAIL: {
      async put(key: string, value: Uint8Array | ArrayBuffer) {
        stored.set(key, value instanceof Uint8Array ? value : new Uint8Array(value))
      },
      async get(key: string) {
        const buf = stored.get(key)
        return buf ? { arrayBuffer: async () => buf.slice().buffer } : null
      },
      async delete(key: string) {
        stored.delete(key)
      },
    },
  } as unknown as Settings

  await db.run("INSERT INTO domains(name, created_at) VALUES ('acme.dev', ?)", now)
  await db.run(
    "INSERT INTO addresses(address, created_by, created_at, source, active) VALUES ('ops@acme.dev','founder@acme.dev',?,'manual',1)",
    now,
  )

  const { secret } = await createApiKey(
    db,
    { email: 'founder@acme.dev', admin: true, send: true },
    { name: 'Draft Agent', mode: 'draft-only', addresses: ['ops@acme.dev'] },
  )
  const { actor, key } = await verifyApiKey(db, secret, env)
  const log = (entry: AuditEntry) =>
    recordAudit(db, { actor: actor.email, via: 'api-key', keyId: key.id }, entry)

  // Create draft, attach UTF-8 CSV and base64 binary file, verify get_draft lists both.
  const created = await handleMcpRpc(
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'create_draft',
        arguments: { from: 'ops@acme.dev', to: 'cfo@acme.dev', subject: 'Q1 Report', body: 'See attached.' },
      },
    },
    { env, db, actor, apiKey: key, log },
  )
  const draftId = (created.result as { structuredContent: { draftId: string } }).structuredContent.draftId

  const csvRes = await handleMcpRpc(
    {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'attach_to_draft',
        arguments: { draftId, filename: 'q1.csv', content: 'month,rev\nJan,100\n' },
      },
    },
    { env, db, actor, apiKey: key, log },
  )
  const csvAtt = (csvRes.result as { structuredContent: { attachment: { name: string; type: string; size: number } } }).structuredContent.attachment
  assert.equal(csvAtt.name, 'q1.csv')
  assert.equal(csvAtt.type, 'text/csv')
  assert.ok(csvAtt.size > 0)

  const binRes = await handleMcpRpc(
    {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'attach_to_draft',
        arguments: {
          draftId,
          filename: 'note.bin',
          content: btoa('hello-binary'),
          encoding: 'base64',
          mimeType: 'application/octet-stream',
        },
      },
    },
    { env, db, actor, apiKey: key, log },
  )
  assert.equal((binRes.result as { structuredContent: { ok: boolean } }).structuredContent.ok, true)

  const fetched = await handleMcpRpc(
    {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'get_draft', arguments: { draftId } },
    },
    { env, db, actor, apiKey: key, log },
  )
  const attachments = (fetched.result as { structuredContent: { attachments: { name: string }[] } }).structuredContent.attachments
  assert.deepEqual(attachments.map((a) => a.name), ['q1.csv', 'note.bin'])

  // resources/subscribe succeeds when enabled.
  const sub = await handleMcpRpc(
    { jsonrpc: '2.0', id: 5, method: 'resources/subscribe', params: { uri: 'powerbox://inbox/unread' } },
    { env, db, actor, apiKey: key, log },
  )
  assert.deepEqual(sub.result, {})

  // OAuth 2.1 discovery metadata, WWW-Authenticate header, DCR, PKCE auth code & refresh.
  const prm = mcpProtectedResourceMetadata('https://mail.acme.dev')
  assert.equal(prm.resource, 'https://mail.acme.dev/api/v1/mcp')
  const asm = mcpAuthorizationServerMetadata('https://mail.acme.dev')
  assert.equal(asm.registration_endpoint, 'https://mail.acme.dev/api/v1/oauth/register')
  assert.equal(asm.token_endpoint, 'https://mail.acme.dev/api/v1/oauth/token')

  const unauth = mcpUnauthorizedResponse('https://mail.acme.dev')
  assert.equal(unauth.status, 401)
  assert.match(
    unauth.headers.get('www-authenticate') ?? '',
    /resource_metadata="https:\/\/mail\.acme\.dev\/\.well-known\/oauth-protected-resource"/,
  )

  assert.equal(validOAuthRedirectUri('https://claude.ai/api/mcp/auth_callback'), true)
  assert.equal(validOAuthRedirectUri('cursor://anysphere.cursor-retrieval/oauth'), true)
  assert.equal(validOAuthRedirectUri('https://127.0.0.1/callback'), false)
  assert.equal(validOAuthRedirectUri('http://evil.example/callback'), false)

  const client = await registerOAuthClient(db, {
    clientName: 'Claude',
    redirectUris: ['https://claude.ai/api/mcp/auth_callback'],
  })
  assert.ok(client.clientId.startsWith('pbo_'))
  assert.equal((await getOAuthClient(db, client.clientId))?.clientName, 'Claude')

  const verifier = 'v'.repeat(48)
  const challenge = await pkceChallenge(verifier)
  await assert.rejects(
    createAuthCode(db, { email: 'founder@acme.dev', admin: true, send: true }, {
      clientId: client.clientId,
      redirectUri: 'https://evil.example/callback',
      codeChallenge: challenge,
    }),
    Problem,
  )
  const issued = await createAuthCode(db, { email: 'founder@acme.dev', admin: true, send: true }, {
    clientId: client.clientId,
    redirectUri: 'https://claude.ai/api/mcp/auth_callback',
    codeChallenge: challenge,
    scope: 'mcp',
  })
  const tokens = await exchangeAuthCode(db, {
    code: issued.code,
    clientId: client.clientId,
    redirectUri: 'https://claude.ai/api/mcp/auth_callback',
    codeVerifier: verifier,
  })
  assert.ok(tokens.accessToken.startsWith('pbd_'))
  assert.equal(tokens.scope, 'mcp')
  const rotated = await refreshDeviceToken(
    db,
    { refreshToken: tokens.refreshToken, clientId: client.clientId },
    Date.now(),
    env,
  )
  assert.notEqual(rotated.accessToken, tokens.accessToken)

  // SSE stream connects cleanly with Mcp-Session-Id and initial comment.
  const ac = new AbortController()
  const sse = await openMcpEventStream(
    new Request('https://mail.acme.dev/api/v1/mcp', {
      headers: { Accept: 'text/event-stream' },
      signal: ac.signal,
    }),
    env,
    actor,
    {
      unrestricted: false,
      read: new Set(['ops@acme.dev']),
      write: new Set(['ops@acme.dev']),
      send: new Set(),
      primary: null,
      workspaceWide: false,
      wildcards: { all: false, domains: new Set() },
    },
    'sess-123',
  )
  assert.equal(sse.headers.get('content-type'), 'text/event-stream; charset=utf-8')
  assert.equal(sse.headers.get('mcp-session-id'), 'sess-123')
  const reader = sse.body!.getReader()
  const first = await reader.read()
  assert.match(new TextDecoder().decode(first.value), /: connected/)
  ac.abort()
  await reader.cancel()
})
