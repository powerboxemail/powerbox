import { z } from 'zod'
import { d1Store } from '@powerbox/storage'
import edition from '#edition'
import { Problem, type Settings } from './access'
import { checkRole } from './roles'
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
  attachment,
  inlineImage,
  messageRow,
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
} from './drafts'
import { FOLDERS, searchMessages } from './search'
import {
  ACTIONS,
  SETTABLE,
  act,
  assigneeOf,
  blockedSenders,
  emptyTrash,
  isBlocked,
  isMuted,
  wakeSnoozed,
} from './actions'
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
import { announce, connectLive, tabOf } from './live'
import { avatar } from './avatar'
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
import { appsApi, uploadSource } from './apps/routes'
import { appsRuntime } from './apps/runtime'
import { beforeSend, wants } from './apps/dispatch'
import { appsEnabled } from './apps/enabled'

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
const ok = () => Response.json({ ok: true })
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
    return Response.json(result)
  }
  if (path === '/api/app/source/upload' && !get) {
    if (request.headers.get('origin') !== env.BETTER_AUTH_URL)
      throw new Problem(403, 'Origin mismatch.')
    checkRole(await edition.identity(request, env), request)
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
  if (path.startsWith('/api/auth/')) return edition.auth(request, env)
  const actor = await edition.identity(request, env)
  checkRole(actor, request)
  if (path === '/api/live' && get) {
    // Browsers send Origin with WebSocket handshakes; another site's page
    // can't open one with this person's cookies.
    if (request.headers.get('origin') !== env.BETTER_AUTH_URL)
      throw new Problem(403, 'Origin mismatch.')
    return connectLive(request, env, actor)
  }
  const db = d1Store(env.DB)
  const apps = appsRuntime(env, ctx)
  const appsOn = await appsEnabled(env)
  if (path.startsWith('/api/edition/')) {
    const handled = await edition.api?.(request, {
      env,
      actor,
      apps,
      appsEnabled: appsOn,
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
      setup: relaySetup(env, a),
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
    db.all<Identity>(
      'SELECT address,display_name,source,active,signature FROM addresses ORDER BY address',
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
  if (path === '/api/push/config' && get) {
    const cfg = vapidConfig(env)
    return Response.json({
      enabled: !!cfg,
      publicKey: cfg?.publicKey ?? null,
    })
  }
  if (path === '/api/session' && get) {
    const all = await identities()
    let rows = await db.all<DomainRow>('SELECT * FROM domains ORDER BY name')
    if (rows.some((r) => !r.checked_at)) {
      await Promise.all(rows.filter((r) => !r.checked_at).map(check))
      rows = await db.all<DomainRow>('SELECT * FROM domains ORDER BY name')
    }
    return Response.json({
      ...actor,
      addresses: all.filter((i) => i.active).map((i) => i.address),
      identities: all.filter((i) => i.active),
      domains: rows.map(domainSummary),
      accounts: [...accountRows.values()].map((a) =>
        accountSummary(
          env,
          a,
          rows.filter((r) => r.account_id === a.id).length,
        ),
      ),
      cloudflare: !!accountRows.get(HOME)?.api_token || !!env.CF_API_TOKEN,
      mainAccount: main,
      apps: appsOn,
      storageUsed: await storageUsed(db),
    })
  }
  if (path === '/api/favicon' && get) {
    const domain = (url.searchParams.get('domain') || '').toLowerCase()
    if (!publicHost(domain)) throw new Problem(400, 'Invalid domain.')
    return favicon(domain)
  }
  if (path === '/api/avatar' && get) {
    const email = (url.searchParams.get('email') || '').trim()
    const [local, domain, extra] = email.toLowerCase().split('@')
    if (
      !local ||
      extra !== undefined ||
      email.length > 254 ||
      !publicHost(domain ?? '')
    )
      throw new Problem(400, 'Invalid address.')
    return avatar(db, email)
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
    await check(await domainRow(row.name))
    return Response.json(await domainDetail(await domainRow(row.name)))
  }
  if (path === '/api/address' && !get) {
    const { address, name } = z
      .object({
        address: z.email().toLowerCase().max(254),
        name: z.string().trim().max(120).optional(),
      })
      .parse(await request.json())
    const row = await domainRow(address.split('@')[1])
    const [added] = await db.all(
      "SELECT 1 FROM addresses WHERE address=? AND source='manual'",
      address,
    )
    if (!added) await checkLimit(env, db, 'addresses')
    await changeConfiguration(db, 'address:' + address, async () => {
      await db.run(
        `INSERT INTO addresses(address,created_by,created_at,display_name,source,active) VALUES (?,?,?,?,'manual',1)
        ON CONFLICT(address) DO UPDATE SET active=1, source='manual', display_name=coalesce(excluded.display_name, addresses.display_name)`,
        address,
        actor.email,
        Date.now(),
        name || null,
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
    await recordSync(db, 'address', address, 'upsert')
    return ok()
  }
  if (path === '/api/address/update' && !get) {
    const {
      address,
      name,
      active,
      signature: signature_,
    } = z
      .object({
        address: z.email().toLowerCase(),
        name: z.string().trim().max(120).nullable().optional(),
        active: z.boolean().optional(),
        signature: z.string().max(20000).nullable().optional(),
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
        signature = CASE WHEN ? THEN ? ELSE signature END
      WHERE address=?`,
      name !== undefined ? 1 : 0,
      name || null,
      active === undefined ? null : active ? 1 : 0,
      signature_ !== undefined ? 1 : 0,
      signature && htmlToText(signature) ? signature : null,
      address,
    )
    if (!changed) throw new Problem(404, 'Unknown address.')
    await recordSync(db, 'address', address, 'upsert')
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
    // Snoozed mail that's due comes back even between cron runs.
    await wakeSnoozed(db)
    const [row] = await db.all<{
      inbox: number
      outbox: number
      drafts: number
      quarantine: number
      notifications: number
    }>(
      `SELECT
        (SELECT count(DISTINCT thread_id) FROM messages WHERE folder='inbox' AND unread=1) inbox,
        (SELECT count(*) FROM messages WHERE folder='outbox') outbox,
        (SELECT count(*) FROM drafts WHERE owner=?) drafts,
        (SELECT count(DISTINCT thread_id) FROM messages WHERE folder='quarantine' AND unread=1) quarantine,
        (SELECT count(*) FROM app_notifications WHERE read=0) notifications`,
      actor.email,
    )
    const unread = await db.all<{ address: string; n: number }>(
      "SELECT address, count(DISTINCT thread_id) n FROM messages WHERE folder='inbox' AND unread=1 GROUP BY address",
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
    await wakeSnoozed(db)
    const result = await searchMessages(db, {
      folder,
      query: (url.searchParams.get('q') || '').slice(0, 500),
      page,
      scope: (url.searchParams.get('scope') || '').toLowerCase().slice(0, 254),
      offsetMinutes,
      actorEmail: actor.email,
    })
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
    const rows = await db.all<
      Omit<Mail, 'labels' | 'outgoing'> & {
        meta?: string | null
        labels: string
        raw_key: string | null
        content_key: string | null
        outgoing: number
      }
    >(
      `SELECT m.*, m.raw_key IS NULL outgoing, (SELECT json_group_array(label) FROM message_labels l WHERE l.message_id=m.id) labels
      FROM messages m WHERE thread_id=? AND folder ${trash ? '=' : '<>'} 'trash' ORDER BY created_at DESC,id DESC LIMIT 6 OFFSET ?`,
      threadId,
      page * 5,
    )
    const shown = rows.slice(0, 5)
    const notes = shown.length
      ? await db.all<{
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
      : []
    const senders = [
      ...new Set(
        shown.filter((m) => !m.outgoing).map((m) => m.sender.toLowerCase()),
      ),
    ]
    const blocked = new Set<string>()
    for (const sender of senders)
      if (await isBlocked(db, sender)) blocked.add(sender)
    return Response.json({
      muted: await isMuted(db, threadId),
      assignee: await assigneeOf(db, threadId),
      items: shown.map(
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
      ),
      more: rows.length > 5,
    })
  }
  if (path === '/api/flag' && !get) {
    const { id, field, value } = flag.parse(await request.json())
    if ((field === 'folder') !== (typeof value === 'string'))
      throw new Problem(400, 'Invalid change.')
    await db.run(
      `UPDATE messages SET ${field}=? WHERE id=? ${field === 'folder' ? "AND folder IN ('inbox','archive','quarantine')" : ''}`,
      value,
      id,
    )
    await recordSync(db, 'message', id, 'upsert', { [field]: value })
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
            }),
          )
          .max(2000)
          .optional(),
      })
      .parse(await request.json())
    return Response.json(await act(env, db, input, Date.now(), actor.email))
  }
  if (path === '/api/trash/empty' && !get)
    return Response.json({ changed: await emptyTrash(env, db) })
  if (path === '/api/blocked' && get)
    return Response.json({ items: await blockedSenders(db) })
  if (path === '/api/labels' && get)
    return Response.json({
      items: (
        await db.all<{ label: string }>(
          'SELECT label FROM message_labels GROUP BY label COLLATE NOCASE ORDER BY count(*) DESC, label LIMIT 100',
        )
      ).map((r) => r.label),
    })
  if (path === '/api/label' && !get) {
    const { id, label, add } = z
      .object({
        id: z.string().max(600),
        label: z.string().trim().min(1).max(40),
        add: z.boolean(),
      })
      .parse(await request.json())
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
    await recordSync(db, 'label', id, add ? 'upsert' : 'delete', { label })
    return ok()
  }
  if (path === '/api/note/dismiss' && !get) {
    const { id } = z
      .object({ id: z.number().int().positive() })
      .parse(await request.json())
    await db.run('DELETE FROM message_notes WHERE id=?', id)
    return ok()
  }
  if (path === '/api/export.mbox' && get) {
    const folder = url.searchParams.get('folder') || undefined
    const address = url.searchParams.get('address') || undefined
    const domain = url.searchParams.get('domain') || undefined
    const stream = await exportMbox(env, db, { folder, address, domain })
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
    return attachment(
      env,
      await messageRow(db, url.searchParams.get('id') || ''),
      index,
    )
  }
  if (path === '/api/message' && get) {
    // Sanitized HTML for the reader's sandboxed frame.
    const row = await messageRow(db, url.searchParams.get('id') || '')
    return Response.json(
      await renderMessage(env, db, row, url.searchParams.get('images') === '1'),
    )
  }
  if (path === '/api/inline' && get)
    return inlineImage(
      env,
      await messageRow(db, url.searchParams.get('id') || ''),
      url.searchParams.get('cid') || '',
    )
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
    await setTrusted(db, sender, trusted)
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
        from: z.string().max(254).optional(),
        to: z.string().max(4000).optional(),
        subject: z.string().max(500).optional(),
        parent: z.string().max(512).optional(),
        mode: z.enum(['reply', 'replyAll', 'forward']).optional(),
        timeZone: z.string().max(64).optional(),
      })
      .parse(await request.json())
    return Response.json(await newDraft(env, db, actor.email, input))
  }
  if (path === '/api/draft' && !get) {
    const { version, ...content } = draftSchema
      .extend({ version: z.number().int().min(1).nullable() })
      .parse(await request.json())
    return Response.json(await saveDraft(db, actor.email, content, version))
  }
  if (path === '/api/draft/delete' && !get) {
    const { id } = z.object({ id: z.uuid() }).parse(await request.json())
    await deleteDraft(env, db, actor.email, id)
    return ok()
  }
  if (path === '/api/upload' && get)
    return getUpload(
      env,
      db,
      actor.email,
      z.uuid().parse(url.searchParams.get('id')),
    )
  if (path === '/api/upload/delete' && !get) {
    const { id } = z.object({ id: z.uuid() }).parse(await request.json())
    await deleteUpload(env, db, actor.email, id)
    return ok()
  }
  if (path === '/api/send' && !get) {
    const input = z
      .object({ id: z.uuid(), force: z.boolean().optional() })
      .and(legacyDraft.partial())
      .parse(await request.json())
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
      await saveDraft(db, actor.email, content, stored?.version ?? null)
    }
    const draft = await getDraft(db, actor.email, input.id)
    const owner = await accountForAddress(db, env, draft.from.toLowerCase())
    if (!input.force && appsOn) {
      const warnings = await beforeSend(apps, actor.email, input.id).catch(
        () => [],
      )
      if (warnings.length)
        return Response.json(
          {
            error:
              warnings.length === 1
                ? `${warnings[0].name}: ${warnings[0].message}`
                : 'Your apps flagged this message.',
            warnings,
          },
          { status: 409 },
        )
    }
    if (!actor.send)
      throw new Problem(403, 'You do not have permission to send mail.')
    await sendStoredDraft(
      env,
      db,
      actor.email,
      input.id,
      transportFor(env, owner),
      undefined,
      { actor, account: owner },
    )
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
      draft: await resolveOutbox(env, db, actor.email, id, action),
    })
  }
  if (
    appsOn &&
    (path.startsWith('/api/app') ||
      path.startsWith('/api/builder') ||
      path.startsWith('/api/notifications'))
  ) {
    const builder = path === '/api/builder' && !get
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
  '/api/outbox',
  '/api/draft/new',
  '/api/draft/delete',
  '/api/import',
])

export async function api(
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
      const seq = await latestSeq(d1Store(env.DB)).catch(() => 0)
      ctx.waitUntil(announce(env, 'change', tabOf(request), seq || undefined))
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
