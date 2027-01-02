import { z } from 'zod'
import { MODES, type Manifest, type Permission } from '@powerbox/powerapps'
import { Problem } from '../access'
import { checkLimit, countAiCall } from '../limits'
import { codeHash, inspectCode, previewSpec, replay, streamTurn, MAX_CODE, type BuildMessage } from './builder'
import { AiUnavailable, hasAi } from './ai'
import { providerInfo, providerOptions, PROVIDERS } from './providers'
import { config, setConfig, defaults } from './config'
import { undoActivity } from './effects'
import { allTemplates, permissionList } from './extensions'
import { composeCards, homeCards, panelCards, runCommand, widgetCards } from './dispatch'
import { checkUrl, knowledgeKey, MAX_FILE_BYTES, removeSource, type SourceRow } from './knowledge'
import { countPast, lastPast, startPast, stopPast } from './past'
import { arrangeHome, MAX_HOME, PLACES, placesFor, setOnHome, setPlace } from './places'
import { NEEDS_PAID, type AppsRuntime } from './runner'
import {
  appRow,
  codeOf,
  currentManifest,
  maskedSettings,
  normalizeSettings,
  specOf,
  template,
  type AppRow,
} from './store'
import { pendingWork, retryWork } from './work'

const ok = () => Response.json({ ok: true })
const appId = z.string().regex(/^[a-z][a-z0-9-]{1,39}$/)
const widgetId = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/)
const addressScope = z
  .array(
    z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^(\*|@[a-z0-9.-]+\.[a-z]{2,63}|[^\s@]+@[a-z0-9.-]+\.[a-z]{2,63})$/, 'Use *, @domain or a full address.'),
  )
  .min(1)
  .max(40)
