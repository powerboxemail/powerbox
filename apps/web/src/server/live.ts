import type { Settings } from './access'
import { scopeAddressesList, type AccessScope } from './access-scope'
import type { Actor } from './edition'
import type { LiveHub } from './live-hub'

type WithLive = { LIVE?: DurableObjectNamespace<LiveHub> }

/** The workspace's hub, when the Worker has the LIVE binding. */
function hubOf(env: Settings) {
  const namespace = (env as WithLive).LIVE
  return namespace
    ? namespace.get(namespace.idFromName(env.WORKSPACE_ID || 'default'))
    : null
}

/** A tab's ID from its request, so the tab that made a change can skip its own notice. */
export const tabOf = (request: Request) =>
  request.headers.get('x-powerbox-tab')?.slice(0, 64) || undefined

/**
 * Tells open tabs authorized for `address` (or all tabs when omitted) that
 * something changed: `mail` when a message arrives in the inbox, `change`
 * after anything else.
 */
export async function announce(
  env: Settings,
  kind: 'mail' | 'change',
  tab?: string,
  seq?: number,
  address?: string,
) {
  try {
    await hubOf(env)?.announce({
      kind,
      ...(tab ? { tab } : {}),
      ...(seq ? { seq } : {}),
      ...(address ? { address: address.toLowerCase() } : {}),
    })
  } catch {
    console.error('powerbox could not tell open tabs about a change')
  }
}

/** Closes a member's live sockets so they reconnect with updated mailbox access. */
export async function disconnectMemberLive(env: Settings, userEmail: string) {
  try {
    await hubOf(env)?.disconnectUser(userEmail)
  } catch {
    // Best-effort: sockets will refresh on reconnect.
  }
}

/**
 * Asks the hub to send scheduled mail at `at`. Never throws: without the hub,
 * the 5-minute cron sends it.
 */
export async function wakeAt(env: Settings, at: number) {
  try {
    await hubOf(env)?.wakeAt(at, env.WORKSPACE_ID)
  } catch {
    console.error('powerbox could not set an alarm for scheduled mail')
  }
}

/** Connects a signed-in tab's WebSocket to the workspace's hub. */
export function connectLive(
  request: Request,
  env: Settings,
  actor?: Actor,
  accessScope?: AccessScope,
) {
  const hub = hubOf(env)
  if (!hub)
    return new Response('Live updates are off on this Worker.', { status: 404 })
  const headers = new Headers(request.headers)
  // Always strip client-supplied actor headers so presence & scope cannot be spoofed.
  headers.delete('x-powerbox-actor-email')
  headers.delete('x-powerbox-actor-name')
  headers.delete('x-powerbox-actor-scope')
  if (actor) {
    headers.set('x-powerbox-actor-email', actor.email)
    if (actor.name) headers.set('x-powerbox-actor-name', actor.name)
  }
  if (accessScope) {
    const allowed = scopeAddressesList(accessScope)
    headers.set(
      'x-powerbox-actor-scope',
      allowed === null ? '*' : JSON.stringify(allowed),
    )
  }
  return hub.fetch(
    new Request(request.url, { method: request.method, headers }),
  )
}
