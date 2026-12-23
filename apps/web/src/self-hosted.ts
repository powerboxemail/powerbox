import { handleAuth, identity } from './server/access'
import type { Edition } from './server/edition'

/**
 * The self-hosted edition: one owner and one workspace, which is the Worker
 * itself, with its own bindings and secrets.
 */
const selfHosted: Edition = {
  async workspace(_scope, env) {
    return env
  },
  async *workspaces(env) {
    yield env
  },
  auth: handleAuth,
  identity,
}

export default selfHosted