const hostList = z
  .array(z.string().trim().toLowerCase().regex(/^(\*\.)?([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, 'Use a hostname, like api.example.com.'))
  .max(20)
const emails = z.array(z.email().toLowerCase().max(254)).max(20)
const permissions = permissionList()
const autopilot = z.object({
  minConfidence: z.number().min(0).max(1),
  intents: z.array(z.string().trim().max(60)).max(50),
})
// A message being written, as it is on screen; it may not be saved yet.
const writing = z.object({
  id: z.string().uuid(),
  from: z.string().trim().toLowerCase().max(254),
  to: z.string().max(20_000),
  cc: z.string().max(20_000),
  bcc: z.string().max(20_000),
  subject: z.string().max(500),
  // As HTML, which keeps where lines end.
  written: z.string().transform((v) => v.slice(0, 200_000)),
  selection: z.string().transform((v) => v.slice(0, 200_000)),
  attachments: z.array(z.string().max(300)).max(100),
  parent: z.string().max(600).nullable(),
})
const settingsInput = z.record(z.string().max(40), z.unknown())

const parse = <T>(text: string, fallback: T) => {
  try {
    return JSON.parse(text) as T
  } catch {
    return fallback
  }
}

type SummaryRow = Pick<AppRow,
  'id' | 'name' | 'description' | 'template' | 'version' | 'manifest' | 'mode' | 'granted' |
  'addresses' | 'last_run_at' | 'last_error' | 'last_error_at' | 'failures'
>
function summary(row: SummaryRow, stats?: { events: number; ai_calls: number; applied: number }) {
  const manifest = currentManifest(row)
  return {
    id: row.id,
    // A built-in app reads as its current version does, not as it did when installed.
    name: row.template ? manifest.name : row.name,
    description: row.template ? manifest.description : row.description,
    icon: manifest.icon ?? null,
    template: row.template,
    version: row.version,
    appVersion: manifest.version,
    mode: row.mode,
    gate: !!manifest.gate,
    past: !!manifest.past,
    events: manifest.events,
    widgets: manifest.widgets ?? [],
    chips: !!manifest.chips,
    requested: manifest.permissions,
    granted: parse<Permission[]>(row.granted, []).filter((p) => manifest.permissions.includes(p)),
    addresses: parse<string[]>(row.addresses, []),
    commands: manifest.commands ?? [],
    lastRunAt: row.last_run_at,
    lastError: row.last_error,
    lastErrorAt: row.last_error_at,
    failures: row.failures,
    stats: stats ?? { events: 0, ai_calls: 0, applied: 0 },
  }
}

const templateSummary = (t: ReturnType<typeof allTemplates>[number]) => ({
  id: t.id,
  name: t.manifest.name,
  description: t.manifest.description,
  icon: t.manifest.icon ?? null,
  events: t.manifest.events,
  widgets: t.manifest.widgets ?? [],
  chips: !!t.manifest.chips,
  commands: t.manifest.commands ?? [],
  gate: !!t.manifest.gate,
  permissions: t.manifest.permissions,
  network: t.manifest.network ?? [],
  settings: t.manifest.settings ?? [],
})

async function detail(rt: AppsRuntime, id: string) {
  const { db } = rt
  const row = await appRow(db, id)
  const { manifest, code } = codeOf(row)
  const since = new Date(Date.now() - 13 * 86_400_000).toISOString().slice(0, 10)
  const [usage, versions, sources, memory, counts, pastRun] = await Promise.all([
    db.all<{ day: string; events: number; ai_calls: number; tokens: number }>(
      'SELECT day,events,ai_calls,tokens FROM app_usage WHERE app_id=? AND day>=? ORDER BY day',
      id,
      since,
    ),
    db.all<{ version: number; note: string | null; created_at: number }>(
      'SELECT version,note,created_at FROM app_versions WHERE app_id=? ORDER BY version DESC LIMIT 30',
      id,
    ),
    db.all<SourceRow>('SELECT * FROM app_sources WHERE app_id=? ORDER BY created_at', id),
    db.all<{ id: string; fact: string; origin: string; created_at: number }>(
      'SELECT id,fact,origin,created_at FROM app_memory WHERE app_id=? ORDER BY created_at DESC',
      id,
    ),
    db.all<{ storage: number; drafts: number; waiting: number; failed: number }>(
      `SELECT (SELECT count(*) FROM app_storage WHERE app_id=?1) storage, (SELECT count(*) FROM app_drafts WHERE app_id=?1) drafts,
      (SELECT count(*) FROM app_work WHERE app_id=?1 AND state='waiting') waiting,
      (SELECT count(*) FROM app_work WHERE app_id=?1 AND state='failed') failed`,
      id,
    ),
    lastPast(rt, id),
  ])
  return {
    ...summary(row),
    manifest,
    code,
    settings: maskedSettings(manifest.settings ?? [], parse(row.settings, {})),
    network: parse<string[]>(row.network, []),
    forwardTo: parse<string[]>(row.forward_to, []),
    autopilot: parse(row.autopilot, { minConfidence: 0.8, intents: [] }),
    aiDailyLimit: row.ai_daily_limit,
    usage,
    versions,
    sources: sources.map((s) => ({
      id: s.id,
      kind: s.kind,
      title: s.title,
      url: s.kind === 'page' || s.kind === 'site' ? s.url : null,
      status: s.status,
      error: s.error,
      chunks: s.chunks,
      refreshHours: s.refresh_hours,
      refreshedAt: s.refreshed_at,
    })),
    memory,
    storedKeys: counts[0]?.storage ?? 0,
    openDrafts: counts[0]?.drafts ?? 0,
    waiting: counts[0]?.waiting ?? 0,
    failed: counts[0]?.failed ?? 0,
    pastRun,
  }
}

async function saveVersion(rt: AppsRuntime, row: { id: string; version: number }, manifest: Manifest, code: string, hash: string, note: string | null) {
  await rt.db.run(
    'INSERT INTO app_versions(app_id,version,manifest,code,code_hash,note,created_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT DO NOTHING',
    row.id,
    row.version,
    JSON.stringify(manifest),
    code,
    hash,
    note,
    Date.now(),
  )
}

async function removeApp(rt: AppsRuntime, id: string) {
  const { db, env } = rt
  for (const s of await db.all<SourceRow>('SELECT * FROM app_sources WHERE app_id=?', id)) await removeSource(env, db, s)
  for (const table of ['app_storage', 'app_memory', 'app_versions', 'app_activity', 'app_runs', 'app_usage', 'app_drafts', 'app_panel_cache', 'app_notifications', 'app_work', 'app_past', 'app_places', 'app_widgets'])
    await db.run(`DELETE FROM ${table} WHERE app_id=?`, id)
  await db.run('DELETE FROM message_notes WHERE app_id=?', id)
  await db.run('DELETE FROM message_chips WHERE app_id=?', id)
  await db.run('DELETE FROM apps WHERE id=?', id)
}

/**
 * What a change to an app was, for the audit log. Settings are named, not
 * quoted: they can hold keys and passwords.
 */
export function appChange(input: Record<string, unknown>): string | null {
  const list = (value: unknown) => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : null)
  const names = (label: string, value: unknown) => {
    const found = list(value)
    return found && `${label}: ${found.join(', ') || 'none'}`
  }
  const settings = input.settings && typeof input.settings === 'object' ? Object.keys(input.settings) : []
  return (
    [
      typeof input.mode === 'string' && 'Mode: ' + (MODE_NAMES[input.mode] ?? input.mode),
      typeof input.provider === 'string' && 'AI provider: ' + input.provider,
      typeof input.paused === 'boolean' && (input.paused ? 'All apps paused' : 'All apps resumed'),
      names('Permissions', input.granted),
      names('Addresses', input.addresses),
      names('Websites', input.network),
      names('Forwards to', input.forwardTo),
      typeof input.aiDailyLimit === 'number' && `AI calls a day: ${input.aiDailyLimit}`,
      typeof input.version === 'number' && `Version ${input.version}`,
      typeof input.days === 'number' && `Last ${input.days} days`,
      settings.length > 0 && 'Settings: ' + settings.join(', '),
    ]
      .filter(Boolean)
      .join(' · ') || null
  )
}
const MODE_NAMES: Record<string, string> = { off: 'Off', 'dry-run': 'Test only', draft: 'Draft', autopilot: 'Autopilot' }

/** Owner endpoints for Powerapps. Returns null for paths it doesn't own. */
export async function appsApi(
  rt: AppsRuntime,
  request: Request,
  owner: { email: string; addresses: string[]; domains: string[] },
): Promise<Response | null> {
  const url = new URL(request.url)
  const path = url.pathname
  const get = request.method === 'GET'
  const { db, env } = rt
  const body = async <T extends z.ZodType>(schema: T): Promise<z.infer<T>> => schema.parse(await request.json())

  if (path === '/api/apps' && get) {
    const firstDay = new Date(Date.now() - 6 * 86_400_000).toISOString().slice(0, 10)
    const since = Date.parse(firstDay)
    const [rows, stats, applied, settings, runs, providers, builds] = await Promise.all([
      db.all<SummaryRow>(`SELECT id,name,description,template,version,manifest,mode,granted,
        addresses,last_run_at,last_error,last_error_at,failures FROM apps ORDER BY created_at, id`),
      db.all<{ app_id: string; events: number; ai_calls: number }>(
        'SELECT app_id, sum(events) events, sum(ai_calls) ai_calls FROM app_usage WHERE day>=? GROUP BY app_id',
        firstDay,
      ),
      db.all<{ app_id: string; n: number }>(
        "SELECT app_id, count(*) n FROM app_activity WHERE at>=? AND status IN ('applied','downgraded') GROUP BY app_id",
        since,
      ),
      config(db),
      db.all<{ runs: number; errors: number; averageMs: number; waiting: number }>(
        `SELECT count(*) runs, coalesce(sum(error IS NOT NULL),0) errors, coalesce(round(avg(duration_ms)),0) averageMs,
          (SELECT count(*) FROM app_work WHERE state='waiting') waiting
         FROM app_runs WHERE at>=?`,
        since,
      ),
      db.all(
        `SELECT provider, purpose, sum(calls) calls, sum(errors) errors, sum(tokens) tokens,
          round(sum(duration_ms)*1.0/sum(calls)) averageMs FROM app_ai_usage
         WHERE day>=? GROUP BY provider,purpose ORDER BY provider,purpose`,
        firstDay,
      ),
      db.all<{ id: string; app_id: string | null; title: string | null; updated_at: number }>(
        `SELECT id,app_id,updated_at, substr(json_extract(messages,'$[0].content'),1,120) title
       FROM app_builds ORDER BY updated_at DESC LIMIT 25`,
      ),
    ])
    const fallback = defaults()
    const selected = providerInfo(env, settings.provider)
    const usage = new Map(stats.map((s) => [s.app_id, s]))
    const actions = new Map(applied.map((a) => [a.app_id, a.n]))
    return Response.json({
      apps: rows.map((r) =>
        summary(r, {
          events: usage.get(r.id)?.events ?? 0,
          ai_calls: usage.get(r.id)?.ai_calls ?? 0,
          applied: actions.get(r.id) ?? 0,
        }),
      ),
      templates: allTemplates().map(templateSummary),
      metrics: { ...runs[0], providers },
      providers: providerOptions(env),
      config: {
        provider: selected.id,
        paused: settings.paused === '1',
        timezone: settings.timezone,
        quarantineDays: Number(settings['quarantine.days']),
        models: {
          text: settings['model.text'],
          code: settings['model.code'],
          embedding: settings['model.embedding'],
        },
        defaults: { text: fallback['model.text'], code: fallback['model.code'], embedding: fallback['model.embedding'] },
      },
      bindings: { loader: !!env.LOADER, ai: selected.available, vectorize: !!env.VECTORIZE, queue: !!env.APP_EVENTS },
      outside: selected.available && selected.host ? { host: selected.host, model: selected.model } : null,
      builds: builds.map((b) => {
        return { id: b.id, appId: b.app_id, title: b.title ?? 'New app', updatedAt: b.updated_at }
      }),
    })
  }

  if (path === '/api/apps/config' && !get) {
    const input = await body(
      z.object({
        paused: z.boolean().optional(),
        provider: z.enum(PROVIDERS).optional(),
        timezone: z.string().max(64).optional(),
        quarantineDays: z.number().int().min(1).max(365).optional(),
        models: z
          .object({
            text: z.string().regex(/^@cf\/[\w./-]+$/).optional(),
            code: z.string().regex(/^@cf\/[\w./-]+$/).optional(),
            embedding: z.string().regex(/^@cf\/[\w./-]+$/).optional(),
          })
          .optional(),
      }),
    )
    if (input.provider && !hasAi(env, input.provider))
      throw new Problem(409, 'Set up this provider on the Worker before selecting it.')
    if (input.timezone) {
      try {
        new Intl.DateTimeFormat('en', { timeZone: input.timezone })
      } catch {
        throw new Problem(400, 'Unknown time zone.')
      }
    }
    await setConfig(db, {
      provider: input.provider,
      paused: input.paused === undefined ? undefined : input.paused ? '1' : '0',
      timezone: input.timezone,
      'quarantine.days': input.quarantineDays?.toString(),
      'model.text': input.models?.text,
      'model.code': input.models?.code,
      'model.embedding': input.models?.embedding,
    })
    return ok()
  }

  if (path === '/api/app' && get) return Response.json(await detail(rt, appId.parse(url.searchParams.get('id'))))

  if (path === '/api/app/install' && !get) {
    if (!env.LOADER) throw new Problem(503, NEEDS_PAID)
    const input = await body(
      z.object({
        template: appId.optional(),
        code: z.string().max(MAX_CODE).optional(),
        settings: settingsInput.default({}),
        addresses: addressScope.default(['*']),
        granted: permissions,
        mode: z.enum(MODES).default('dry-run'),
        network: hostList.default([]),
        forwardTo: emails.default([]),
        buildId: z.string().uuid().optional(),
      }),
    )
    let manifest: Manifest
    let code: string | null = null
    let hash: string
    if (input.template) {
      const t = template(input.template)
      if (!t) throw new Problem(404, 'Unknown built-in app.')
      manifest = t.manifest
      hash = t.hash
    } else if (input.code) {
      manifest = (await inspectCode(rt, input.code)).manifest
      code = input.code
      hash = await codeHash(code)
    } else throw new Problem(400, 'Choose a built-in app or provide code.')
    const [exists] = await db.all('SELECT 1 FROM apps WHERE id=?', manifest.id)
    if (exists) throw new Problem(409, `An app with the id ${manifest.id} is already installed. Update it instead.`)
    if (input.mode !== 'off') await checkLimit(env, db, 'apps')
    const settings = await normalizeSettings(env, manifest.id, manifest.settings ?? [], input.settings, {})
    for (const f of manifest.settings ?? [])
      if (f.required && (settings[f.key] === null || settings[f.key] === '' || (Array.isArray(settings[f.key]) && !(settings[f.key] as unknown[]).length)))
        throw new Problem(400, `${f.label} is required.`)
    const now = Date.now()
    await db.run(
      `INSERT INTO apps(id,name,description,template,version,manifest,code,code_hash,mode,granted,addresses,network,forward_to,settings,created_at,updated_at)
      VALUES (?,?,?,?,1,?,?,?,?,?,?,?,?,?,?,?)`,
      manifest.id,
      manifest.name,
      manifest.description,
      input.template ?? null,
      JSON.stringify(manifest),
      code,
      hash,
      input.mode,
      JSON.stringify(input.granted.filter((p) => manifest.permissions.includes(p))),
      JSON.stringify(input.addresses),
      JSON.stringify(input.network),
      JSON.stringify(input.forwardTo),
      JSON.stringify(settings),
      now,
      now,
    )
    if (code) await saveVersion(rt, { id: manifest.id, version: 1 }, manifest, code, hash, 'Installed')
    if (input.buildId) await db.run('UPDATE app_builds SET app_id=? WHERE id=?', manifest.id, input.buildId)
    return Response.json(await detail(rt, manifest.id))
  }

  if (path === '/api/app/update' && !get) {
    const input = await body(
      z.object({
        id: appId,
        mode: z.enum(MODES).optional(),
        settings: settingsInput.optional(),
        addresses: addressScope.optional(),
        granted: permissions.optional(),
        network: hostList.optional(),
        forwardTo: emails.optional(),
        autopilot: autopilot.optional(),
        aiDailyLimit: z.number().int().min(0).max(100_000).optional(),
      }),
    )
    const row = await appRow(db, input.id)
    if (row.mode === 'off' && input.mode && input.mode !== 'off') {
      await checkLimit(env, db, 'apps')
    }
    const fields = codeOf(row).manifest.settings ?? []
    const settings = input.settings
      ? await normalizeSettings(env, row.id, fields, input.settings, parse(row.settings, {}))
      : null
    await db.run(
      `UPDATE apps SET mode=coalesce(?,mode), settings=coalesce(?,settings), addresses=coalesce(?,addresses), granted=coalesce(?,granted),
      network=coalesce(?,network), forward_to=coalesce(?,forward_to), autopilot=coalesce(?,autopilot), ai_daily_limit=coalesce(?,ai_daily_limit),
      failures=CASE WHEN ? IS NOT NULL THEN 0 ELSE failures END, updated_at=max(updated_at+1,?) WHERE id=?`,
      input.mode ?? null,
      settings ? JSON.stringify(settings) : null,
      input.addresses ? JSON.stringify(input.addresses) : null,
      input.granted ? JSON.stringify(input.granted) : null,
      input.network ? JSON.stringify(input.network) : null,
      input.forwardTo ? JSON.stringify(input.forwardTo) : null,
      input.autopilot ? JSON.stringify(input.autopilot) : null,
      input.aiDailyLimit ?? null,
      input.mode ?? null,
      Date.now(),
      row.id,
    )
    await db.run('DELETE FROM app_panel_cache WHERE app_id=?', row.id)
    return Response.json(await detail(rt, row.id))
  }

  if (path === '/api/app/code' && !get) {
    const input = await body(
      z.object({
        id: appId,
        code: z.string().max(MAX_CODE),
        note: z.string().trim().max(200).optional(),
        granted: permissions.optional(),
        buildId: z.string().uuid().optional(),
        confirm: z.boolean().optional(),
      }),
    )
    const row = await appRow(db, input.id)
    const { manifest } = await inspectCode(rt, input.code)
    if (manifest.id !== row.id) throw new Problem(400, `The code’s manifest id is ${manifest.id}, but this app is ${row.id}.`)
    const previous = codeOf(row)
    if (!row.template) await saveVersion(rt, row, previous.manifest, previous.code, previous.hash, null)
    const current = parse<Permission[]>(row.granted, [])
    const added = manifest.permissions.filter((p) => !current.includes(p))
    const approvedHosts = [...(previous.manifest.network ?? []), ...parse<string[]>(row.network, [])]
    const hosts = (manifest.network ?? []).filter((h) => !approvedHosts.includes(h))
    const gate = !!manifest.gate && !previous.manifest.gate
    const changes = [
      added.length ? 'new permissions: ' + added.join(', ') : '',
      hosts.length ? 'new websites: ' + hosts.join(', ') : '',
      gate ? 'it now checks mail before your inbox' : '',
    ].filter(Boolean)
    if (changes.length && (!input.confirm || (added.length && !input.granted)))
      throw new Problem(409, `This version changes what the app can do (${changes.join('; ')}). Review and approve the changes to update.`)
    const granted = (input.granted ?? current).filter((p) => manifest.permissions.includes(p))
    const hash = await codeHash(input.code)
    const version = row.version + 1
    await db.run(
      'UPDATE apps SET template=NULL, code=?, code_hash=?, manifest=?, name=?, description=?, version=?, granted=?, failures=0, last_error=NULL, updated_at=max(updated_at+1,?) WHERE id=?',
      input.code,
      hash,
      JSON.stringify(manifest),
      manifest.name,
      manifest.description,
      version,
      JSON.stringify(granted),
      Date.now(),
      row.id,
    )
    await saveVersion(rt, { id: row.id, version }, manifest, input.code, hash, input.note ?? null)
    if (input.buildId) await db.run('UPDATE app_builds SET app_id=? WHERE id=?', row.id, input.buildId)
    return Response.json(await detail(rt, row.id))
  }

  if (path === '/api/app/rollback' && !get) {
    const input = await body(z.object({ id: appId, version: z.number().int().min(1) }))
    const row = await appRow(db, input.id)
    const [v] = await db.all<{ manifest: string; code: string; code_hash: string }>(
      'SELECT manifest,code,code_hash FROM app_versions WHERE app_id=? AND version=?',
      row.id,
      input.version,
    )
    if (!v) throw new Problem(404, 'Unknown version.')
    const manifest = JSON.parse(v.manifest) as Manifest
    const current = codeOf(row)
    const version = row.version + 1
    if (!row.template) await saveVersion(rt, row, current.manifest, current.code, current.hash, null)
    const granted = parse<Permission[]>(row.granted, []).filter((p) => manifest.permissions.includes(p))
    await db.run(
      'UPDATE apps SET template=NULL, code=?, code_hash=?, manifest=?, name=?, description=?, version=?, granted=?, failures=0, updated_at=max(updated_at+1,?) WHERE id=?',
      v.code,
      v.code_hash,
      v.manifest,
      manifest.name,
      manifest.description,
      version,
      JSON.stringify(granted),
      Date.now(),
      row.id,
    )
    await saveVersion(rt, { id: row.id, version }, manifest, v.code, v.code_hash, `Restored version ${input.version}`)
    return Response.json(await detail(rt, row.id))
  }

  if (path === '/api/app/remove' && !get) {
    const { id } = await body(z.object({ id: appId }))
    await appRow(db, id)
    await removeApp(rt, id)
    return ok()
  }

  if (path === '/api/app/activity' && get) {
    const id = appId.parse(url.searchParams.get('id'))
    const before = z.coerce.number().int().positive().optional().parse(url.searchParams.get('before') || undefined)
    const status = url.searchParams.get('status') || ''
    const rows = await db.all<{
      id: number
      at: number
      event: string
      message_id: string | null
      effect: string
      status: string
      detail: string | null
      undo: string | null
      subject: string | null
      thread_id: string | null
      folder: string | null
    }>(
      `SELECT a.*, m.subject, m.thread_id, m.folder FROM app_activity a LEFT JOIN messages m ON m.id=a.message_id
      WHERE a.app_id=? AND (? IS NULL OR a.id<?) AND (?='' OR a.status=?) ORDER BY a.id DESC LIMIT 51`,
      id,
      before ?? null,
      before ?? null,
      status,
      status,
    )
    const runs = before
      ? []
      : await db.all<{ id: number; at: number; event: string; duration_ms: number; effects: number; error: string | null; logs: string }>(
          'SELECT id,at,event,duration_ms,effects,error,logs FROM app_runs WHERE app_id=? ORDER BY id DESC LIMIT 30',
          id,
        )
    return Response.json({
      items: rows.slice(0, 50).map((r) => ({
        id: r.id,
        at: r.at,
        event: r.event,
        messageId: r.message_id,
        threadId: r.thread_id,
        folder: r.folder,
        subject: r.subject,
        effect: parse<{ type: string }>(r.effect, { type: '?' }),
        status: r.status,
        detail: r.detail,
        undoable: !!r.undo && (r.status === 'applied' || r.status === 'downgraded'),
      })),
      more: rows.length > 50,
      work: before
        ? []
        : (await pendingWork(db, id)).map((w) => ({
            event: w.event,
            messageId: w.message_id,
            threadId: w.thread_id,
            folder: w.folder,
            subject: w.subject,
            state: w.state,
            attempts: w.attempts,
            at: w.at,
            error: w.error,
          })),
      runs: runs.map((r) => ({ ...r, logs: parse<string[]>(r.logs, []) })),
    })
  }

  if (path === '/api/app/undo' && !get) {
    const { activity } = await body(z.object({ activity: z.number().int().positive() }))
    await undoActivity(rt, activity)
    return ok()
  }

  if (path === '/api/app/replay' && !get) {
    const input = await body(
      z.object({
        id: appId.optional(),
        code: z.string().max(MAX_CODE).optional(),
        /** A built-in app that isn't installed yet, with the setup being chosen. */
        template: appId.optional(),
        granted: permissions.optional(),
        settings: settingsInput.optional(),
        addresses: addressScope.optional(),
        limit: z.number().int().min(1).max(50).default(15),
      }),
    )
    let spec
    if (input.code) {
      const { manifest } = await inspectCode(rt, input.code)
      const row = input.id ? await appRow(db, input.id).catch(() => null) : null
      spec = await previewSpec(rt, {
        code: input.code,
        manifest,
        appId: row?.id ?? null,
        settings: input.settings ?? {},
        granted: input.granted,
        addresses: input.addresses ?? (row ? parse<string[]>(row.addresses, ['*']) : ['*']),
      })
      // New code for an installed app runs with that app's settings.
      if (row && !input.settings) spec.settings = { ...spec.settings, ...(await specOf(env, row)).settings }
    } else if (input.id) {
      const row = await appRow(db, input.id)
      const installed = await specOf(env, row)
      // Show what the app would do in its own mode; Off and Dry run show Autopilot.
      const mode = installed.mode === 'draft' ? ('draft' as const) : ('autopilot' as const)
      spec = { ...installed, preview: true, mode, network: [] }
    } else if (input.template) {
      const t = template(input.template)
      if (!t) throw new Problem(404, 'Unknown built-in app.')
      spec = await previewSpec(rt, { code: t.code, manifest: t.manifest, settings: input.settings, addresses: input.addresses, granted: input.granted })
    } else throw new Problem(400, 'Choose an app or provide code to test.')
    return Response.json({ items: await replay(rt, spec, input.limit) })
  }

  if (path === '/api/app/command' && !get) {
    const input = await body(
      z.object({
        id: appId,
        command: z.string().max(40),
        messageId: z.string().max(600).nullable().optional(),
        // From a card's button: small values the app put there itself.
        args: z.record(z.string().max(40), z.union([z.string().max(1000), z.number(), z.boolean(), z.null()])).optional(),
        draft: writing.optional(),
      }),
    )
    return Response.json(await runCommand(rt, input.id, input.command, input.messageId ?? null, input.args, input.draft))
  }

  // Asks with the message in the body, as it may only be on screen.
  if (path === '/api/app/compose' && !get) return Response.json({ items: await composeCards(rt, (await body(z.object({ draft: writing }))).draft, owner.email) })

  if (path === '/api/app/home' && get) return Response.json(await homeCards(rt, appId.parse(url.searchParams.get('id'))))

  if (path === '/api/app/widget' && get)
    return Response.json(await widgetCards(rt, appId.parse(url.searchParams.get('id')), widgetId.parse(url.searchParams.get('widget'))))

  if (path === '/api/app/past' && get) {
    const id = appId.parse(url.searchParams.get('id'))
    const days = z.coerce.number().int().min(1).max(3650).parse(url.searchParams.get('days'))
    return Response.json({ messages: await countPast(rt, await specOf(env, await appRow(db, id)), days) })
  }

  if (path === '/api/app/past' && !get) {
    const input = await body(z.object({ id: appId, days: z.number().int().min(1).max(3650) }))
    await startPast(rt, input.id, input.days)
    return Response.json(await detail(rt, input.id))
  }

  if (path === '/api/app/past/stop' && !get) {
    const { id } = await body(z.object({ id: appId }))
    await stopPast(rt, id)
    return Response.json(await detail(rt, id))
  }

  if (path === '/api/app/retry' && !get) {
    const { id } = await body(z.object({ id: appId }))
    const row = await appRow(db, id)
    if (row.mode === 'off') throw new Problem(409, `Turn ${row.name} on first.`)
    return Response.json({ queued: await retryWork(rt, id) })
  }

  if (path === '/api/app/panel' && get) return Response.json({ items: await panelCards(rt, url.searchParams.get('message') || '', owner.email) })

  // Each person arranges their own screens, so this isn't for admins only.
  if (path === '/api/app/places' && get) return Response.json(await placesFor(db, owner.email))

  if (path === '/api/app/places' && !get) {
    const input = await body(z.object({ id: appId, place: z.enum(PLACES), shown: z.boolean() }))
    await setPlace(db, owner.email, input.id, input.place, input.shown)
    return Response.json(await placesFor(db, owner.email))
  }

  if (path === '/api/app/on-home' && !get) {
    const input = await body(z.object({ id: appId, widget: widgetId, shown: z.boolean() }))
    await setOnHome(db, owner.email, input.id, input.widget, input.shown)
    return Response.json(await placesFor(db, owner.email))
  }

  if (path === '/api/app/arrange' && !get) {
    const { items } = await body(z.object({ items: z.array(z.object({ app: appId, widget: widgetId, size: z.enum(['small', 'wide']) })).max(MAX_HOME) }))
    await arrangeHome(db, owner.email, items)
    return Response.json(await placesFor(db, owner.email))
  }

  if (path === '/api/app/commands' && get) {
    const rows = await db.all<AppRow>("SELECT * FROM apps WHERE mode<>'off' ORDER BY name")
    return Response.json({
      items: rows.flatMap((r) =>
        (codeOf(r).manifest.commands ?? []).filter((c) => c.context === 'message' || c.context === 'global').map((c) => ({ app: r.id, appName: r.name, addresses: parse<string[]>(r.addresses, ['*']), ...c })),
      ),
      knowledge: rows
        .filter((r) => parse<string[]>(r.granted, []).includes('knowledge') && codeOf(r).manifest.permissions.includes('knowledge'))
        .map((r) => ({ id: r.id, name: r.name })),
    })
  }

  if (path === '/api/app/source' && !get) {
    const input = await body(
      z.object({
        id: appId,
        kind: z.enum(['page', 'site', 'text', 'thread']),
        url: z.string().max(2000).optional(),
        title: z.string().trim().max(200).optional(),
        text: z.string().max(500_000).optional(),
        refreshHours: z.number().int().min(1).max(24 * 30).nullable().optional(),
      }),
    )
    const row = await appRow(db, input.id)
    const sourceId = crypto.randomUUID()
    let title = input.title || ''
    let target: string | null = null
    let key: string | null = null
    if (input.kind === 'page' || input.kind === 'site') {
      target = checkUrl(input.url ?? '')
      title ||= new URL(target).hostname + new URL(target).pathname.replace(/\/$/, '')
    } else if (input.kind === 'thread') {
      const [m] = await db.all<{ thread_id: string; subject: string }>(
        'SELECT thread_id,subject FROM messages WHERE thread_id=? OR id=? LIMIT 1',
        input.url ?? '',
        input.url ?? '',
      )
      if (!m) throw new Problem(404, 'Unknown conversation.')
      target = m.thread_id
      title ||= 'Conversation: ' + m.subject
    } else {
      if (!input.text?.trim()) throw new Problem(400, 'Paste some text.')
      key = knowledgeKey(row.id, sourceId)
      await env.MAIL.put(key, input.text, { httpMetadata: { contentType: 'text/plain; charset=utf-8' } })
      title ||= input.text.trim().split('\n')[0].slice(0, 80)
    }
    await db.run(
      'INSERT INTO app_sources(id,app_id,kind,title,url,r2_key,refresh_hours,created_at) VALUES (?,?,?,?,?,?,?,?)',
      sourceId,
      row.id,
      input.kind,
      title,
      target,
      key,
      input.kind === 'page' || input.kind === 'site' ? (input.refreshHours ?? 24 * 7) : null,
      Date.now(),
    )
    await rt.enqueue({ type: 'knowledge', sourceId })
    return Response.json(await detail(rt, row.id))
  }

  if (path === '/api/app/source/action' && !get) {
    const input = await body(z.object({ source: z.string().uuid(), action: z.enum(['refresh', 'remove']) }))
    const [source] = await db.all<SourceRow>('SELECT * FROM app_sources WHERE id=?', input.source)
    if (!source) throw new Problem(404, 'Unknown source.')
    if (input.action === 'remove') await removeSource(env, db, source)
    else {
      await db.run("UPDATE app_sources SET status='pending', error=NULL WHERE id=?", source.id)
      await rt.enqueue({ type: 'knowledge', sourceId: source.id })
    }
    return Response.json(await detail(rt, source.app_id))
  }

  if (path === '/api/app/memory' && !get) {
    const input = await body(z.object({ id: appId, fact: z.string().trim().min(1).max(500), memory: z.string().uuid().optional() }))
    await appRow(db, input.id)
    if (input.memory) await db.run("UPDATE app_memory SET fact=?, origin='owner' WHERE id=? AND app_id=?", input.fact, input.memory, input.id)
    else
      await db.run(
        "INSERT INTO app_memory(id,app_id,fact,origin,created_at) VALUES (?,?,?,'owner',?)",
        crypto.randomUUID(),
        input.id,
        input.fact,
        Date.now(),
      )
    return Response.json(await detail(rt, input.id))
  }

  if (path === '/api/app/memory/delete' && !get) {
    const input = await body(z.object({ id: appId, memory: z.string().uuid() }))
    await db.run('DELETE FROM app_memory WHERE id=? AND app_id=?', input.memory, input.id)
    return Response.json(await detail(rt, input.id))
  }

  if (path === '/api/app/storage/clear' && !get) {
    const { id } = await body(z.object({ id: appId }))
    await db.run('DELETE FROM app_storage WHERE app_id=?', id)
    return Response.json(await detail(rt, id))
  }

  if (path === '/api/notifications' && get) {
    const items = await db.all<{
      id: number
      app_id: string
      at: number
      title: string
      body: string | null
      message_id: string | null
      thread_id: string | null
      folder: string | null
      read: number
      name: string | null
    }>(
      'SELECT n.*, a.name FROM app_notifications n LEFT JOIN apps a ON a.id=n.app_id ORDER BY n.id DESC LIMIT 50',
    )
    const [unread] = await db.all<{ n: number }>('SELECT count(*) n FROM app_notifications WHERE read=0')
    return Response.json({
      unread: unread?.n ?? 0,
      items: items.map((n) => ({
        id: n.id,
        app: n.app_id,
        appName: n.name ?? n.app_id,
        at: n.at,
        title: n.title,
        body: n.body,
        threadId: n.thread_id,
        folder: n.folder,
        read: !!n.read,
      })),
    })
  }

  if (path === '/api/notifications/read' && !get) {
    const input = await body(z.object({ ids: z.array(z.number().int()).max(90).optional() }))
    if (input.ids?.length) await db.run(`UPDATE app_notifications SET read=1 WHERE id IN (${input.ids.map(() => '?').join(',')})`, ...input.ids)
    else await db.run('UPDATE app_notifications SET read=1 WHERE read=0')
    return ok()
  }

  if (path === '/api/builder' && get) {
    const id = z.string().uuid().parse(url.searchParams.get('id'))
    const [b] = await db.all<{ id: string; app_id: string | null; messages: string; code: string | null; submitted_by_mcp: number }>('SELECT * FROM app_builds WHERE id=?', id)
    if (!b) throw new Problem(404, 'Unknown builder session.')
    let manifest: Manifest | null = null
    let problem: string | null = null
    if (b.code)
      try {
        manifest = (await inspectCode(rt, b.code)).manifest
      } catch (error) {
        problem = error instanceof Problem ? error.message : 'The code didn’t load.'
      }
    return Response.json({ id: b.id, submittedByMcp: !!b.submitted_by_mcp, appId: b.app_id, messages: parse(b.messages, []), code: b.code, manifest, problem })
  }

  if (path === '/api/builder' && !get) {
    const input = await body(
      z.object({
        id: z.string().uuid().optional(),
        appId: appId.optional(),
        // Without a message, it answers the last one again.
        message: z.string().trim().min(1).max(8000).optional(),
        code: z.string().max(MAX_CODE).nullable().optional(),
      }),
    )
    let build: { id: string; app_id: string | null; messages: string; code: string | null } | undefined
    if (input.id) [build] = await db.all('SELECT id,app_id,messages,code FROM app_builds WHERE id=?', input.id)
    const messages = parse<BuildMessage[]>(build?.messages ?? '[]', [])
    if (input.message) messages.push({ role: 'user', content: input.message })
    if (messages[messages.length - 1]?.role !== 'user') throw new Problem(400, 'Describe what the app should do.')
    // Limits and a missing AI binding answer as plain errors, before the stream.
    if (!hasAi(env, (await config(db)).provider)) throw new AiUnavailable()
    await countAiCall(env, db, 'builder')
    const now = Date.now()
    if (!build) {
      const start = input.appId ? codeOf(await appRow(db, input.appId)).code : null
      build = { id: input.id ?? crypto.randomUUID(), app_id: input.appId ?? null, messages: '[]', code: start }
      await db.run('INSERT INTO app_builds(id,app_id,messages,code,created_at,updated_at) VALUES (?,?,?,?,?,?)', build.id, build.app_id, '[]', start, now, now)
    }
    const code = input.code !== undefined ? input.code : build.code
    // The question is saved now, so a reload or Stop keeps it.
    await db.run('UPDATE app_builds SET messages=?, code=?, updated_at=? WHERE id=?', JSON.stringify(messages.slice(-40)), code, now, build.id)
    const { id, app_id } = build

    const encoder = new TextEncoder()
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
    const writer = writable.getWriter()
    let open = true
    const send = (event: string, data: unknown) => {
      if (!open) return
      writer.write(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)).catch(() => (open = false))
    }
    const work = async () => {
      send('start', { id })
      try {
        const turn = await streamTurn(rt, { messages, code, appId: app_id, owner }, (e) => send(e.type, e), () => open)
        if (!turn) return
        const reply: BuildMessage = { role: 'assistant', content: turn.message }
        if (turn.next.length) reply.next = turn.next
        if (turn.code && !turn.fix) reply.changed = true
        messages.push(reply)
        if (turn.fix) messages.push({ role: 'assistant', content: turn.fix.message, fix: turn.fix.problem, changed: true, next: reply.next })
        const nextCode = turn.code ?? code
        await db.run('UPDATE app_builds SET messages=?, code=?, updated_at=? WHERE id=?', JSON.stringify(messages.slice(-40)), nextCode, Date.now(), id)
        let { manifest, problem } = turn
        if (!turn.code && nextCode)
          try {
            manifest = (await inspectCode(rt, nextCode)).manifest
          } catch (error) {
            problem = error instanceof Problem ? error.message : 'The code didn’t load.'
          }
        send('done', { id, appId: app_id, messages, code: nextCode, manifest, problem, changed: !!turn.code })
      } catch (error) {
        if (!(error instanceof Problem)) console.error('powerbox builder turn failed')
        send('error', { error: error instanceof Problem ? error.message : 'The builder stopped. Try again.' })
      } finally {
        open = false
        await writer.close().catch(() => {})
      }
    }
    void work()
    return new Response(readable, {
      headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' },
    })
  }

  if (path === '/api/builder/inspect' && !get) {
    const input = await body(z.object({ code: z.string().max(MAX_CODE), id: z.string().uuid().optional() }))
    if (input.id) await db.run('UPDATE app_builds SET code=?, updated_at=? WHERE id=?', input.code, Date.now(), input.id)
    try {
      return Response.json({ ...(await inspectCode(rt, input.code)), problem: null })
    } catch (error) {
      if (!(error instanceof Problem)) throw error
      return Response.json({ manifest: null, handlers: [], problem: error.message })
    }
  }

  if (path === '/api/builder/delete' && !get) {
    const { id } = await body(z.object({ id: z.string().uuid() }))
    await db.run('DELETE FROM app_builds WHERE id=?', id)
    return ok()
  }

  return null
}

