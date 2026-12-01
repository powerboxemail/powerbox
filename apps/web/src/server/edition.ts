import type { Settings } from './access'

/** Who is making a request, and what they may do. */
export type Actor = { email: string; admin: boolean; send: boolean }

/** What Powerbox knows when it looks for the workspace some work belongs to. */
export type Scope =
  /** A browser or relay request. */
  | { request: Request }
  /** Mail from Email Routing, by envelope sender and recipient. */
  | { email: { from: string; to: string } }
  /** Queued jobs and app Workers, by the workspace ID they were tagged with. */
  | { id: string | undefined }

/**
 * Decides how one deployment of Powerbox hosts workspaces and signs people
 * in. Core code imports the edition as `#edition`. This repository maps it to
 * the self-hosted edition (one owner, one workspace, the Worker's own
 * bindings), and another build can alias it to its own.
 *
 * A workspace is the `Settings` Powerbox runs with: the Worker's env with
 * bindings and variables for that workspace. Every binding in it must see
 * only that workspace's data, and `WORKSPACE_ID` must name it whenever the
 * Worker hosts more than one, so queued jobs and app Workers find their way
 * back to it.
 */
export interface Edition {
  /**
   * Requests the edition answers itself, before Powerbox picks a workspace:
   * its own sign-up or billing endpoints, say. Return nothing to pass the
   * request on.
   */
  route?(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response | undefined>
  /** The workspace some work belongs to, or null when there's none. */
  workspace(scope: Scope, env: Env): Promise<Settings | null>
  /** Every workspace, for scheduled housekeeping. */
  workspaces(env: Env): AsyncIterable<Settings>
  /** Handles `/api/auth/*` for a workspace. */
  auth(request: Request, env: Settings): Promise<Response>
  /** Who's signed in to a workspace. Throws a `Problem` (401 or 403) otherwise. */
  identity(request: Request, env: Settings): Promise<Actor>
}
