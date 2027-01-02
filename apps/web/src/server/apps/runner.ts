import type { Store } from '@powerbox/storage'
import type { AppEvent, AppResult, EventName } from '@powerbox/powerapps'
import { runtime } from '@powerbox/powerapps/bundle'
import { Problem, type Settings } from '../access'
import { boundedText } from './bounded'
import { countUsage } from './config'
import { editionRuntime } from './extensions'
import { contextOf, type AppSpec } from './store'

/** Shown wherever an app would run on an account without the Worker Loader. */
export const NEEDS_PAID = 'Apps need the Cloudflare Workers Paid plan. Upgrade the account, then deploy again.'

/** Runs one event in an app and returns what its handler produced. */
export type Runner = (spec: AppSpec, event: AppEvent) => Promise<AppResult>

/** Background work: a queue message, or the same work run after the response. */
export type Job =
  // With `appId`, only that app: a second try, or a review it asked for.
  | { type: 'mail.received'; messageId: string; appId?: string }
  | { type: 'mail.review'; messageId: string; appId: string }
  | { type: 'mail.sent'; messageId: string; draftId: string; appId?: string }
  | { type: 'past'; id: string }
  | { type: 'schedule'; appId: string }
  | { type: 'knowledge'; sourceId: string }
  | { type: 'learn'; draftId: string; sent: string }

/** A job on the queue, tagged with its workspace when the Worker hosts many. */
export type Queued = Job & { workspace?: string }

/** Everything app dispatch needs for one request, queue batch or cron run. */
export type AppsRuntime = {
  env: Settings
  db: Store
  run: Runner
  enqueue: (job: Job) => Promise<void>
}

export const COMPATIBILITY_DATE = '2026-11-27'

const WALL_MS: Record<EventName | 'inspect' | 'edition', number> = {
  // Background work: nobody is waiting, and an app may ask a slow model twice.
  'mail.received': 90_000,
  'mail.review': 90_000,
  'mail.sent': 90_000,
  schedule: 90_000,
  'mail.beforeSend': 6_000,
  command: 45_000,
  panel: 8_000,
  home: 10_000,
  widget: 8_000,
  compose: 8_000,
  inspect: 5_000,
  // Someone is waiting on screen for these.
  edition: 10_000,
}
export const GATE_MS = 4_000
const AUTO_PAUSE_AFTER = 20

async function hashOf(text: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(digest).slice(0, 8), (b) => b.toString(16).padStart(2, '0')).join('')
}

type Exports = {
  AppHost: (options: { props: object }) => Fetcher
  AppEgress: (options: { props: object }) => Fetcher
}

/** Runs apps as Dynamic Workers through the Worker Loader binding. */
export function loaderRunner(env: Settings, ctx: ExecutionContext): Runner {
  return async (spec, event) => {
    if (!env.LOADER)
      throw new Problem(503, NEEDS_PAID)
    const exports = ctx.exports as unknown as Exports
    const code = {
      compatibilityDate: COMPATIBILITY_DATE,
      mainModule: 'main.js',
      modules: {
        'main.js': runtime['main.js'],
        'core.js': runtime['core.js'],
        'edition.js': editionRuntime(),
        'app.js': spec.code,
      },
      env: event.type === 'inspect' ? {} : {
        POWERBOX: exports.AppHost({
          props: { workspace: env.WORKSPACE_ID, ...(spec.preview ? { preview: spec } : { app: spec.id, revision: spec.revision }) },
        }),
      },
      // Previews and tests never reach the network, so they can't leak
      // mail or set off real alerts.
      globalOutbound:
        spec.network.length && !spec.preview
          ? exports.AppEgress({ props: { workspace: env.WORKSPACE_ID, app: spec.id, revision: spec.revision } })
          : null,
    }
    // Previews change with every edit, so they load fresh instead of by ID.
    // The ID names the workspace too: a loaded Worker keeps the props it was
    // loaded with, and another workspace may have an app with the same ID.
    const id = `${spec.id}:${spec.hash}:${spec.revision ?? 0}:${await hashOf(spec.network.join(','))}`
    const worker = spec.preview
      ? env.LOADER.load(code)
      : env.LOADER.get(env.WORKSPACE_ID ? `${env.WORKSPACE_ID}:${id}` : id, () => code)
    const response = await worker
      .getEntrypoint(undefined, { limits: { cpuMs: 5_000, subRequests: 200 } })
      .fetch('https://powerapp.internal/event', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(event),
      })
    if (!response.ok) throw new Error('The app Worker answered ' + response.status + '.')
    return JSON.parse(await boundedText(response, 2_000_000)) as AppResult
  }
}

