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
export async function appsEnabled(env: Settings): Promise<boolean> {
  const rule = edition.apps?.enabled
  return rule ? !!(await rule(env)) : env.APPS === 'on'
}