/** Streams an uploaded knowledge file to R2. Called before JSON parsing. */
export async function uploadSource(rt: AppsRuntime, request: Request) {
  const id = appId.parse(request.headers.get('x-app-id'))
  const row = await appRow(rt.db, id)
  const name = decodeURIComponent(request.headers.get('x-file-name') || '').trim().slice(0, 200) || 'document'
  const type = (request.headers.get('content-type') || 'application/octet-stream').slice(0, 200)
  const size = Number(request.headers.get('content-length'))
  if (!Number.isFinite(size) || size <= 0) throw new Problem(411, 'Send the file size.')
  if (size > MAX_FILE_BYTES) throw new Problem(413, 'Knowledge files are limited to 10 MB.')
  if (!request.body) throw new Problem(400, 'No file.')
  const sourceId = crypto.randomUUID()
  const key = knowledgeKey(row.id, sourceId)
  await rt.env.MAIL.put(key, request.body, { httpMetadata: { contentType: type } })
  await rt.db.run(
    "INSERT INTO app_sources(id,app_id,kind,title,r2_key,created_at) VALUES (?,?,'file',?,?,?)",
    sourceId,
    row.id,
    name,
    key,
    Date.now(),
  )
  await rt.enqueue({ type: 'knowledge', sourceId })
  return Response.json(await detail(rt, row.id))
}
