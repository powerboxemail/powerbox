/**
 * What an edition may use to run and police apps from its own endpoints.
 * Editions import app internals only from here, so core can move the rest.
 */
export { appDraft, appsFor } from './dispatch'
export { applyEffects, type Outcome } from './effects'
export { invoke, NEEDS_PAID, type AppsRuntime, type Invocation } from './runner'
export {
  appRow,
  codeOf,
  enabledApps,
  has,
  inScope,
  scopeSql,
  specOf,
  type AppRow,
  type AppSpec,
} from './store'
export { config } from './config'
export { loadMailEvents } from './events'
