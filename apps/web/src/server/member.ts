import edition from '#edition'
import type { Settings } from './access'
import type { Actor } from './edition'

/**
 * Who `email` is in this workspace right now, or null when they no longer
 * have access. Device tokens and API keys outlive a browser session, so each
 * use of one asks this instead of trusting who it was issued to.
 */
export async function currentMember(
  email: string,
  env: Settings,
): Promise<Actor | null> {
  if (edition.member) return edition.member(email, env)
  if (env.OWNER_EMAIL && email.toLowerCase() !== env.OWNER_EMAIL.toLowerCase())
    return null
  return { email, admin: true, send: true }
}