/** Limits how many app Workers one request runs at once (the platform allows 4). */
export function limiter(max = 4) {
  let active = 0
  const waiting: (() => void)[] = []
  return async <T>(work: () => Promise<T>) => {
    if (active >= max) await new Promise<void>((resolve) => waiting.push(resolve))
    else active++
    try {
      return await work()
    } finally {
      // Handed straight to the next in line, so nobody slips in between.
      const next = waiting.shift()
      if (next) next()
      else active--
    }
  }
}

export class Timeout extends Error {}

function withTimeout<T>(work: Promise<T>, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    work.finally(() => clearTimeout(timer)),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Timeout('The app took longer than ' + ms / 1000 + ' seconds.')), ms)
    }),
  ])
}

export type Invocation = AppResult & { durationMs: number }

/** An event before powerbox adds the app, the time and the time zone. */
export type EventInput = AppEvent extends infer E
  ? E extends AppEvent
    ? Omit<E, 'app' | 'now' | 'timezone'> & { now?: number }
    : never
  : never

/**
 * Runs one event in one app and records the run: duration, effect count,
 * errors and log lines. Apps that keep failing are switched off.
 */
export async function invoke(
  rt: AppsRuntime,
  spec: AppSpec,
  event: EventInput,
  options: {
    timeoutMs?: number
    messageId?: string | null
    timezone?: string
    /** Opening the app's page isn't work it did, so it isn't logged. */
    quiet?: boolean
  } = {},
): Promise<Invocation> {
  const start = Date.now()
  const full = {
    ...event,
    app: contextOf(spec),
    now: event.now ?? start,
    timezone: options.timezone ?? 'UTC',
  } as AppEvent
  let result: AppResult
  try {
    result = await withTimeout(rt.run(spec, full), options.timeoutMs ?? WALL_MS[event.type])
    if (!result || !Array.isArray(result.effects)) result = { effects: [], logs: [], error: 'The app returned no result.' }
  } catch (error) {
    result = {
      effects: [],
      logs: [],
      error: String(error instanceof Error ? error.message : error).slice(0, 500) || 'The app failed.',
    }
  }
  const durationMs = Date.now() - start
  if (spec.preview || event.type === 'inspect' || (options.quiet && !result.error)) return { ...result, durationMs }
  const { db } = rt
  await db.run(
    'INSERT INTO app_runs(app_id,at,event,message_id,duration_ms,effects,error,logs) VALUES (?,?,?,?,?,?,?,?)',
    spec.id,
    start,
    event.type === 'edition' ? event.name.slice(0, 40) : event.type,
    options.messageId ?? null,
    durationMs,
    result.effects.length,
    result.error ?? null,
    JSON.stringify((result.logs ?? []).slice(0, 50)),
  )
  await countUsage(db, spec.id, { events: 1 })
  // A busy model or a used-up allowance isn't the app's fault, so it doesn't
  // count toward switching the app off.
  if (result.cause) await db.run('UPDATE apps SET last_run_at=? WHERE id=?', start, spec.id)
  else if (result.error) {
    await db.run(
      'UPDATE apps SET last_run_at=?, last_error=?, last_error_at=?, failures=failures+1 WHERE id=?',
      start,
      result.error,
      start,
      spec.id,
    )
    const [row] = await db.all<{ failures: number }>('SELECT failures FROM apps WHERE id=?', spec.id)
    if ((row?.failures ?? 0) >= AUTO_PAUSE_AFTER) {
      await db.run("UPDATE apps SET mode='off', updated_at=? WHERE id=? AND mode<>'off'", Date.now(), spec.id)
      await db.run(
        'INSERT INTO app_notifications(app_id,at,title,body) VALUES (?,?,?,?)',
        spec.id,
        Date.now(),
        `${spec.name} was switched off`,
        `It failed ${AUTO_PAUSE_AFTER} times in a row. Last error: ${result.error}`,
      )
    }
  } else await db.run('UPDATE apps SET last_run_at=?, failures=0 WHERE id=?', start, spec.id)
  return { ...result, durationMs }
}
