import { z } from 'zod'
import { d1Store } from '@powerbox/storage'
import edition from '#edition'
import { contacts } from './contacts'
import { Problem, type Settings } from './access'
import {
  addressSql,
  assertReadAddress,
  assertSendAddress,
  assertWriteAddress,
  canReadAddress,
  canSendFromAddress,
  getWorkspaceSettings,
  listAddressMembers,
  listMemberAddresses,
  migrateWorkspaceMembers,
  removeAddressMember,
  resolveAccessScope,
  setAddressMember,
  updateWorkspaceSettings,
} from './access-scope'
import { adminOnly, checkRole } from './roles'
import { checkCatchAll, checkLimit, storageUsed } from './limits'
import { latestSeq, recordSync } from './sync'
import { vapidConfig } from './push'
import { v1Api } from './v1'
import {
  MAX_IMPORT_BYTES,
  buildSentEml,
  exportMbox,
  importMail,
  type ImportFolder,
} from './mbox'
import {
  AUDIT_CATEGORIES,
  auditActors,
  auditCsv,
  auditedSignIn,
  listAudit,
  recordAudit,
  recordSignIn,
  withOrigin,
  type AuditEntry,
} from './audit'
import {
  attachment,
  inlineImage,
  messageRow,
  previewAttachment,
  proxyImage,
  renderMessage,
  setTrusted,
} from './content'
import {
  deleteDraft,
  deleteUpload,
  getDraft,
  getUpload,
  listDrafts,
  newDraft,
  resolveOutbox,
  saveDraft,
  saveUpload,
  sendStoredDraft,
  unschedule,
} from './drafts'
import { listScheduled, scheduleDraft } from './schedule'
import { scopeParts } from '../inbox-scope'
import { FOLDERS, searchMessages } from './search'
import {
  ACTIONS,
  SETTABLE,
  act,
  afterWaking,
  assigneeOf,
  blockedAmong,
  blockedSenders,
  emptyTrash,
  followUpOf,
  isMuted,
  setFollowUpReminder,
  validateFollowUpUntil,
} from './actions'
import {
  RULE_FOLDERS,
  createRule,
  deleteRule,
  listRules,
  runRuleOnExisting,
  updateRule,
} from './rules'
import { escapeHtml, htmlToText, sanitizeHtml } from './html'
import {
  HOME,
  audit,
  accountIdPattern,
  accountRow,
  accountSummary,
  accountForAddress,
  account as toAccount,
  auditTrail,
  checkAccount,
  checkToken,
  hasMainAccount,
  createAccount,
  deployRelay,
  isHost,
  loadAccount,
  relayCheck,
  relaySetup,
  removeAccount,
  rotateSecret,
  tokenPattern,
  transportFor,
  updateAccount,
  workerPattern,
  type Account,
  type AccountChecks,
  type AccountRow,
} from './accounts'
import { relayEndpoint } from './relay'
import { announce, connectLive, disconnectMemberLive, tabOf } from './live'
import { avatar, ownAvatar } from './avatar'
import { MAX_PICTURE_URL, pictureIds, setPicture } from './pictures'
import { favicon, publicHost } from './favicon'
import { cloud, listAccounts, subdomainPattern } from './cloudflare'
import {
  changeConfiguration,
  checkDomain,
  enableReceiving,
  enableSending,
  findZone,
  hostname,
  provisionRoute,
  publishDmarc,
  publishTlsReporting,
  records,
  seedDomains,
  setCatchAll,
  simulated,
  summarize,
  type Checks,
  type DomainRow,
} from './domains'
import type { Mail } from '../model'
import { appChange, appsApi, uploadSource } from './apps/routes'
import { appsRuntime } from './apps/runtime'
import { beforeSend, wants } from './apps/dispatch'
import { appsAvailable, appsEnabled, programEnabled } from './apps/enabled'

const draftSchema = z.object({
  id: z.uuid(),
  from: z.string().max(254),
  to: z.string().max(4000),
  cc: z.string().max(4000),
  bcc: z.string().max(4000),
  subject: z
    .string()
    .max(500)
    .regex(/^[^\r\n]*$/),
  html: z.string().max(1_000_000),
  parent: z.string().max(512).optional(),
  forward: z.string().max(512).optional(),
})
/** The fields older clients send to /api/send. */
const legacyDraft = z.object({
  from: z.string().max(254),
  to: z.string().max(4000),
  cc: z.string().max(4000),
  bcc: z.string().max(4000),
  subject: z
    .string()
    .max(500)
    .regex(/^[^\r\n]*$/),
  body: z.string().max(60000),
  html: z.string().max(1_000_000),
  parent: z.string().max(512),
})
const flag = z.object({
  id: z.string().max(512),
  field: z.enum(['folder', 'unread', 'starred']),
  value: z.union([
    z.literal('inbox'),
    z.literal('archive'),
    z.literal('quarantine'),
    z.literal(0),
    z.literal(1),
  ]),
})
/** The audit log's filters, from the address of the request. */
function auditQuery(url: URL) {
  const number = z.coerce.number().int().min(0).optional()
  return z
    .object({
      category: z.enum(AUDIT_CATEGORIES).optional(),
      status: z.enum(['ok', 'denied', 'error']).optional(),
      actor: z.string().max(254).optional(),
      q: z.string().max(200).optional(),
      from: number,
      to: number,
      before: number,
    })
    .parse(Object.fromEntries([...url.searchParams].filter(([, v]) => v)))
}
const ok = () => Response.json({ ok: true })
const MAX_SIGNATURE = 100_000
type Identity = {
  address: string
  display_name: string | null
  source: string
  active: number
  signature: string | null
}

