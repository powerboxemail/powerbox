import { WorkerEntrypoint } from 'cloudflare:workers'
import edition from '#edition'
import { d1Store } from '@powerbox/storage'
import type { AiRequest } from '@powerbox/powerapps'
import { Problem, type Settings } from '../access'
import { HostApi } from './host'
import { appRow, hostAllowed, specOf, type AppSpec } from './store'

type HostProps = { workspace?: string; app?: string; preview?: AppSpec }

/**
 * `env.POWERBOX` inside every app Worker. powerbox sets the props when it
 * loads the app, so an app can't claim to be another one.
 */
export class AppHost extends WorkerEntrypoint<Settings, HostProps> {
  async #api() {
    const props = this.ctx.props
    const env = await edition.workspace({ id: props.workspace }, this.env)
    if (!env) throw new Problem(403, 'Unknown workspace.')
    const db = d1Store(env.DB)
    if (props.preview) return new HostApi(env, db, props.preview)
    if (!props.app) throw new Problem(403, 'Unknown app.')
    const spec = await specOf(env, await appRow(db, props.app))
    if (spec.mode === 'off') throw new Problem(403, 'This app is switched off.')
    return new HostApi(env, db, spec)
  }
  async ai(request: AiRequest) {
    return (await this.#api()).ai(request)
  }
  async knowledge(query: string, limit: number) {
    return (await this.#api()).knowledge(query, limit)
  }
  async memoryList() {
    return (await this.#api()).memoryList()
  }
  async memoryAdd(fact: string) {
    return (await this.#api()).memoryAdd(fact)
  }
  async storageGet(key: string) {
    return (await this.#api()).storageGet(key)
  }
  async storagePut(key: string, value: unknown, ttlSeconds?: number) {
    return (await this.#api()).storagePut(key, value, ttlSeconds)
  }
  async storageDelete(key: string) {
    return (await this.#api()).storageDelete(key)
  }
  async storageList(prefix: string, limit?: number) {
    return (await this.#api()).storageList(prefix, limit)
  }
  async mailGet(id: string) {
    return (await this.#api()).mailGet(id)
  }
  async mailThread(threadId: string) {
    return (await this.#api()).mailThread(threadId)
  }
  async mailSearch(query: string, limit?: number) {
    return (await this.#api()).mailSearch(query, limit)
  }
  async mailAttachment(id: string, index: number) {
    return (await this.#api()).mailAttachment(id, index)
  }
}

/**
 * The only way out to the internet for an app Worker. Requests to hosts the
 * app didn't declare (or the owner didn't allow) are refused. Redirects come
 * back to the app, so each hop is checked again.
 */
export class AppEgress extends WorkerEntrypoint<Settings, { workspace?: string; app: string; hosts: string[] }> {
  async fetch(request: Request) {
    const url = new URL(request.url)
    if (url.protocol !== 'https:' || !hostAllowed(this.ctx.props.hosts, url.hostname))
      return new Response(
        `powerbox blocked a request to ${url.hostname}. Allow it on the app’s Permissions tab, using https.`,
        { status: 403, headers: { 'Content-Type': 'text/plain' } },
      )
    return fetch(request, { redirect: 'manual' })
  }
}
