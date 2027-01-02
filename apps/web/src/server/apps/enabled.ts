import { d1Store, type Store } from '@powerbox/storage'
import edition from '#edition'
import type { Settings } from '../access'

/**
 * Whether apps are on for a workspace. They're off unless the edition says so
 * or, when it has no rule, the Worker's `APPS` variable is `on`.
 *
 * Off, no app runs: not on mail, sends, schedules or queued jobs, and their
 * endpoints answer 404. Installed apps and their data are kept, so turning
 * apps back on picks up where they left off.
 */
export async function appsAvailable(env: Settings): Promise<boolean> {
  const rule = edition.apps?.enabled
  return rule ? !!(await rule(env)) : env.APPS === 'on'
}

export async function programEnabled(db: Store) {
  const [off] = await db.all("SELECT 1 FROM workspace_settings WHERE key='powerapps_enabled' AND value='0'")
  return !off
}

export async function appsEnabled(env: Settings): Promise<boolean> {
  return (await appsAvailable(env)) && programEnabled(d1Store(env.DB))
}

/** A switch or permission edit during a long model call invalidates its results. */
export async function stillCurrent(db: Store, spec: { id: string; revision?: number }) {
  const [active] = await db.all(
    `SELECT 1 FROM apps WHERE id=? AND updated_at=? AND mode<>'off'
      AND NOT EXISTS (SELECT 1 FROM workspace_settings WHERE key='powerapps_enabled' AND value='0')`,
    spec.id,
    spec.revision ?? null,
  )
  return !!active
}
