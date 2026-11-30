import start from '@tanstack/react-start/server-entry'
import { api } from './server/api'
import { newNonce, pagePolicy, withNonce } from './server/csp'
import { receive } from './server/mail'
import { mailHousekeeping } from './server/actions'
import type { Job } from './server/apps/runner'
import { appsRuntime } from './server/apps/runtime'
import { dueSchedules, housekeeping, runJob } from './server/apps/dispatch'
import { BUILD } from './build'

export { AppEgress, AppHost } from './server/apps/entrypoints'

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const { pathname } = new URL(request.url)
    // Open tabs poll this to learn a newer deploy is live.
    if (pathname === '/api/version')
      return Response.json(
        { build: BUILD },
        { headers: { 'Cache-Control': 'no-store' } },
      )
    if (pathname.startsWith('/api/')) return api(request, env, ctx)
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
  email: receive,
  /** App work that shouldn't hold up mail: async apps, knowledge, learning. */
  async queue(batch: MessageBatch<Job>, env: Env, ctx: ExecutionContext) {
    const rt = appsRuntime(env, ctx)
    for (const message of batch.messages) {
      try {
        await runJob(rt, message.body)
        message.ack()
      } catch {
        console.error('Powerbox app job failed', message.body.type)
        message.retry({ delaySeconds: 30 })
      }
    }
  },
  /**
   * Every 5 minutes: snoozed mail that's due, old Trash, due app schedules.
   * Hourly: app housekeeping.
   */
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    const rt = appsRuntime(env, ctx)
    await mailHousekeeping(env, rt.db, controller.scheduledTime).catch(() =>
      console.error('Powerbox mail housekeeping failed'),
    )
    await dueSchedules(rt, controller.scheduledTime)
    if (new Date(controller.scheduledTime).getUTCMinutes() < 5)
      await housekeeping(rt, controller.scheduledTime)
  },
} satisfies ExportedHandler<Env, Job>
