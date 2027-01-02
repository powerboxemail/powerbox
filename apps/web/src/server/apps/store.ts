import { z } from 'zod'
import type { Store } from '@powerbox/storage'
import edition from '#edition'
import {
  EVENTS,
  ICONS,
  MODES,
  type AppContext,
  type Manifest,
  type Mode,
  type Permission,
  type SettingField,
  type Tone,
} from '@powerbox/powerapps'
import { Problem, type Settings } from '../access'
import { open, seal } from '../vault'
import { allTemplates, permissionList, runtimeTag } from './extensions'

export type AppRow = {
  id: string
  name: string
  description: string
  template: string | null
  version: number
  manifest: string
  code: string | null
  code_hash: string
  mode: Mode
  granted: string
  addresses: string
  network: string
  forward_to: string
  settings: string
  autopilot: string
  ai_daily_limit: number
  last_run_at: number | null
  last_error: string | null
  last_error_at: number | null
  failures: number
  badge: number
  badge_tone: Tone | null
  created_at: number
  updated_at: number
}

export type Autopilot = { minConfidence: number; intents: string[] }

/** Everything powerbox needs to run and police one app. */
export type AppSpec = {
  id: string
  name: string
  manifest: Manifest
  code: string
  /** Identifies the code and runtime, so a changed app loads fresh. */
  hash: string
  revision?: number
  mode: Mode
  granted: Permission[]
  addresses: string[]
  network: string[]
  forwardTo: string[]
  settings: Record<string, unknown>
  autopilot: Autopilot
  aiDailyLimit: number
  /** A builder preview: nothing it does is kept. */
  preview: boolean
}

