import start from '@tanstack/react-start/server-entry'
import edition from '#edition'
import type { Settings } from './server/access'
import { api } from './server/api'
import { newNonce, pagePolicy, withNonce } from './server/csp'
import { receive } from './server/mail'
import { mailHousekeeping } from './server/actions'
import { handleWellKnownOAuth } from './server/mcp-oauth'
import type { Queued } from './server/apps/runner'
import { afterScheduledSend, appsRuntime } from './server/apps/runtime'
import type { AppsRuntime } from './server/apps/runner'
import { pruneAudit } from './server/audit'
import { announce } from './server/live'
import { sendDue } from './server/schedule'
import { appsAvailable, appsEnabled } from './server/apps/enabled'
import { dueSchedules, housekeeping, runJob } from './server/apps/dispatch'
import { BUILD, CORE_VERSION, EDITION_VERSION } from './build'

/** How many workspaces the scheduled work runs in at the same time. */
const WORKSPACES_AT_ONCE = 8

export { AppEgress, AppHost } from './server/apps/entrypoints'
export { LiveHub } from './server/live-hub'

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const { pathname } = new URL(request.url)
    // Open tabs poll this to learn a newer deploy is live.
    if (pathname === '/api/version')
      return Response.json(
        {
          build: BUILD,
          version: EDITION_VERSION ?? CORE_VERSION,
          coreVersion: CORE_VERSION,
        },
        { headers: { 'Cache-Control': 'no-store' } },
      )
    const own = await edition.route?.(request, env, ctx)
    if (own) return own
    if (pathname.startsWith('/.well-known/oauth-')) {
      const workspace = await edition.workspace({ request }, env)
      if (!workspace)
        return Response.json(
          { error: 'There’s no workspace here.' },
          { status: 404, headers: { 'Cache-Control': 'no-store' } },
        )
      const metadata = await handleWellKnownOAuth(request, workspace)
      if (metadata) return metadata
    }
    if (pathname.startsWith('/api/')) {
      const workspace = await edition.workspace({ request }, env)
      if (!workspace)
        return Response.json(
          { error: 'There’s no workspace here.' },
          { status: 404, headers: { 'Cache-Control': 'no-store' } },
        )
      return api(request, workspace, ctx)
    }
    const nonce = newNonce()
    const response = await withNonce(nonce, () => start.fetch(request))
    const result = new Response(response.body, response)
    result.headers.set('Referrer-Policy', 'no-referrer')
    result.headers.set('X-Frame-Options', 'DENY')
    result.headers.set('X-Content-Type-Options', 'nosniff')
    result.headers.set(
      'Content-Security-Policy',
      // Vite's dev server injects un-nonced scripts (HMR, React refresh).
      import.meta.env.DEV
        ? "object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'"
        : pagePolicy(nonce),
    )
    return result
  },
  async email(message: ForwardableEmailMessage, env: Env, ctx: ExecutionContext) {
    const workspace = await edition.workspace(
      { email: { from: message.from, to: message.to } },
      env,
    )
    if (!workspace) return message.setReject('Unknown recipient')
    return receive(message, workspace, ctx)
  },
  /** App work that shouldn't hold up mail: async apps, knowledge, learning. */
  async queue(batch: MessageBatch<Queued>, env: Env, ctx: ExecutionContext) {
    // Most of a job is waiting for a model, so a batch runs together. The
    // runtime limits how many apps run at once.
    const runtimes = new Map<string | undefined, Promise<AppsRuntime | null>>()
    const runtimeOf = async (id: string | undefined) => {
      const workspace = await edition.workspace({ id }, env)
      // The workspace is gone, or its apps are off, so its work is too.
      return workspace && (await appsAvailable(workspace)) ? appsRuntime(workspace, ctx) : null
    }
    await Promise.all(
      batch.messages.map(async (message) => {
        const id = message.body.workspace
        try {
          if (!runtimes.has(id)) runtimes.set(id, runtimeOf(id))
          const runtime = await runtimes.get(id)!
          if (runtime) await runJob(runtime, message.body)
          message.ack()
        } catch {
          console.error('powerbox app job failed', message.body.type)
          message.retry({ delaySeconds: 30 })
        }
      }),
    )
  },
  /**
   * Every 5 minutes, in each workspace: snoozed mail that's due, old Trash,
   * scheduled mail the hub didn't send on time, due app schedules (when apps
   * are on). Hourly: app housekeeping, and audit entries past their year.
   */
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    const tick = async (workspace: Settings) => {
      const rt = appsRuntime(workspace, ctx)
      await mailHousekeeping(workspace, rt.db, controller.scheduledTime).catch(() =>
        console.error('powerbox mail housekeeping failed'),
      )
      const sent = await sendDue(
        workspace,
        rt.db,
        Date.now,
        afterScheduledSend(workspace, ctx),
      ).catch(() => {
        console.error('powerbox scheduled mail failed')
        return 0
      })
      if (sent) await announce(workspace, 'change')
      const on = await appsEnabled(workspace)
      if (on)
        await dueSchedules(rt, controller.scheduledTime)
      // Runs with apps off too: it empties Quarantine and old app logs.
      if (new Date(controller.scheduledTime).getUTCMinutes() < 5) {
        await pruneAudit(rt.db, controller.scheduledTime).catch(() =>
          console.error('powerbox could not prune the audit log'),
        )
        await housekeeping(rt, controller.scheduledTime, on)
      }
    }
    // A few at a time, so one slow workspace doesn't hold up the rest, and
    // one that fails doesn't stop them.
    const running = new Set<Promise<void>>()
    const failures: unknown[] = []
    for await (const workspace of edition.workspaces(env)) {
      const job: Promise<void> = tick(workspace)
        .catch((error: unknown) => void failures.push(error))
        .finally(() => running.delete(job))
      running.add(job)
      if (running.size >= WORKSPACES_AT_ONCE) await Promise.race(running)
    }
    await Promise.all(running)
    if (failures.length) throw failures[0]
  },
} satisfies ExportedHandler<Env, Queued>
