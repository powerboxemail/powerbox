import { d1Store } from '@powerbox/storage'
import type { Settings } from '../access'
import { runJob, wants } from './dispatch'
import { appsEnabled } from './enabled'
import { limiter, loaderRunner, type AppsRuntime, type Runner } from './runner'

/** The platform counts app Workers per invocation, whoever starts them. */
const slots = new WeakMap<ExecutionContext, ReturnType<typeof limiter>>()

/**
 * The apps runtime for one request, email, queue batch or cron run. Without
 * the queue binding, background work runs after the response instead.
 */
export function appsRuntime(env: Settings, ctx: ExecutionContext, run: Runner = loaderRunner(env, ctx)): AppsRuntime {
  const slot = slots.get(ctx) ?? limiter(4)
  slots.set(ctx, slot)
  const db = d1Store(env.DB)
  return {
    env,
    db,
    run: (spec, event) => slot(() => run(spec, event)),
    enqueue: async (job) => {
      if (env.APP_EVENTS) await env.APP_EVENTS.send(env.WORKSPACE_ID ? { ...job, workspace: env.WORKSPACE_ID } : job)
      else ctx.waitUntil(runJob(appsRuntime(env, ctx, run), job).catch(() => console.error('powerbox app job failed', job.type)))
    },
  }
}

/** Tells the apps that handle sent mail about a scheduled message that went out. */
export const afterScheduledSend =
  (env: Settings, ctx: ExecutionContext) => async (id: string) => {
    if (!(await appsEnabled(env))) return
    const rt = appsRuntime(env, ctx)
    if (await wants(rt, 'mail.sent', id))
      await rt.enqueue({ type: 'mail.sent', messageId: id, draftId: id })
  }