const slug = /^[a-z][a-z0-9-]{1,39}$/
const host = /^(\*\.)?([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/

const field = z.object({
  key: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/),
  label: z.string().min(1).max(120),
  type: z.enum([
    'text',
    'textarea',
    'number',
    'boolean',
    'select',
    'list',
    'secret',
    'address',
    'hour',
  ]),
  description: z.string().max(400).optional(),
  default: z
    .union([z.string().max(4000), z.number(), z.boolean(), z.array(z.string().max(300)).max(200)])
    .optional(),
  options: z
    .array(z.object({ value: z.string().max(100), label: z.string().max(120) }))
    .max(50)
    .optional(),
  required: z.boolean().optional(),
})

export const manifestSchema = z
  .object({
    id: z.string().regex(slug, 'Use lowercase letters, digits and dashes for the app id.'),
    name: z.string().trim().min(1).max(60),
    description: z.string().trim().max(600).default(''),
    // A wrong icon name shouldn't fail an app; it falls back to the default.
    icon: z.enum(ICONS).optional().catch(undefined),
    version: z.string().max(20).default('1.0.0'),
    // Empty only for apps that just contribute to powerbox's screens (see parseManifest).
    events: z.array(z.enum(EVENTS)).max(EVENTS.length).default([]),
    gate: z.boolean().optional(),
    past: z.boolean().optional(),
    permissions: permissionList(),
    network: z
      .array(z.string().toLowerCase().regex(host, 'Network entries are hostnames, like api.example.com.'))
      .max(20)
      .optional(),
    schedule: z.object({ every: z.number().int().min(5).max(43200) }).optional(),
    commands: z
      .array(
        z.object({
          id: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
          label: z.string().min(1).max(80),
          context: z.enum(['message', 'global', 'compose', 'card']),
          needs: z.enum(['text', 'reply', 'new']).optional(),
        }),
      )
      .max(20)
      .optional(),
    widgets: z
      .array(
        z.object({
          id: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
          title: z.string().trim().min(1).max(40),
          size: z.enum(['small', 'wide']).optional(),
        }),
      )
      .max(8)
      .optional(),
    chips: z.boolean().optional(),
    settings: z.array(field).max(40).optional(),
    contributes: z.unknown().optional(),
  })
  .superRefine((m, ctx) => {
    if (['build', 'install', 'preview', 'inspect', 'builder'].includes(m.id) || m.id.startsWith('preview-'))
      ctx.addIssue({ code: 'custom', message: `The app id ${m.id} is reserved.` })
    if (m.gate && !m.events.includes('mail.received'))
      ctx.addIssue({ code: 'custom', message: 'A gate app must handle mail.received.' })
    if (m.events.includes('mail.review') && !m.gate)
      ctx.addIssue({ code: 'custom', message: 'Only a gate app can handle mail.review.' })
    if (m.past && !m.events.includes('mail.received'))
      ctx.addIssue({ code: 'custom', message: 'An app that runs on past mail must handle mail.received.' })
    if (m.events.includes('schedule') && !m.schedule)
      ctx.addIssue({ code: 'custom', message: 'Add schedule.every for the schedule event.' })
    if (m.events.includes('command') && !m.commands?.length)
      ctx.addIssue({ code: 'custom', message: 'Add commands for the command event.' })
    if (m.events.includes('widget') !== !!m.widgets?.length)
      ctx.addIssue({ code: 'custom', message: 'List the widget event together with the app’s widgets.' })
    if (new Set(m.widgets?.map((w) => w.id)).size !== (m.widgets?.length ?? 0))
      ctx.addIssue({ code: 'custom', message: 'Two widgets have the same id.' })
    const keys = new Set<string>()
    for (const f of m.settings ?? []) {
      if (keys.has(f.key)) ctx.addIssue({ code: 'custom', message: `Setting ${f.key} appears twice.` })
      keys.add(f.key)
      if (f.type === 'select' && !f.options?.length)
        ctx.addIssue({ code: 'custom', message: `Setting ${f.key} needs options.` })
    }
  })

export function parseManifest(value: unknown): Manifest {
  const result = manifestSchema.safeParse(value)
  if (!result.success)
    throw new Problem(
      400,
      'The app’s manifest is invalid: ' +
        result.error.issues
          .slice(0, 3)
          .map((i) => (i.path.length ? i.path.join('.') + ': ' : '') + i.message)
          .join('; '),
    )
  const manifest = result.data as Manifest
  if (manifest.contributes !== undefined) {
    if (!edition.apps?.contributes)
      throw new Problem(400, 'This app adds to powerbox’s screens, which this edition of powerbox doesn’t support.')
    manifest.contributes = edition.apps.contributes(manifest.contributes, manifest)
  }
  if (!manifest.events.length && manifest.contributes === undefined)
    throw new Problem(400, 'The app’s manifest is invalid: events: list at least one event.')
  return manifest
}

export const template = (id: string) => allTemplates().find((t) => t.id === id)

const json = <T>(text: string, fallback: T): T => {
  try {
    return JSON.parse(text) as T
  } catch {
    return fallback
  }
}

const secretContext = (app: string, key: string) => `apps/${app}/settings/${key}`
export const SECRET_MASK = '••••••••'

/** Applies defaults and types to submitted settings, sealing secrets. */
export async function normalizeSettings(
  env: Settings,
  appId: string,
  fields: SettingField[],
  input: Record<string, unknown>,
  stored: Record<string, unknown>,
) {
  const out: Record<string, unknown> = {}
  for (const f of fields) {
    const has = Object.prototype.hasOwnProperty.call(input, f.key)
    const value = has ? input[f.key] : stored[f.key]
    if (f.type === 'secret') {
      if (has && value !== SECRET_MASK && value !== undefined)
        out[f.key] =
          typeof value === 'string' && value
            ? { sealed: await seal(env, secretContext(appId, f.key), value.slice(0, 4000)) }
            : null
      else out[f.key] = stored[f.key] ?? null
      continue
    }
    let v: unknown = value === undefined ? f.default : value
    if (f.type === 'number' || f.type === 'hour') {
      const n = Number(v)
      v = Number.isFinite(n) ? n : f.default ?? null
      if (f.type === 'hour' && typeof v === 'number') v = Math.max(0, Math.min(23, Math.round(v)))
    } else if (f.type === 'boolean') v = v === true || v === 'true'
    else if (f.type === 'list')
      v = (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/\n|,/) : [])
        .map((x) => String(x).trim())
        .filter(Boolean)
        .slice(0, 200)
        .map((x) => x.slice(0, 300))
    else if (f.type === 'select')
      // Values stored before a field became a choice (a number, say) still match.
      v = f.options?.find((o) => o.value === String(v))?.value ?? f.default ?? f.options?.[0]?.value ?? null
    else v = v === undefined || v === null ? null : String(v).slice(0, f.type === 'textarea' ? 8000 : 500)
    if (f.required && (v === null || v === '' || (Array.isArray(v) && !v.length)) && has)
      throw new Problem(400, `${f.label} is required.`)
    out[f.key] = v
  }
  return out
}