async function dispatch(
  request: Request,
  env: Settings,
  ctx: ExecutionContext,
) {
  const url = new URL(request.url),
    path = url.pathname,
    get = request.method === 'GET'
  if (!get && request.method !== 'POST')
    throw new Problem(405, 'Method unavailable.')
  if (path === '/api/upload' && !get) {
    // Attachments stream straight to R2, so this skips JSON buffering.
    if (request.headers.get('origin') !== env.BETTER_AUTH_URL)
      throw new Problem(403, 'Origin mismatch.')
    const actor = await edition.identity(request, env)
    const name = decodeURIComponent(request.headers.get('x-file-name') || '')
    const upload = await saveUpload(
      env,
      d1Store(env.DB),
      actor.email,
      z.uuid().parse(request.headers.get('x-draft-id')),
      {
        name,
        type: request.headers.get('content-type') || '',
        size: Number(request.headers.get('content-length')),
        body: request.body,
      },
    )
    return Response.json(upload)
  }
  if (path === '/api/import' && !get) {
    if (request.headers.get('origin') !== env.BETTER_AUTH_URL)
      throw new Problem(403, 'Origin mismatch.')
    const actor = await edition.identity(request, env)
    checkRole(actor, request)
    const formatHeader = (request.headers.get('x-import-format') || 'mbox').toLowerCase()
    if (formatHeader !== 'mbox' && formatHeader !== 'eml')
      throw new Problem(400, 'Choose an .mbox or .eml file.')
    const folderHeader = (request.headers.get('x-import-folder') || 'archive').toLowerCase()
    if (!['inbox', 'archive', 'sent', 'trash'].includes(folderHeader))
      throw new Problem(400, 'Invalid import folder.')
    const addressHeader = request.headers.get('x-import-address')?.trim() || undefined
    const reader = request.body?.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    if (reader) {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.length
        if (size > MAX_IMPORT_BYTES) {
          await reader.cancel()
          throw new Problem(413, 'Import files are limited to 50 MB at a time.')
        }
        chunks.push(value)
      }
    }
    const bytes = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.length
    }
    const db = d1Store(env.DB)
    await seedDomains(db, env)
    const result = await importMail(env, db, {
      bytes,
      format: formatHeader,
      address: addressHeader,
      folder: folderHeader as ImportFolder,
    })
    await recordAudit(
      db,
      { actor: actor.email, via: 'web' },
      {
        category: 'data',
        action: 'mail.import',
        target: addressHeader,
        detail: `${result.imported} imported, ${result.skipped} skipped`,
      },
    )
    return Response.json(result)
  }
  if (path === '/api/app/source/upload' && !get) {
    if (request.headers.get('origin') !== env.BETTER_AUTH_URL)
      throw new Problem(403, 'Origin mismatch.')
    const actor = await edition.identity(request, env)
    checkRole(actor, request)
    if (!(await resolveAccessScope(d1Store(env.DB), actor)).unrestricted)
      throw new Problem(403, 'App management needs workspace-wide mailbox access.')
    if (!(await appsEnabled(env))) throw new Problem(404, 'Unknown action.')
    return uploadSource(appsRuntime(env, ctx), request)
  }
  if (!get) {
    if (request.headers.get('origin') !== env.BETTER_AUTH_URL)
      throw new Problem(403, 'Origin mismatch.')
    if (!request.headers.get('content-type')?.startsWith('application/json'))
      throw new Problem(415, 'Use JSON.')
    const reader = request.body?.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    if (reader)
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.length
        if (size > 1_200_000) {
          await reader.cancel()
          throw new Problem(413, 'Request too large.')
        }
        chunks.push(value)
      }
    const bytes = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.length
    }
    request = new Request(request.url, {
      method: 'POST',
      headers: request.headers,
      body: bytes,
    })
  }
  if (path.startsWith('/api/auth/'))
    return auditedSignIn(
      request,
      async () => (await edition.identity(request, env)).email,
      () => edition.auth(request, env),
      (actor, entry) => recordSignIn(d1Store(env.DB), actor, entry),
    )
  // Asked together: neither needs the other, and each may ask a database.
  const db = d1Store(env.DB)
  const [actor, available] = await Promise.all([
    edition.identity(request, env),
    appsAvailable(env),
  ])
  const log = (entry: AuditEntry) =>
    recordAudit(db, { actor: actor.email, via: 'web' }, entry)
  try {
    checkRole(actor, request)
  } catch (error) {
    await log({
      category: 'team',
      action: 'access.refused',
      target: path,
      status: 'denied',
      detail: 'Only admins can do this',
    })
    throw error
  }
  const appRoute = /^\/api\/(?:apps?|builder|notifications|edition)(?:\/|$)/.test(path)
  const needsApps = appRoute || ['/api/session', '/api/messages', '/api/thread', '/api/schedule', '/api/send'].includes(path)
  const [accessScope, appsOn] = await Promise.all([
    resolveAccessScope(db, actor),
    available && needsApps && programEnabled(db),
  ])
  // App state and dashboards aggregate multiple mailboxes.
  const canOpenApps = appsOn && accessScope.unrestricted
  if (path === '/api/live' && get) {
    // Browsers send Origin with WebSocket handshakes; another site's page
    // can't open one with this person's cookies.
    if (request.headers.get('origin') !== env.BETTER_AUTH_URL)
      throw new Problem(403, 'Origin mismatch.')
    return connectLive(request, env, actor, accessScope)
  }
  const apps = appsRuntime(env, ctx)
  if (path.startsWith('/api/edition/')) {
    const handled = await edition.api?.(request, {
      env,
      actor,
      apps,
      appsEnabled: canOpenApps,
      audit: log,
    })
    if (handled) return handled
    throw new Problem(404, 'Unknown action.')
  }
  await seedDomains(db, env)
  const main = hasMainAccount(env)
  const accountRows = new Map<string, AccountRow>()
  const accounts = new Map<string, Promise<Account>>()
  const loadAccounts = async () => {
    accountRows.clear()
    accounts.clear()
    for (const row of await db.all<AccountRow>(
      "SELECT * FROM accounts ORDER BY id<>'home', label COLLATE NOCASE",
    ))
      // Every database starts with the main account's row. Without a main
      // account it's nobody's, so it isn't listed.
      if (main || row.id !== HOME) accountRows.set(row.id, row)
  }
  // Reading and changing mail doesn't need them, so it doesn't wait for them.
  if (/^\/api\/(session|domain|account|cloudflare)(\/|$)/.test(path))
    await loadAccounts()
  const accountOf = async (id: string) => {
    let found = accounts.get(id)
    if (!found) {
      const row = accountRows.get(id) ?? (await accountRow(db, id))
      // Domains left on a main account the edition doesn't have get no
      // automatic setup, whatever token was stored for it.
      found = toAccount(env, row).then((a) =>
        a.home && !main ? { ...a, token: null } : a,
      )
      accounts.set(id, found)
    }
    return found
  }
  /** An account ID from a request, which can't name a missing main account. */
  const chosen = (id: string) => {
    if (!main && id === HOME)
      throw new Problem(404, 'Unknown Cloudflare account.')
    return id
  }
  /** The installed apps' objections to sending a draft, as a 409, or null. */
  const appWarnings = async (id: string) => {
    const warnings = await beforeSend(apps, actor.email, id).catch(() => [])
    if (!warnings.length) return null
    return Response.json(
      {
        // Each app once, with everything it has to say.
        error: [...new Set(warnings.map((w) => w.name))]
          .map(
            (name) =>
              `${name}: ${warnings
                .filter((w) => w.name === name)
                .map((w) => w.message)
                .join('\n')}`,
          )
          .join('\n'),
        warnings,
      },
      { status: 409 },
    )
  }
  const provider = edition.domainProvider?.(env)
  const check = async (row: DomainRow) =>
    provider
      ? provider.check(db, row, await accountOf(row.account_id))
      : checkDomain(db, row, await accountOf(row.account_id))
  const accountDetail = async (id: string, notice?: string | null) => {
    await loadAccounts()
    const row = accountRows.get(id)
    if (!row) throw new Problem(404, 'Unknown Cloudflare account.')
    const a = await accountOf(id)
    const domains = await db.all<{ name: string }>(
      'SELECT name FROM domains WHERE account_id=? ORDER BY name',
      id,
    )
    return {
      ...accountSummary(env, row, domains.length),
      checks: JSON.parse(row.status) as AccountChecks,
      domainNames: domains.map((d) => d.name),
      // It holds the relay's secret, which signs mail in and out of the relay.
      setup: actor.admin ? relaySetup(env, a) : null,
      activity: await auditTrail(db, id),
      notice: notice ?? null,
    }
  }
  const domainRow = async (name: string) => {
    const [row] = await db.all<DomainRow>(
      'SELECT * FROM domains WHERE name=?',
      name.toLowerCase(),
    )
    if (!row) throw new Problem(404, 'Connect this domain first.')
    return row
  }
  const identities = () =>
    db.all<Identity & { kind?: 'personal' | 'shared' }>(
      'SELECT address,display_name,source,active,signature,kind FROM addresses ORDER BY address',
    )
  const checksOf = (row: DomainRow): Checks => {
    const owner = accountRows.get(row.account_id)
    const relay =
      !main && row.account_id === HOME && !simulated(row)
        ? {
            ok: false,
            detail:
              'Add your Cloudflare account, then connect this domain again from it',
          }
        : owner && relayCheck(owner)
    return {
      ...(JSON.parse(row.checks) as Checks),
      ...(relay ? { relay } : {}),
    }
  }
  const domainSummary = (row: DomainRow) => ({
    name: row.name,
    zone: row.zone_name,
    apex: !!row.zone_name && row.zone_name === row.name,
    simulated: simulated(row),
    catchAll: !!row.catch_all,
    checkedAt: row.checked_at,
    account: row.account_id,
    ...summarize(checksOf(row)),
  })
  const domainDetail = async (row: DomainRow) => {
    const all = await identities()
    const own = all.filter((i) => i.address.endsWith('@' + row.name))
    const report = own.find((i) => i.active)?.address
    const owner = await accountOf(row.account_id)
    return {
      ...domainSummary(row),
      checks: checksOf(row),
      records: provider
        ? provider.records(row.name, report)
        : records(row.name, report),
      addresses: own,
      automated: !!owner.token && !!row.zone_id && !simulated(row),
      worker: owner.worker,
      accountLabel: owner.label,
      homeAccount: owner.home,
    }
  }
  if (path === '/api/audit' && get) {
    const query = auditQuery(url)
    const [page, actors] = await Promise.all([
      listAudit(db, query),
      query.before === undefined ? auditActors(db) : undefined,
    ])
    return Response.json({ ...page, actors })
  }
  if (path === '/api/audit/export' && get) {
    const query = auditQuery(url)
    await log({ category: 'data', action: 'audit.export' })
    return new Response(auditCsv(db, query), {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="powerbox-audit-log-${new Date().toISOString().slice(0, 10)}.csv"`,
        'Content-Security-Policy': "default-src 'none'; sandbox",
      },
    })
  }
  if (path === '/api/push/config' && get) {
    const cfg = vapidConfig(env)
    return Response.json({
      enabled: !!cfg,
      publicKey: cfg?.publicKey ?? null,
    })
  }
  if (path === '/api/workspace/settings' && get) {
    return Response.json(await getWorkspaceSettings(db))
  }
  if (path === '/api/workspace/settings' && !get) {
    const input = z
      .object({
        adminMailboxAccess: z.enum(['all', 'assigned_only']).optional(),
        directInternalDelivery: z.boolean().optional(),
        powerappsEnabled: z.boolean().optional(),
        mcp: z
          .object({
            enabled: z.boolean().optional(),
            allowAttachments: z.boolean().optional(),
            allowTriage: z.boolean().optional(),
            allowDestructive: z.boolean().optional(),
            allowOtp: z.boolean().optional(),
            allowAppDrafts: z.boolean().optional(),
            allowKnowledge: z.boolean().optional(),
          })
          .optional(),
      })
      .parse(await request.json())
    if (input.powerappsEnabled && !available)
      throw new Problem(409, 'Powerapps is unavailable on this deployment.')
    const updated = await updateWorkspaceSettings(db, input, actor.email)
    await log({
      category: 'team',
      action: 'workspace.settings.update',
      detail: JSON.stringify(input),
    })
    return Response.json(updated)
  }
  if (path === '/api/address/members' && get) {
    const address = url.searchParams.get('address')?.trim().toLowerCase()
    if (address) {
      if (!actor.admin && !canReadAddress(accessScope, address))
        throw new Problem(403, `You do not have access to ${address}.`)
      const members = await listAddressMembers(db, address)
      return Response.json({ address, members })
    }
    const members = actor.admin
      ? await listAddressMembers(db)
      : await listMemberAddresses(db, actor.email)
    return Response.json({ members })
  }
  if (path === '/api/address/members' && !get) {
    const input = z
      .object({
        address: z.string().trim().min(1).max(254),
        userEmail: z.email().toLowerCase().max(254),
        access: z.enum(['full', 'read_only']).optional(),
        isPrimary: z.boolean().optional(),
      })
      .parse(await request.json())
    const member = await setAddressMember(db, input, actor.email)
    ctx.waitUntil(disconnectMemberLive(env, member.userEmail))
    await log({
      category: 'team',
      action: 'address.member.add',
      target: `${member.address} -> ${member.userEmail}`,
      detail: `${member.access}${member.isPrimary ? ', primary' : ''}`,
    })
    return Response.json({ ok: true, member })
  }
  if (path === '/api/address/members/remove' && !get) {
    const input = z
      .object({
        address: z.string().trim().min(1).max(254),
        userEmail: z.email().toLowerCase().max(254),
      })
      .parse(await request.json())
    const result = await removeAddressMember(db, input.address, input.userEmail)
    ctx.waitUntil(disconnectMemberLive(env, input.userEmail))
    await log({
      category: 'team',
      action: 'address.member.remove',
      target: `${input.address.toLowerCase()} -> ${input.userEmail}`,
      detail: result.unassignedThreads
        ? `${result.unassignedThreads} thread(s) unassigned`
        : undefined,
    })
    return Response.json({ ok: true, ...result })
  }
  if (path === '/api/address/members/migrate' && !get) {
    const input = z
      .object({
        members: z.array(z.email().toLowerCase().max(254)).max(500),
        mode: z.enum(['existing_addresses', 'wildcard']).optional(),
      })
      .parse(await request.json())
    const result = await migrateWorkspaceMembers(
      db,
      input.members,
      actor.email,
      input.mode ?? 'existing_addresses',
    )
    await log({
      category: 'team',
      action: 'address.member.migrate',
      detail: `${result.granted} grant(s) created`,
    })
    return Response.json({ ok: true, ...result })
  }
  if (path === '/api/session' && get) {
    const [all, connected, used, pictures, workspaceSettings, memberCounts] =
      await Promise.all([
        identities(),
        db.all<DomainRow>('SELECT * FROM domains ORDER BY name'),
        storageUsed(db),
        pictureIds(db),
        getWorkspaceSettings(db),
        db.all<{ address: string; n: number }>(
          'SELECT lower(address) address, count(DISTINCT lower(user_email)) n FROM address_members GROUP BY lower(address)',
        ),
      ])
    let rows = connected
    if (rows.some((r) => !r.checked_at)) {
      await Promise.all(rows.filter((r) => !r.checked_at).map(check))
      rows = await db.all<DomainRow>('SELECT * FROM domains ORDER BY name')
    }
    const countsByAddr = new Map(memberCounts.map((r) => [r.address, r.n]))
    const visibleActive = all
      .filter((i) => i.active && canReadAddress(accessScope, i.address))
      .map((i) => ({
        ...i,
        kind: i.kind ?? ('shared' as const),
        canSend: canSendFromAddress(accessScope, actor, i.address),
        memberCount: countsByAddr.get(i.address.toLowerCase()) ?? 0,
      }))
    const visibleDomains = actor.admin
      ? rows
      : rows.filter((d) =>
          visibleActive.some((a) =>
            a.address.toLowerCase().endsWith('@' + d.name.toLowerCase()),
          ),
        )
    return Response.json({
      ...actor,
      addresses: visibleActive.map((i) => i.address),
      identities: visibleActive,
      primaryAddress: accessScope.primary,
      domains: visibleDomains.map(domainSummary),
      accounts: actor.admin
        ? [...accountRows.values()].map((a) =>
            accountSummary(
              env,
              a,
              rows.filter((r) => r.account_id === a.id).length,
            ),
          )
        : [],
      cloudflare: actor.admin
        ? !!accountRows.get(HOME)?.api_token || !!env.CF_API_TOKEN
        : false,
      mainAccount: main,
      apps: canOpenApps,
      appsAvailable: available && actor.admin,
      team: !!edition.member,
      workspaceSettings,
      apiOrigin: edition.apiOrigin?.(env),
      storageUsed: used,
      pictures,
    })
  }
  if (path === '/api/favicon' && get) {
    const domain = (url.searchParams.get('domain') || '').toLowerCase()
    if (!publicHost(domain)) throw new Problem(400, 'Invalid domain.')
    return favicon(domain)
  }
  if (path === '/api/avatar' && get) {
    const email = (url.searchParams.get('email') || '').trim()
    if (url.searchParams.get('own') === '1') return ownAvatar(env, db, email)
    const [local, domain, extra] = email.toLowerCase().split('@')
    if (
      !local ||
      extra !== undefined ||
      email.length > 254 ||
      !publicHost(domain ?? '')
    )
      throw new Problem(400, 'Invalid address.')
    return avatar(env, db, email)
  }
  if (path === '/api/picture' && !get) {
    const { email, image } = z
      .object({
        email: z.email().toLowerCase().max(254),
        image: z.string().max(MAX_PICTURE_URL).nullable(),
      })
      .parse(await request.json())
    await setPicture(env, db, actor, email, image)
    await log({
      category: 'addresses',
      action: image ? 'picture.set' : 'picture.remove',
      target: email,
    })
    return ok()
  }
  if (path === '/api/domain' && get) {
    let row = await domainRow(url.searchParams.get('name') || '')
    if (url.searchParams.get('check') === '1' || !row.checked_at) {
      await check(row)
      row = await domainRow(row.name)
    }
    return Response.json(await domainDetail(row))
  }
  if (path === '/api/domain' && !get) {
    const { name, account: accountId } = z
      .object({
        name: z.string().trim().toLowerCase().regex(hostname),
        account: z.string().max(64).optional(),
      })
      .parse(await request.json())
    const [exists] = await db.all('SELECT 1 FROM domains WHERE name=?', name)
    if (exists) throw new Problem(409, name + ' is already connected.')
    await checkLimit(env, db, 'domains')
    if (!main && !accountId && !provider)
      throw new Problem(
        400,
        'Add your Cloudflare account first, then connect its domains.',
      )
    const owner = await accountOf(
      accountId ? chosen(accountId) : provider ? HOME : chosen(HOME),
    )
    const zone =
      !provider && owner.token
        ? await findZone(name, owner.token, owner.cloudflareAccount)
        : null
    if (!provider && owner.token && !zone)
      throw new Problem(
        404,
        `No Cloudflare zone covers ${name} on ${owner.label}. Add the domain to that Cloudflare account first, or choose another account.`,
      )
    await db.run(
      'INSERT INTO domains(name,zone_id,zone_name,created_at,account_id) VALUES (?,?,?,?,?) ON CONFLICT(name) DO NOTHING',
      name,
      zone?.id ?? null,
      zone?.name ?? null,
      Date.now(),
      owner.id,
    )
    await db.run(
      "UPDATE addresses SET active=1 WHERE source='manual' AND substr(address,-length(?))=?",
      '@' + name,
      '@' + name,
    )
    const createdRow = await domainRow(name)
    await provider?.provision?.(db, createdRow, env)
    await check(createdRow)
    await recordSync(db, 'domain', name, 'upsert')
    await log({
      category: 'domains',
      action: 'domain.connect',
      target: name,
      detail: owner.label,
    })
    return Response.json(await domainDetail(await domainRow(name)))
  }
  if (path === '/api/domain/action' && !get) {
    const { name, action, address } = z
      .object({
        name: z.string().max(253),
        action: z.enum([
          'enable-receiving',
          'enable-sending',
          'catch-all-on',
          'catch-all-off',
          'add-dmarc',
          'tls-reporting',
          'disconnect',
        ]),
        address: z.email().toLowerCase().optional(),
      })
      .parse(await request.json())
    const row = await domainRow(name)
    if (action === 'disconnect') {
      await provider?.disconnect?.(db, row, env)
      await db.run('DELETE FROM domains WHERE name=?', row.name)
      await db.run(
        'UPDATE addresses SET active=0 WHERE substr(address,-length(?))=?',
        '@' + row.name,
        '@' + row.name,
      )
      await recordSync(db, 'domain', row.name, 'delete')
      await log({
        category: 'domains',
        action: 'domain.disconnect',
        target: row.name,
      })
      return ok()
    }
    if (action === 'catch-all-on') await checkCatchAll(env)
    if (simulated(row) || (provider && action.startsWith('catch-all'))) {
      if (action.startsWith('catch-all')) {
        await db.run(
          'UPDATE domains SET catch_all=? WHERE name=?',
          action === 'catch-all-on' ? 1 : 0,
          row.name,
        )
        await recordSync(db, 'domain', row.name, 'upsert', {
          catchAll: action === 'catch-all-on',
        })
      }
    } else {
      const owner = await accountOf(row.account_id)
      const apiToken = owner.token
      if (!apiToken || !row.zone_id)
        throw new Problem(
          403,
          owner.home
            ? 'Automatic setup needs the CF_API_TOKEN Worker secret. Add the records manually instead.'
            : `Automatic setup needs an API token for ${owner.label}. Add one on its account page, or add the records manually.`,
        )
      const report = (await identities()).find(
        (i) => i.active && i.address.endsWith('@' + row.name),
      )?.address
      await changeConfiguration(db, 'domain:' + row.name, async () => {
        if (action === 'enable-receiving') await enableReceiving(row, apiToken)
        if (action === 'enable-sending') await enableSending(db, row, apiToken)
        if (action === 'catch-all-on' || action === 'catch-all-off') {
          await setCatchAll(row, action === 'catch-all-on', owner, apiToken)
          await db.run(
            'UPDATE domains SET catch_all=? WHERE name=?',
            action === 'catch-all-on' ? 1 : 0,
            row.name,
          )
        }
        if (action === 'add-dmarc') await publishDmarc(row, apiToken, report)
        if (action === 'tls-reporting') {
          const target = address || report
          if (!target?.endsWith('@' + row.name))
            throw new Problem(400, 'Create an address on this domain first.')
          await publishTlsReporting(row, target, apiToken)
        }
      })
    }
    await log({
      category: 'domains',
      action: 'domain.' + action,
      target: row.name,
    })
    await check(await domainRow(row.name))
    return Response.json(await domainDetail(await domainRow(row.name)))
  }
  if (path === '/api/address' && !get) {
    const { address, name, kind, members } = z
      .object({
        address: z.email().toLowerCase().max(254),
        name: z.string().trim().max(120).optional(),
        kind: z.enum(['personal', 'shared']).optional(),
        members: z.array(z.email().toLowerCase().max(254)).max(200).optional(),
      })
      .parse(await request.json())
    const row = await domainRow(address.split('@')[1])
    const [added] = await db.all(
      "SELECT 1 FROM addresses WHERE address=? AND source='manual'",
      address,
    )
    if (!added) await checkLimit(env, db, 'addresses')
    const resolvedKind = kind ?? 'shared'
    await changeConfiguration(db, 'address:' + address, async () => {
      await db.run(
        `INSERT INTO addresses(address,created_by,created_at,display_name,source,active,kind) VALUES (?,?,?,?,'manual',1,?)
        ON CONFLICT(address) DO UPDATE SET active=1, source='manual', display_name=coalesce(excluded.display_name, addresses.display_name), kind=excluded.kind`,
        address,
        actor.email,
        Date.now(),
        name || null,
        resolvedKind,
      )
      if (!row.catch_all) {
        const route = await provisionRoute(
          address,
          row,
          await accountOf(row.account_id),
        )
        if (route)
          await db.run(
            'UPDATE addresses SET route_id=? WHERE address=?',
            route,
            address,
          )
      }
    })
    if (members?.length) {
      for (const userEmail of members) {
        await setAddressMember(
          db,
          { address, userEmail, access: 'full' },
          actor.email,
        )
        ctx.waitUntil(disconnectMemberLive(env, userEmail))
      }
    }
    await recordSync(db, 'address', address, 'upsert', null, Date.now(), {
      address,
    })
    await log({
      category: 'addresses',
      action: 'address.add',
      target: address,
    })
    return ok()
  }
  if (path === '/api/address/update' && !get) {
    const {
      address,
      name,
      active,
      kind,
      signature: signature_,
    } = z
      .object({
        address: z.email().toLowerCase(),
        name: z.string().trim().max(120).nullable().optional(),
        active: z.boolean().optional(),
        kind: z.enum(['personal', 'shared']).optional(),
        // Room for a small logo, which is stored in the signature itself.
        signature: z.string().max(MAX_SIGNATURE).nullable().optional(),
      })
      .parse(await request.json())
    if (active) await domainRow(address.split('@')[1])
    const signature =
      signature_ === undefined || signature_ === null
        ? null
        : (await sanitizeHtml(signature_, { mode: 'outgoing' })).html
    const changed = await db.run(
      `UPDATE addresses SET
        display_name = CASE WHEN ? THEN ? ELSE display_name END,
        active = coalesce(?, active),
        kind = coalesce(?, kind),
        signature = CASE WHEN ? THEN ? ELSE signature END
      WHERE address=?`,
      name !== undefined ? 1 : 0,
      name || null,
      active === undefined ? null : active ? 1 : 0,
      kind ?? null,
      signature_ !== undefined ? 1 : 0,
      signature && (htmlToText(signature) || /<img\b[^>]*\ssrc=/i.test(signature))
        ? signature
        : null,
      address,
    )
    if (!changed) throw new Problem(404, 'Unknown address.')
    await recordSync(db, 'address', address, 'upsert', null, Date.now(), {
      address,
    })
    await log({
      category: 'addresses',
      action: 'address.update',
      target: address,
      detail: [
        name !== undefined && (name ? 'Name set to ' + name : 'Name removed'),
        active !== undefined && (active ? 'Turned on' : 'Turned off'),
        kind !== undefined && 'Type set to ' + kind,
        signature_ !== undefined && 'Signature changed',
      ]
        .filter(Boolean)
        .join(', '),
    })
    return ok()
  }
  if (path === '/api/account/zones' && get) {
    // Zone names on one account, to suggest while connecting a domain.
    const owner = await accountOf(chosen(url.searchParams.get('id') || HOME))
    if (!owner.token) return Response.json({ zones: [] })
    const zones = await cloud<{ name: string; status: string }[]>(
      'zones?per_page=50&order=name' +
        (owner.cloudflareAccount
          ? '&account.id=' + owner.cloudflareAccount
          : ''),
      owner.token,
    ).catch(() => [])
    return Response.json({
      zones: zones.filter((z) => z.status === 'active').map((z) => z.name),
    })
  }
  if (path === '/api/account' && get) {
    const id = url.searchParams.get('id') || ''
    const row = accountRows.get(id)
    const due =
      !!row &&
      !row.checked_at &&
      (row.id === HOME || !!row.relay_url || !!row.api_token)
    if (row && (url.searchParams.get('check') === '1' || due))
      await changeConfiguration(db, 'account:' + id, async () =>
        checkAccount(db, env, await accountOf(id)),
      )
    return Response.json(await accountDetail(id))
  }
  const label = z.string().trim().min(1).max(60)
  const cfAccount = z
    .string()
    .trim()
    .toLowerCase()
    .regex(accountIdPattern, 'Use the 32-character account ID.')
  const apiToken = z
    .string()
    .trim()
    .regex(tokenPattern, 'Paste the whole API token.')
  const fallback = z.email().trim().toLowerCase().max(254)
  const subdomain = z
    .string()
    .trim()
    .toLowerCase()
    .transform((v) =>
      v.replace(/^https?:\/\//, '').replace(/\.workers\.dev\/?$/, ''),
    )
    .pipe(
      z
        .string()
        .regex(subdomainPattern, 'Enter just the subdomain, such as my-team.'),
    )
  if (path === '/api/cloudflare/accounts' && !get) {
    // Lists what a token can reach, so the owner can pick accounts. The token
    // isn't stored until an account is connected with it.
    const { token } = z.object({ token: apiToken }).parse(await request.json())
    const reachable = await listAccounts(token)
    const connected = new Map(
      [...accountRows.values()]
        .filter((r) => r.cloudflare_account)
        .map((r) => [r.cloudflare_account!, r.id]),
    )
    const homeAccount =
      main && (env.CF_ACCOUNT_ID || accountRows.get(HOME)?.cloudflare_account)
    return Response.json({
      accounts: await Promise.all(
        reachable.slice(0, 50).map(async (a) => ({
          id: a.id,
          name: a.name,
          connected:
            connected.get(a.id) ?? (homeAccount === a.id ? HOME : null),
          host: main && (await isHost(env, token, a.id).catch(() => false)),
        })),
      ),
    })
  }
  if (path === '/api/account' && !get) {
    const input = z
      .object({
        label,
        worker: z.string().trim().toLowerCase().regex(workerPattern).optional(),
        token: apiToken.optional().or(z.literal('')),
        cloudflareAccount: cfAccount.optional().or(z.literal('')),
        fallback: fallback.optional().or(z.literal('')),
        subdomain: subdomain.optional().or(z.literal('')),
        deploy: z.boolean().optional(),
      })
      .parse(await request.json())
    const token = input.token || undefined
    if (input.deploy && !token)
      throw new Problem(
        400,
        'Paste an API token so powerbox can deploy the relay.',
      )
    if (token) {
      const { cloudflareAccount } = await checkToken(
        token,
        input.cloudflareAccount || null,
      )
      // powerbox's own account delivers straight to it, without a relay.
      if (await isHost(env, token, cloudflareAccount)) {
        if (!main)
          throw new Problem(
            400,
            'powerbox itself runs on this Cloudflare account. Connect your own account instead.',
          )
        const home = await accountRow(db, HOME)
        await changeConfiguration(db, 'account:' + HOME, async () => {
          await updateAccount(
            db,
            env,
            home,
            { token, cloudflareAccount },
            actor.email,
          )
          await checkAccount(db, env, await loadAccount(db, env, HOME))
        })
        return Response.json(
          await accountDetail(
            HOME,
            'powerbox runs on this Cloudflare account, so its token was added to the main account. No relay is needed.',
          ),
        )
      }
      input.cloudflareAccount = cloudflareAccount
    }
    const id = await createAccount(
      db,
      env,
      {
        label: input.label,
        worker: input.worker,
        token,
        cloudflareAccount: input.cloudflareAccount || undefined,
        fallback: input.fallback || undefined,
      },
      actor.email,
    )
    let notice: string | null = null
    if (input.deploy)
      notice = await changeConfiguration(db, 'account:' + id, async () => {
        try {
          const checks = await deployRelay(
            db,
            env,
            await loadAccount(db, env, id),
            actor.email,
            input.subdomain || null,
          )
          return checks.relay?.ok ? null : (checks.relay?.detail ?? null)
        } catch (error) {
          // The account stays so the owner can fix the cause and deploy again.
          await audit(
            db,
            actor.email,
            id,
            'Relay deploy failed',
            error instanceof Problem ? error.message : 'Unexpected error',
          )
          return (
            'The relay wasn’t deployed: ' +
            (error instanceof Problem ? error.message : 'unexpected error.')
          )
        }
      })
    return Response.json(await accountDetail(id, notice))
  }
  if (path === '/api/account/update' && !get) {
    const { id, ...input } = z
      .object({
        id: z.string().max(64),
        label: label.optional(),
        worker: z.string().trim().toLowerCase().regex(workerPattern).optional(),
        relayUrl: z.string().trim().max(300).nullable().optional(),
        token: apiToken.nullable().optional(),
        cloudflareAccount: cfAccount.nullable().optional().or(z.literal('')),
        fallback: fallback.nullable().optional().or(z.literal('')),
      })
      .parse(await request.json())
    const row = await accountRow(db, chosen(id))
    const notice = await changeConfiguration(db, 'account:' + id, async () => {
      await updateAccount(db, env, row, input, actor.email)
      const updated = await loadAccount(db, env, id)
      // A managed relay gets new settings by deploying again.
      if (
        updated.row.managed &&
        input.fallback !== undefined &&
        (input.fallback || null) !== row.fallback_forward
      ) {
        const checks = await deployRelay(db, env, updated, actor.email)
        return checks.relay?.ok ? null : (checks.relay?.detail ?? null)
      }
      if ((input.relayUrl && updated.relay) || input.token !== undefined)
        await checkAccount(db, env, updated)
      return null
    })
    return Response.json(await accountDetail(id, notice))
  }
  if (path === '/api/account/action' && !get) {
    const {
      id,
      action,
      subdomain: givenSubdomain,
    } = z
      .object({
        id: z.string().max(64),
        action: z.enum(['check', 'deploy', 'rotate-secret', 'remove']),
        subdomain: subdomain.optional().or(z.literal('')),
      })
      .parse(await request.json())
    const target = await loadAccount(db, env, chosen(id))
    if (action === 'remove') {
      const warning = await changeConfiguration(db, 'account:' + id, () =>
        removeAccount(db, target, actor.email),
      )
      return Response.json({ ok: true, warning })
    }
    const notice = await changeConfiguration(db, 'account:' + id, async () => {
      if (action === 'deploy') {
        const checks = await deployRelay(
          db,
          env,
          target,
          actor.email,
          givenSubdomain || null,
        )
        return checks.relay?.ok ? null : (checks.relay?.detail ?? null)
      }
      if (action === 'rotate-secret') {
        const checks = await rotateSecret(db, env, target, actor.email)
        if (!checks)
          return 'New secret created. Deploy the relay with it; the old secret keeps working until the relay answers with the new one.'
        return checks.relay?.ok ? null : (checks.relay?.detail ?? null)
      }
      await checkAccount(db, env, target)
      return null
    })
    return Response.json(await accountDetail(id, notice))
  }
  if (path === '/api/counts' && get) {
    const scopeClause = addressSql(accessScope, 'address')
    const msgAnd = scopeClause ? `AND ${scopeClause.sql}` : ''
    const msgArgs = scopeClause ? scopeClause.args : []
    const notifClause = scopeClause
      ? `AND (message_id IS NULL OR EXISTS (SELECT 1 FROM messages m WHERE m.id = app_notifications.message_id AND ${scopeClause.sql.replace(/\baddress\b/g, 'm.address')}))`
      : ''
    const [[row], unread] = await afterWaking(db, () =>
      Promise.all([
        db.all<{
          inbox: number
          outbox: number
          drafts: number
          scheduled: number
          scheduledFailed: number
          quarantine: number
          notifications: number
        }>(
          `SELECT
        (SELECT count(DISTINCT thread_id) FROM messages WHERE folder='inbox' AND unread=1 ${msgAnd}) inbox,
        (SELECT count(*) FROM messages WHERE folder='outbox' ${msgAnd}) outbox,
        (SELECT count(*) FROM drafts WHERE owner=? AND id NOT IN (SELECT draft_id FROM scheduled_sends)) drafts,
        (SELECT count(*) FROM scheduled_sends WHERE owner=?) scheduled,
        (SELECT count(*) FROM scheduled_sends WHERE owner=? AND state='failed') scheduledFailed,
        (SELECT count(DISTINCT thread_id) FROM messages WHERE folder='quarantine' AND unread=1 ${msgAnd}) quarantine,
        (SELECT count(*) FROM app_notifications WHERE read=0 ${notifClause}) notifications`,
          ...msgArgs,
          ...msgArgs,
          actor.email,
          actor.email,
          actor.email,
          ...msgArgs,
          ...msgArgs,
        ),
        db.all<{ address: string; n: number }>(
          `SELECT address, count(DISTINCT thread_id) n FROM messages WHERE folder='inbox' AND unread=1 ${msgAnd} GROUP BY address`,
          ...msgArgs,
        ),
      ]),
    )
    return Response.json({
      ...row,
      byAddress: Object.fromEntries(unread.map((r) => [r.address, r.n])),
    })
  }
  if (path === '/api/messages' && get) {
    const folder = z
      .enum(FOLDERS)
      .parse(url.searchParams.get('folder') || 'inbox')
    const page = z.coerce
      .number()
      .int()
      .min(0)
      .max(100000)
      .parse(url.searchParams.get('page') || 0)
    const offsetMinutes = z.coerce
      .number()
      .int()
      .min(-900)
      .max(900)
      .catch(0)
      .parse(url.searchParams.get('tz') || 0)
    const result = await afterWaking(db, () =>
      searchMessages(db, {
        folder,
        query: (url.searchParams.get('q') || '').slice(0, 500),
        page,
        scope: (url.searchParams.get('scope') || '')
          .toLowerCase()
          .slice(0, 8000),
        offsetMinutes,
        includeApps: canOpenApps,
        actorEmail: actor.email,
        accessScope,
      }),
    )
    return Response.json(result)
  }
  if (path === '/api/thread' && get) {
    const page = z.coerce
      .number()
      .int()
      .min(0)
      .max(100000)
      .parse(url.searchParams.get('page') || 0)
    // Trashed messages show only when you're looking in Trash.
    const trash = url.searchParams.get('folder') === 'trash'
    const threadId = url.searchParams.get('id') || ''
    const scopeClause = addressSql(accessScope, 'm.address')
    const inThread = `m.thread_id=? AND m.folder ${trash ? '=' : '<>'} 'trash'${scopeClause ? ' AND ' + scopeClause.sql : ''}`
    const threadArgs = [threadId, ...(scopeClause?.args ?? [])]
    const pageOf = (order: 'ASC' | 'DESC', limit: number, offset: number) =>
      db.all<
        Omit<Mail, 'labels' | 'outgoing'> & {
          meta?: string | null
          labels: string
          raw_key: string | null
          content_key: string | null
          outgoing: number
        }
      >(
        `SELECT m.*, m.raw_key IS NULL outgoing, (SELECT json_group_array(label) FROM message_labels l WHERE l.message_id=m.id) labels
        FROM messages m WHERE ${inThread} ORDER BY m.created_at ${order},m.id ${order} LIMIT ? OFFSET ?`,
        ...threadArgs,
        limit,
        offset,
      )
    const messages = pageOf('DESC', 6, page * 5)
    const [rows, muted, assignee, followUpAt] = await Promise.all([
      messages,
      isMuted(db, threadId),
      assigneeOf(db, threadId),
      followUpOf(db, threadId),
    ])
    if (!rows.length && !accessScope.unrestricted) {
      throw new Problem(404, 'Conversation not found.')
    }
    const more = rows.length > 5
    // A long conversation also shows how it started, and how much is between.
    const [counted, starts] = more
      ? await Promise.all([
          db.all<{ n: number }>(
            `SELECT count(*) n FROM messages m WHERE ${inThread}`,
            ...threadArgs,
          ),
          page === 0 ? pageOf('ASC', 1, 0) : [],
        ])
      : [[], []]
    const shown = [...rows.slice(0, 5), ...starts]
    const notesOf = async () =>
      db.all<{
        id: number
        message_id: string
        app_id: string
        tone: string
        title: string
        body: string | null
        created_at: number
        name: string | null
      }>(
        `SELECT n.*, a.name FROM message_notes n LEFT JOIN apps a ON a.id=n.app_id
          WHERE n.message_id IN (${shown.map(() => '?').join(',')}) ORDER BY n.id`,
        ...shown.map((m) => m.id),
      )
    const senders = [
      ...new Set(
        shown.filter((m) => !m.outgoing).map((m) => m.sender.toLowerCase()),
      ),
    ]
    const [notes, blocked] = await Promise.all([
      canOpenApps && shown.length ? notesOf() : [],
      blockedAmong(db, senders, shown[0]?.address),
    ])
    const items = shown.map(
      ({ meta, raw_key: _raw, content_key: _content, ...m }) => ({
        ...m,
        ...peopleAndFiles(meta),
        outgoing: !!m.outgoing,
        blocked: !m.outgoing && blocked.has(m.sender.toLowerCase()),
        labels: labelsOf(m.labels),
        notes: notes
          .filter((n) => n.message_id === m.id)
          .map((n) => ({
            id: n.id,
            app: n.app_id,
            appName: n.name ?? n.app_id,
            tone: n.tone,
            title: n.title,
            body: n.body,
            at: n.created_at,
          })),
      }),
    )
    return Response.json({
      muted,
      assignee,
      followUpAt,
      items: items.slice(0, 5),
      start: items[5],
      total: counted[0]?.n ?? page * 5 + rows.length,
      more,
    })
  }
  if (path === '/api/flag' && !get) {
    const { id, field, value } = flag.parse(await request.json())
    if ((field === 'folder') !== (typeof value === 'string'))
      throw new Problem(400, 'Invalid change.')
    const [target] = await db.all<{ address: string }>(
      'SELECT address FROM messages WHERE id=?',
      id,
    )
    if (!target) return ok()
    assertWriteAddress(accessScope, target.address)
    await db.run(
      `UPDATE messages SET ${field}=? WHERE id=? ${field === 'folder' ? "AND folder IN ('inbox','archive','quarantine')" : ''}`,
      value,
      id,
    )
    await recordSync(db, 'message', id, 'upsert', { [field]: value }, Date.now(), {
      address: target.address,
    })
    return ok()
  }
  if (path === '/api/act' && !get) {
    const ids = z.array(z.string().min(1).max(600)).min(1).max(500)
    const input = z
      .object({
        action: z.enum(ACTIONS),
        threads: ids.optional(),
        ids: ids.optional(),
        until: z.number().int().optional(),
        label: z.string().max(40).optional(),
        pattern: z.string().max(254).optional(),
        existing: z.boolean().optional(),
        assignee: z.string().max(254).optional(),
        states: z
          .array(
            z.object({
              id: z.string().max(600),
              folder: z.enum(SETTABLE),
              unread: z.number().int(),
              starred: z.number().int(),
              prior_folder: z.string().max(20).nullable(),
              snoozed_until: z.number().int().nullable(),
              woke_at: z.number().int().nullable().optional(),
            }),
          )
          .max(2000)
          .optional(),
      })
      .parse(await request.json())
    const result = await act(
      env,
      db,
      input,
      Date.now(),
      actor.email,
      accessScope,
    )
    if (input.action === 'delete')
      await log({
        category: 'mail',
        action: 'mail.delete',
        detail: `${result.changed} deleted for good`,
      })
    if (input.action === 'block' || input.action === 'unblock')
      await log({
        category: 'mail',
        action: 'sender.' + input.action,
        target: input.pattern,
      })
    return Response.json(result)
  }
  if (path === '/api/trash/empty' && !get) {
    const { scope } = z
      .object({
        // A scope that names no inbox is refused: it must never mean all mail.
        scope: z
          .string()
          .max(8000)
          .toLowerCase()
          .refine((s) => scopeParts(s).length > 0)
          .optional(),
      })
      .parse(await request.json())
    const changed = await emptyTrash(env, db, scope, accessScope)
    await log({
      category: 'mail',
      action: 'trash.empty',
      detail:
        `${changed} deleted for good` +
        (scope ? ` from ${scopeParts(scope).join(', ')}`.slice(0, 300) : ''),
    })
    return Response.json({ changed })
  }
  if (path === '/api/contacts' && get) {
    return Response.json({ items: await contacts(db, accessScope) })
  }
  if (path === '/api/blocked' && get)
    return Response.json({ items: await blockedSenders(db, accessScope) })
  if (path === '/api/rules' && get)
    return Response.json({ items: await listRules(db, accessScope) })
  if (path === '/api/rules' && !get) {
    const body = z
      .object({
        name: z.string().trim().min(1).max(80),
        enabled: z.boolean().optional(),
        position: z.number().int().optional(),
        address: z.string().max(254).nullable().optional(),
        matchFrom: z.string().max(254).nullable().optional(),
        matchTo: z.string().max(254).nullable().optional(),
        matchSubject: z.string().max(200).nullable().optional(),
        matchHasAttachment: z.boolean().optional(),
        actionFolder: z.enum(RULE_FOLDERS).nullable().optional(),
        actionLabel: z.string().max(40).nullable().optional(),
        actionMarkRead: z.boolean().optional(),
        actionStar: z.boolean().optional(),
        actionMute: z.boolean().optional(),
        actionAssign: z.string().max(254).nullable().optional(),
        stopProcessing: z.boolean().optional(),
      })
      .parse(await request.json())
    const rule = await createRule(db, body, actor.email, accessScope)
    await log({
      category: 'mail',
      action: 'rule.create',
      target: rule.name,
      detail: rule.address ?? 'All mailboxes',
    })
    return Response.json({ rule })
  }
  if (path === '/api/rules/update' && !get) {
    const { id, ...patch } = z
      .object({
        id: z.string().min(1).max(100),
        name: z.string().trim().min(1).max(80).optional(),
        enabled: z.boolean().optional(),
        position: z.number().int().optional(),
        address: z.string().max(254).nullable().optional(),
        matchFrom: z.string().max(254).nullable().optional(),
        matchTo: z.string().max(254).nullable().optional(),
        matchSubject: z.string().max(200).nullable().optional(),
        matchHasAttachment: z.boolean().optional(),
        actionFolder: z.enum(RULE_FOLDERS).nullable().optional(),
        actionLabel: z.string().max(40).nullable().optional(),
        actionMarkRead: z.boolean().optional(),
        actionStar: z.boolean().optional(),
        actionMute: z.boolean().optional(),
        actionAssign: z.string().max(254).nullable().optional(),
        stopProcessing: z.boolean().optional(),
      })
      .parse(await request.json())
    const rule = await updateRule(db, id, patch, accessScope)
    await log({
      category: 'mail',
      action: 'rule.update',
      target: rule.name,
    })
    return Response.json({ rule })
  }
  if (path === '/api/rules/delete' && !get) {
    const { id } = z
      .object({ id: z.string().min(1).max(100) })
      .parse(await request.json())
    await deleteRule(db, id, accessScope)
    await log({
      category: 'mail',
      action: 'rule.delete',
      target: id,
    })
    return ok()
  }
  if (path === '/api/rules/run' && !get) {
    const { id } = z
      .object({ id: z.string().min(1).max(100) })
      .parse(await request.json())
    const result = await runRuleOnExisting(db, id, actor.email, accessScope)
    await log({
      category: 'mail',
      action: 'rule.run',
      target: id,
      detail: `${result.matched} matched`,
    })
    return Response.json(result)
  }
  if (path === '/api/labels' && get) {
    const scopeClause = addressSql(accessScope, 'm.address')
    const rows = scopeClause
      ? await db.all<{ label: string }>(
          `SELECT l.label FROM message_labels l JOIN messages m ON m.id=l.message_id WHERE ${scopeClause.sql} GROUP BY l.label COLLATE NOCASE ORDER BY count(*) DESC, l.label LIMIT 100`,
          ...scopeClause.args,
        )
      : await db.all<{ label: string }>(
          'SELECT label FROM message_labels GROUP BY label COLLATE NOCASE ORDER BY count(*) DESC, label LIMIT 100',
        )
    return Response.json({ items: rows.map((r) => r.label) })
  }
  if (path === '/api/label' && !get) {
    const { id, label, add } = z
      .object({
        id: z.string().max(600),
        label: z.string().trim().min(1).max(40),
        add: z.boolean(),
      })
      .parse(await request.json())
    const [target] = await db.all<{ address: string }>(
      'SELECT address FROM messages WHERE id=?',
      id,
    )
    if (!target) throw new Problem(404, 'Message unavailable.')
    assertWriteAddress(accessScope, target.address)
    if (add)
      await db.run(
        'INSERT INTO message_labels(message_id,label,created_at) SELECT id,?,? FROM messages WHERE id=? ON CONFLICT DO NOTHING',
        label,
        Date.now(),
        id,
      )
    else
      await db.run(
        'DELETE FROM message_labels WHERE message_id=? AND label=?',
        id,
        label,
      )
    await recordSync(
      db,
      'label',
      id,
      add ? 'upsert' : 'delete',
      { label },
      Date.now(),
      { address: target.address },
    )
    return ok()
  }
  if (path === '/api/note/dismiss' && !get) {
    const { id } = z
      .object({ id: z.number().int().positive() })
      .parse(await request.json())
    const [note] = await db.all<{ address: string }>(
      'SELECT m.address FROM message_notes n JOIN messages m ON m.id=n.message_id WHERE n.id=?',
      id,
    )
    if (note) assertWriteAddress(accessScope, note.address)
    await db.run('DELETE FROM message_notes WHERE id=?', id)
    return ok()
  }
  if (path === '/api/export.mbox' && get) {
    const folder = url.searchParams.get('folder') || undefined
    const address = url.searchParams.get('address') || undefined
    const domain = url.searchParams.get('domain') || undefined
    const stream = await exportMbox(env, db, {
      folder,
      address,
      domain,
      accessScope,
    })
    await log({
      category: 'data',
      action: 'mail.export',
      target: address ?? domain ?? folder ?? 'All mail',
    })
    const stamp = new Date().toISOString().slice(0, 10)
    const suffix = domain || folder || 'all'
    const safe = suffix.replace(/[^a-z0-9.-]+/gi, '-')
    return new Response(stream, {
      headers: {
        'Content-Type': 'application/mbox; charset=utf-8',
        'Content-Disposition': `attachment; filename="powerbox-${safe}-${stamp}.mbox"`,
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'X-Content-Type-Options': 'nosniff',
      },
    })
  }
  if (path === '/api/original' && get) {
    const [row] = await db.all<{
      id: string
      address: string
      folder: string
      sender: string
      sender_name: string | null
      recipient: string
      subject: string
      body: string
      created_at: number
      raw_key: string | null
      content_key: string | null
      internet_id: string | null
      reply_id: string | null
    }>(
      'SELECT id,address,folder,sender,sender_name,recipient,subject,body,created_at,raw_key,content_key,internet_id,reply_id FROM messages WHERE id=?',
      url.searchParams.get('id') || '',
    )
    if (!row) throw new Problem(404, 'Original message unavailable.')
    assertReadAddress(accessScope, row.address)
    let body: BodyInit | null = null
    if (row.raw_key) {
      const object = await env.MAIL.get(row.raw_key)
      if (object) body = object.body
    } else {
      body = await buildSentEml(env, row)
    }
    if (!body) throw new Problem(404, 'Original message unavailable.')
    // View source: the raw message as text in a tab, where nothing in it runs.
    if (url.searchParams.get('view') === '1')
      return new Response(body, {
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Disposition': 'inline',
          'Content-Security-Policy': "default-src 'none'; sandbox",
          'X-Content-Type-Options': 'nosniff',
        },
      })
    return new Response(body, {
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': 'attachment; filename="message.eml"',
        'Content-Security-Policy': 'sandbox',
      },
    })
  }
  if (path === '/api/attachment' && get) {
    const index = z.coerce
      .number()
      .int()
      .min(0)
      .max(255)
      .parse(url.searchParams.get('index'))
    const row = await messageRow(
      db,
      url.searchParams.get('id') || '',
      actor.email,
    )
    assertReadAddress(accessScope, row.address)
    return url.searchParams.get('preview') === '1'
      ? previewAttachment(env, row, index, request.headers.get('range'))
      : attachment(env, row, index)
  }
  if (path === '/api/message' && get) {
    // Sanitized HTML for the reader's sandboxed frame.
    const row = await messageRow(
      db,
      url.searchParams.get('id') || '',
      actor.email,
    )
    assertReadAddress(accessScope, row.address)
    return Response.json(
      await renderMessage(env, row, url.searchParams.get('images') === '1'),
    )
  }
  if (path === '/api/inline' && get) {
    const row = await messageRow(
      db,
      url.searchParams.get('id') || '',
      actor.email,
    )
    assertReadAddress(accessScope, row.address)
    return inlineImage(env, row, url.searchParams.get('cid') || '')
  }
  if (path === '/api/image' && get)
    return proxyImage(
      env,
      url.searchParams.get('u') || '',
      url.searchParams.get('s') || '',
    )
  if (path === '/api/trust' && !get) {
    const { sender, trusted } = z
      .object({ sender: z.email().toLowerCase(), trusted: z.boolean() })
      .parse(await request.json())
    await setTrusted(db, sender, trusted, edition.member ? actor.email : undefined)
    await log({
      category: 'mail',
      action: trusted ? 'sender.trust' : 'sender.untrust',
      target: sender,
    })
    return ok()
  }
  if (path === '/api/drafts' && get)
    return Response.json({ items: await listDrafts(db, actor.email) })
  if (path === '/api/draft' && get)
    return Response.json(
      await getDraft(
        db,
        actor.email,
        z.uuid().parse(url.searchParams.get('id')),
      ),
    )
  if (path === '/api/draft/new' && !get) {
    const input = z
      .object({
        /** Chosen by a window that's already open for it. */
        id: z.uuid().optional(),
        from: z.string().max(254).optional(),
        to: z.string().max(4000).optional(),
        subject: z.string().max(500).optional(),
        parent: z.string().max(512).optional(),
        mode: z.enum(['reply', 'replyAll', 'forward']).optional(),
        timeZone: z.string().max(64).optional(),
      })
      .parse(await request.json())
    return Response.json(
      await newDraft(env, db, actor.email, { ...input, accessScope }),
    )
  }
  if (path === '/api/draft' && !get) {
    const { version, ...content } = draftSchema
      .extend({ version: z.number().int().min(1).nullable() })
      .parse(await request.json())
    const saved = await saveDraft(
      db,
      actor.email,
      content,
      version,
      accessScope,
    )
    // A new draft belongs in other tabs' Drafts; later autosaves stay quiet.
    if (version === null) announceChange(request, env, ctx)
    return Response.json(saved)
  }
  if (path === '/api/draft/delete' && !get) {
    const { id } = z.object({ id: z.uuid() }).parse(await request.json())
    // Refuses while it's being sent, so its files aren't pulled from under it.
    const scheduled = await unschedule(db, actor.email, id)
    await deleteDraft(env, db, actor.email, id)
    if (scheduled) await log({ category: 'mail', action: 'mail.unschedule' })
    return ok()
  }
  if (path === '/api/upload' && get)
    return getUpload(
      env,
      db,
      actor.email,
      z.uuid().parse(url.searchParams.get('id')),
      url.searchParams.get('preview') === '1'
        ? { range: request.headers.get('range') }
        : undefined,
    )
  if (path === '/api/upload/delete' && !get) {
    const { id } = z.object({ id: z.uuid() }).parse(await request.json())
    await deleteUpload(env, db, actor.email, id)
    return ok()
  }
  if (path === '/api/scheduled' && get)
    return Response.json({ items: await listScheduled(db, actor.email) })
  if (path === '/api/schedule' && !get) {
    const { force, ...input } = z
      .object({
        id: z.uuid(),
        at: z.number().int(),
        version: z.number().int().min(1).optional(),
        force: z.boolean().optional(),
      })
      .parse(await request.json())
    // Asked now, since no one is there to answer when it's sent.
    const refused = force || !appsOn ? null : await appWarnings(input.id)
    if (refused) return refused
    const result = await scheduleDraft(
      env,
      db,
      actor,
      input,
      undefined,
      Date.now(),
      accessScope,
    )
    const draft = await getDraft(db, actor.email, input.id)
    await log({
      category: 'mail',
      action: result.moved ? 'mail.reschedule' : 'mail.schedule',
      target: draft.to,
      detail: `For ${new Date(result.at).toISOString()}, from ${draft.from}`,
    })
    return Response.json({ ok: true, at: result.at })
  }
  if (path === '/api/schedule/cancel' && !get) {
    // Back to an ordinary draft.
    const { id } = z.object({ id: z.uuid() }).parse(await request.json())
    if (await unschedule(db, actor.email, id)) {
      await recordSync(
        db,
        'draft',
        id,
        'upsert',
        { scheduledAt: null },
        Date.now(),
        { owner: actor.email },
      )
      await log({ category: 'mail', action: 'mail.unschedule' })
    }
    return Response.json(await getDraft(db, actor.email, id))
  }
  if (path === '/api/send' && !get) {
    const input = z
      .object({
        id: z.uuid(),
        force: z.boolean().optional(),
        remindAt: z.number().int().optional(),
      })
      .and(legacyDraft.partial())
      .parse(await request.json())
    const remindAt =
      input.remindAt !== undefined
        ? validateFollowUpUntil(input.remindAt, Date.now())
        : null
    // Older clients send the whole draft; store it first, then send what's stored.
    if (input.from !== undefined && input.to !== undefined) {
      const content = {
        id: input.id,
        from: input.from,
        to: input.to,
        cc: input.cc ?? '',
        bcc: input.bcc ?? '',
        subject: input.subject ?? '',
        html: input.html ?? escapeHtml(input.body ?? '').replace(/\n/g, '<br>'),
        ...(input.parent ? { parent: input.parent } : {}),
      }
      const [stored] = await db.all<{ version: number }>(
        'SELECT version FROM drafts WHERE id=? AND owner=?',
        input.id,
        actor.email,
      )
      await saveDraft(
        db,
        actor.email,
        content,
        stored?.version ?? null,
        accessScope,
      )
    }
    const draft = await getDraft(db, actor.email, input.id)
    assertSendAddress(accessScope, actor, draft.from)
    const owner = await accountForAddress(db, env, draft.from.toLowerCase())
    const refused =
      input.force || !appsOn ? null : await appWarnings(input.id)
    if (refused) return refused
    if (!actor.send)
      throw new Problem(403, 'You do not have permission to send mail.')
    const sent = await sendStoredDraft(
      env,
      db,
      actor.email,
      input.id,
      transportFor(env, owner),
      undefined,
      { actor, account: owner, accessScope },
    )
    if (remindAt !== null) {
      await setFollowUpReminder(db, {
        threadId: sent.threadId,
        address: draft.from,
        messageId: sent.id,
        remindAt,
      })
    }
    await log({
      category: 'mail',
      action: 'mail.send',
      target: [draft.to, draft.cc, draft.bcc].filter(Boolean).join(', '),
      detail: 'From ' + draft.from,
    })
    if (appsOn && (await wants(apps, 'mail.sent', input.id).catch(() => false)))
      await apps
        .enqueue({ type: 'mail.sent', messageId: input.id, draftId: input.id })
        .catch(() => console.error('powerbox could not queue mail.sent'))
    return ok()
  }
  if (path === '/api/outbox' && !get) {
    const { id, action } = z
      .object({ id: z.string().max(512), action: z.enum(['sent', 'draft']) })
      .parse(await request.json())
    return Response.json({
      ok: true,
      draft: await resolveOutbox(env, db, actor.email, id, action, accessScope),
    })
  }
  if (
    appRoute && canOpenApps &&
    (path.startsWith('/api/app') ||
      path.startsWith('/api/builder') ||
      path.startsWith('/api/notifications'))
  ) {
    const builder = path === '/api/builder' && !get
    const changes = adminOnly(request.method, path) && !get && !builder
    const named = changes
      ? ((await request
          .clone()
          .json()
          .catch(() => null)) as Record<string, unknown> | null)
      : null
    const handled = await appsApi(apps, request, {
      email: actor.email,
      addresses: builder
        ? (await identities()).filter((i) => i.active).map((i) => i.address)
        : [],
      domains: builder
        ? (await db.all<{ name: string }>('SELECT name FROM domains')).map(
            (d) => d.name,
          )
        : [],
    })
    if (handled && changes && handled.ok) {
      const target = named?.id ?? named?.template
      await log({
        category: 'apps',
        // /api/app/source/upload becomes app.source.upload.
        action: path.slice('/api/'.length).replace(/^apps/, 'app').replaceAll('/', '.'),
        target: typeof target === 'string' ? target : null,
        detail: named && appChange(named),
      })
    }
    if (handled) return handled
  }
  throw new Problem(404, 'Unknown action.')
}

const labelsOf = (value: string | null | undefined) => {
  try {
    return (JSON.parse(value || '[]') as (string | null)[]).filter(
      (l): l is string => !!l,
    )
  } catch {
    return []
  }
}

/**
 * Who a message went to and what it carried, from its stored metadata, for
 * the reader's details and attachment chips. Older mail without metadata
 * gets nothing, and the reader falls back to the recipient column.
 */
function peopleAndFiles(meta: string | null | undefined) {
  try {
    const m = JSON.parse(meta || '{}') as {
      to?: unknown
      cc?: unknown
      attachments?: unknown
    }
    const list = (v: unknown) =>
      Array.isArray(v)
        ? v.filter((a): a is string => typeof a === 'string').slice(0, 50)
        : undefined
    const files = Array.isArray(m.attachments)
      ? m.attachments
          .filter(
            (a): a is { name: string; type?: unknown; size?: unknown } =>
              !!a && typeof a === 'object' && typeof a.name === 'string',
          )
          .map((a) => ({
            name: a.name,
            type: typeof a.type === 'string' ? a.type : '',
            size: typeof a.size === 'number' ? a.size : 0,
          }))
      : undefined
    return { to: list(m.to), cc: list(m.cc), files }
  } catch {
    return {}
  }
}

/** Changes other open tabs should see at once (see live.ts). Draft autosaves aren't among them. */
const LIVE_CHANGES = new Set([
  '/api/flag',
  '/api/act',
  '/api/trash/empty',
  '/api/label',
  '/api/send',
  '/api/schedule',
  '/api/schedule/cancel',
  '/api/workspace/settings',
  '/api/apps/config',
  '/api/outbox',
  '/api/draft/new',
  '/api/draft/delete',
  '/api/import',
])

function announceChange(
  request: Request,
  env: Settings,
  ctx: ExecutionContext,
) {
  ctx.waitUntil(
    latestSeq(d1Store(env.DB))
      .catch(() => 0)
      .then((seq) => announce(env, 'change', tabOf(request), seq || undefined)),
  )
}

export const api = (request: Request, env: Settings, ctx: ExecutionContext) =>
  withOrigin(request, () => answer(request, env, ctx))

async function answer(
  request: Request,
  env: Settings,
  ctx: ExecutionContext,
) {
  const path = new URL(request.url).pathname
  if (path.startsWith('/api/relay/')) return relayEndpoint(request, env, ctx)
  let response
  try {
    response = path.startsWith('/api/v1/')
      ? await v1Api(request, env, ctx)
      : await dispatch(request, env, ctx)
    if (response.webSocket) return response
    if (request.method === 'POST' && response.ok && LIVE_CHANGES.has(path)) {
      announceChange(request, env, ctx)
    }
  } catch (error) {
    const known = error instanceof Problem
    const invalid = error instanceof z.ZodError || error instanceof SyntaxError
    if (!known && !invalid) console.error('powerbox API operation failed', path)
    response = Response.json(
      {
        error: known
          ? error.message
          : invalid
            ? 'Check the submitted fields.'
            : 'The operation could not be completed.',
      },
      { status: known ? error.status : invalid ? 400 : 500 },
    )
  }
  const result = new Response(response.body, response)
  if (!result.headers.has('Cache-Control'))
    result.headers.set('Cache-Control', 'private, no-store')
  result.headers.set('X-Content-Type-Options', 'nosniff')
  return result
}
