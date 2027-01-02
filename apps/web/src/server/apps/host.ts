import type { Store } from '@powerbox/storage'
import type { AiRequest, Host, KnowledgeHit, MailEvent, Permission } from '@powerbox/powerapps'
import { Problem, type Settings } from '../access'
import { parseQuery } from '../search'
import { loadContent, messageRow } from '../content'
import { AiBusy, AiSpent, chat, documentText } from './ai'
import { countAiCall } from '../limits'
import { config, countUsage } from './config'
import { loadMailEvents } from './events'
import { searchKnowledge } from './knowledge'
import { has, scopeSql, type AppSpec } from './store'

const MAX_VALUE = 64 * 1024
const MAX_KEYS = 5000
const MAX_MEMORY = 200
const MAX_ATTACHMENT = 8 * 1024 * 1024
/** Attachments that hold text. Images and archives don't. */
const READABLE = /pdf|msword|officedocument|opendocument|excel|text\/|csv|calendar|json|html|\.(pdf|docx?|xlsx?|odt|ods|txt|md|csv|ics|html?|json)$/i

export class Denied extends Problem {
  constructor(permission: Permission) {
    super(403, `This app doesn’t have the ${permission} permission.`)
  }
}

/** Saves a value in an app's own storage, within its limits. */
export async function putValue(db: Store, app: string, key: string, value: unknown, ttlSeconds?: number) {
  if (!key || key.length > 200) throw new Problem(400, 'Storage keys are 1 to 200 characters.')
  const text = JSON.stringify(value ?? null)
  if (text.length > MAX_VALUE) throw new Problem(413, 'Stored values are limited to 64 KB.')
  const [count] = await db.all<{ n: number }>('SELECT count(*) n FROM app_storage WHERE app_id=?', app)
  if ((count?.n ?? 0) >= MAX_KEYS) {
    const [exists] = await db.all('SELECT 1 FROM app_storage WHERE app_id=? AND key=?', app, key)
    if (!exists) throw new Problem(409, `Apps can store up to ${MAX_KEYS} keys.`)
  }
  await db.run(
    `INSERT INTO app_storage(app_id,key,value,expires_at,updated_at) VALUES (?,?,?,?,?)
    ON CONFLICT(app_id,key) DO UPDATE SET value=excluded.value, expires_at=excluded.expires_at, updated_at=excluded.updated_at`,
    app,
    key,
    text,
    ttlSeconds ? Date.now() + Math.max(1, Number(ttlSeconds)) * 1000 : null,
    Date.now(),
  )
}

/**
 * What an app may ask of powerbox while it runs. Every method checks the
 * app's granted permissions and address scope again, so revoking access
 * takes effect on the next call.
 */
export class HostApi implements Host {
  constructor(
    private env: Settings,
    private db: Store,
    private spec: AppSpec,
  ) {}

  private need(permission: Permission) {
    if (!has(this.spec, permission)) throw new Denied(permission)
  }

  async ai(request: AiRequest) {
    this.need('ai')
    try {
      await countAiCall(this.env, this.db, this.spec.id, this.spec.aiDailyLimit)
      const { 'model.text': model, provider } = await config(this.db)
      const result = await chat(
        this.env,
        model,
        {
          system: request.system,
          prompt: request.prompt,
          messages: request.messages,
          json: !!request.json,
          maxTokens: request.maxTokens,
          temperature: request.temperature,
          timeoutMs: request.timeoutMs,
        },
        { provider, db: this.db, purpose: 'app' },
      )
      await countUsage(this.db, this.spec.id, { tokens: result.tokens })
      return { text: result.text }
    } catch (error) {
      // Only the message survives the trip to the app's Worker, so it says
      // when the failure isn't the app's (see AiError in runtime/core.js).
      const mark = error instanceof AiBusy ? '[busy] ' : error instanceof AiSpent || (error instanceof Problem && error.status === 429) ? '[limit] ' : ''
      if (!mark) throw error
      throw new Problem((error as Problem).status, mark + (error as Problem).message)
    }
  }

  async knowledge(query: string, limit = 5): Promise<KnowledgeHit[]> {
    this.need('knowledge')
    return searchKnowledge(this.env, this.db, this.spec.id, String(query).slice(0, 4000), Number(limit) || 5)
  }

  async memoryList() {
    return this.db.all<{ id: string; fact: string }>(
      'SELECT id,fact FROM app_memory WHERE app_id=? ORDER BY created_at DESC LIMIT 50',
      this.spec.id,
    )
  }