/** Settings as the app sees them: secrets opened. */
export async function openSettings(env: Settings, appId: string, fields: SettingField[], stored: Record<string, unknown>) {
  const out: Record<string, unknown> = {}
  for (const f of fields) {
    const v = stored[f.key]
    if (f.type === 'secret')
      out[f.key] =
        v && typeof v === 'object' && 'sealed' in v
          ? await open(env, secretContext(appId, f.key), String((v as { sealed: string }).sealed)).catch(() => null)
          : null
    else out[f.key] = v ?? f.default ?? null
  }
  return out
}

/** Settings as the owner sees them in the app: secrets masked. */
export function maskedSettings(fields: SettingField[], stored: Record<string, unknown>) {
  const out: Record<string, unknown> = {}
  for (const f of fields)
    out[f.key] = f.type === 'secret' ? (stored[f.key] ? SECRET_MASK : '') : (stored[f.key] ?? f.default ?? null)
  return out
}

export async function appRow(db: Store, id: string) {
  const [row] = await db.all<AppRow>('SELECT * FROM apps WHERE id=?', id)
  if (!row) throw new Problem(404, 'Unknown app.')
  return row
}

export const manifestOf = (row: Pick<AppRow, 'manifest'>) => JSON.parse(row.manifest) as Manifest

export function currentManifest(row: Pick<AppRow, 'template' | 'manifest'>) {
  if (!row.template) return manifestOf(row)
  const t = template(row.template)
  if (!t) throw new Problem(500, 'This built-in app is no longer available.')
  return t.manifest
}

export function codeOf(row: AppRow) {
  if (row.template) {
    const t = template(row.template)
    if (!t) throw new Problem(500, 'This built-in app is no longer available.')
    return { code: t.code, manifest: t.manifest, hash: t.hash }
  }
  return { code: row.code ?? '', manifest: manifestOf(row), hash: row.code_hash }
}

export async function specOf(env: Settings, row: AppRow): Promise<AppSpec> {
  const { code, manifest, hash } = codeOf(row)
  const stored = json<Record<string, unknown>>(row.settings, {})
  return {
    id: row.id,
    name: row.name,
    manifest,
    code,
    hash: hash.slice(0, 24) + '-' + runtimeTag(),
    revision: row.updated_at,
    mode: row.mode,
    granted: json<Permission[]>(row.granted, []).filter((p) => manifest.permissions.includes(p)),
    addresses: json<string[]>(row.addresses, []),
    network: [...(manifest.network ?? []), ...json<string[]>(row.network, [])],
    forwardTo: json<string[]>(row.forward_to, []),
    settings: await openSettings(env, row.id, manifest.settings ?? [], stored),
    autopilot: json<Autopilot>(row.autopilot, { minConfidence: 0.8, intents: [] }),
    aiDailyLimit: row.ai_daily_limit,
    preview: false,
  }
}

export const contextOf = (spec: AppSpec): AppContext => ({
  id: spec.id,
  name: spec.name,
  mode: spec.mode,
  settings: spec.settings,
  addresses: spec.addresses,
  granted: spec.granted,
})

/** Whether an app assigned `scope` may see mail for `address`. */
export function inScope(scope: string[], address: string) {
  const a = address.toLowerCase()
  return scope.some((s) => {
    const v = s.toLowerCase()
    return v === '*' || v === a || (v.startsWith('@') && a.endsWith(v))
  })
}

/** SQL that limits `column` to an app's addresses. */
export function scopeSql(scope: string[], column = 'm.address') {
  if (scope.includes('*')) return { sql: '1=1', args: [] as string[] }
  const parts: string[] = []
  const args: string[] = []
  for (const s of scope) {
    if (s.startsWith('@')) {
      parts.push(`substr(${column},-length(?))=?`)
      args.push(s.toLowerCase(), s.toLowerCase())
    } else {
      parts.push(`${column}=?`)
      args.push(s.toLowerCase())
    }
  }
  return { sql: parts.length ? '(' + parts.join(' OR ') + ')' : '1=0', args }
}

export const has = (spec: AppSpec, permission: Permission) => spec.granted.includes(permission)

export function hostAllowed(allowed: string[], hostname: string) {
  const h = hostname.toLowerCase()
  return allowed.some((a) => (a.startsWith('*.') ? h.endsWith(a.slice(1)) || h === a.slice(2) : h === a))
}

export async function enabledApps(env: Settings, db: Store) {
  const rows = await db.all<AppRow>("SELECT * FROM apps WHERE mode<>'off' ORDER BY created_at, id")
  const specs: AppSpec[] = []
  for (const row of rows) {
    try {
      specs.push(await specOf(env, row))
    } catch {
      console.error('powerbox app could not be prepared', row.id)
    }
  }
  return specs
}

export { MODES }