  async memoryAdd(fact: string) {
    const text = String(fact).trim().slice(0, 500)
    if (!text || this.spec.preview) return
    const [count] = await this.db.all<{ n: number }>('SELECT count(*) n FROM app_memory WHERE app_id=?', this.spec.id)
    if ((count?.n ?? 0) >= MAX_MEMORY) throw new Problem(409, 'This app’s memory is full. Remove old lessons first.')
    const [dupe] = await this.db.all('SELECT 1 FROM app_memory WHERE app_id=? AND lower(fact)=lower(?)', this.spec.id, text)
    if (!dupe)
      await this.db.run(
        "INSERT INTO app_memory(id,app_id,fact,origin,created_at) VALUES (?,?,?,'app',?)",
        crypto.randomUUID(),
        this.spec.id,
        text,
        Date.now(),
      )
  }

  async storageGet(key: string) {
    this.need('storage')
    const [row] = await this.db.all<{ value: string; expires_at: number | null }>(
      'SELECT value,expires_at FROM app_storage WHERE app_id=? AND key=?',
      this.spec.id,
      String(key),
    )
    if (!row || (row.expires_at && row.expires_at < Date.now())) return null
    return JSON.parse(row.value) as unknown
  }

  async storagePut(key: string, value: unknown, ttlSeconds?: number) {
    this.need('storage')
    if (this.spec.preview) return
    await putValue(this.db, this.spec.id, String(key), value, ttlSeconds)
  }

  async storageDelete(key: string) {
    this.need('storage')
    if (this.spec.preview) return
    await this.db.run('DELETE FROM app_storage WHERE app_id=? AND key=?', this.spec.id, String(key))
  }

  async storageList(prefix = '', limit = 100) {
    this.need('storage')
    const p = String(prefix)
    const rows = await this.db.all<{ key: string; value: string }>(
      `SELECT key,value FROM app_storage WHERE app_id=? AND substr(key,1,length(?))=? AND (expires_at IS NULL OR expires_at>?)
      ORDER BY key LIMIT ?`,
      this.spec.id,
      p,
      p,
      Date.now(),
      Math.max(1, Math.min(MAX_KEYS, Number(limit) || 100)),
    )
    return rows.map((r) => ({ key: r.key, value: JSON.parse(r.value) as unknown }))
  }

  private scoped(match: string, args: (string | number)[], limit: number) {
    const scope = scopeSql(this.spec.addresses)
    // Quarantined mail is held back from every app but the ones that check
    // mail before the inbox, however they ask for it.
    const where = this.spec.manifest.gate ? match : `${match} AND m.folder<>'quarantine'`
    return loadMailEvents(
      this.db,
      `${where} AND ${scope.sql}`,
      [...args, ...scope.args],
      has(this.spec, 'mail.read'),
      limit,
    )
  }

  async mailGet(id: string): Promise<MailEvent | null> {
    this.need('mail.read')
    return (await this.scoped('m.id=?', [String(id)], 1))[0] ?? null
  }

  async mailThread(threadId: string) {
    this.need('mail.read')
    return this.scoped('m.thread_id=?', [String(threadId)], 50)
  }

  async mailSearch(query: string, limit = 20) {
    this.need('mail.search')
    const q = parseQuery(String(query).slice(0, 500))
    const where = [...q.where]
    const args: (string | number)[] = [...q.args]
    if (q.folder && q.folder !== 'all' && q.folder !== 'starred') {
      where.push('m.folder=?')
      args.push(q.folder)
    } else if (q.folder === 'starred') where.push('m.starred=1')
    if (q.match) {
      where.push('m.id IN (SELECT id FROM messages_fts WHERE messages_fts MATCH ?)')
      args.push(q.match)
    }
    if (q.exclude) {
      where.push('m.id NOT IN (SELECT id FROM messages_fts WHERE messages_fts MATCH ?)')
      args.push(q.exclude)
    }
    return this.scoped(where.length ? where.join(' AND ') : '1=1', args, Math.max(1, Math.min(50, Number(limit) || 20)))
  }
  /** One attachment as text, up to 60,000 characters. Null when it can't be read. */
  async mailAttachment(id: string, index: number) {
    this.need('mail.read')
    const [mail] = await this.scoped('m.id=?', [String(id)], 1)
    if (!mail) return null
    const { parts } = await loadContent(this.env, await messageRow(this.db, mail.id))
    // `mail.attachments` lists every part in this order (see metaOf).
    const part = parts[Math.max(0, Math.trunc(Number(index)) || 0)]
    if (!part || !READABLE.test(part.type + ' ' + part.name)) return null
    const bytes = new Uint8Array(await part.load())
    if (bytes.length > MAX_ATTACHMENT) return null
    const text = await documentText(this.env, part.name, part.type, bytes).catch((error) => {
      // Worth another try later, unlike a file it can't make sense of.
      if (error instanceof AiBusy) throw new Error('[busy] ' + error.message)
      return null
    })
    return text === null ? null : { name: part.name, type: part.type, text: text.slice(0, 60_000) }
  }
}
