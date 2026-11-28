import type { Store } from '@powerbox/storage'
import type { AiRequest, Host, KnowledgeHit, MailEvent, Permission } from '@powerbox/powerapps'
import { Problem, type Settings } from '../access'
import { parseQuery } from '../search'
import { chat } from './ai'
import { config, countUsage, today } from './config'
import { loadMailEvents } from './events'
import { searchKnowledge } from './knowledge'
import { has, scopeSql, type AppSpec } from './store'

const MAX_VALUE = 64 * 1024
const MAX_KEYS = 5000
const MAX_MEMORY = 200

export class Denied extends Problem {
  constructor(permission: Permission) {
    super(403, `This app doesn’t have the ${permission} permission.`)
  }
}

/**
 * What an app may ask of Powerbox while it runs. Every method checks the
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
    // Count the call before making it, so parallel calls can't all pass.
    await countUsage(this.db, this.spec.id, { ai_calls: 1 })
    const [usage] = await this.db.all<{ ai_calls: number }>(
      'SELECT ai_calls FROM app_usage WHERE app_id=? AND day=?',
      this.spec.id,
      today(),
    )
    if ((usage?.ai_calls ?? 0) > this.spec.aiDailyLimit) {
      await countUsage(this.db, this.spec.id, { ai_calls: -1 })
      throw new Problem(429, `This app reached its limit of ${this.spec.aiDailyLimit} AI calls today.`)
    }
    const { 'model.text': model } = await config(this.db)
    const result = await chat(this.env, model, {
      system: request.system,
      prompt: request.prompt,
      messages: request.messages,
      json: !!request.json,
      maxTokens: request.maxTokens,
      temperature: request.temperature,
    })
    await countUsage(this.db, this.spec.id, { tokens: result.tokens })
    return { text: result.text }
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
    const k = String(key)
    if (!k || k.length > 200) throw new Problem(400, 'Storage keys are 1 to 200 characters.')
    const text = JSON.stringify(value ?? null)
    if (text.length > MAX_VALUE) throw new Problem(413, 'Stored values are limited to 64 KB.')
    if (this.spec.preview) return
    const [count] = await this.db.all<{ n: number }>('SELECT count(*) n FROM app_storage WHERE app_id=?', this.spec.id)
    if ((count?.n ?? 0) >= MAX_KEYS) {
      const [exists] = await this.db.all('SELECT 1 FROM app_storage WHERE app_id=? AND key=?', this.spec.id, k)
      if (!exists) throw new Problem(409, `Apps can store up to ${MAX_KEYS} keys.`)
    }
    await this.db.run(
      `INSERT INTO app_storage(app_id,key,value,expires_at,updated_at) VALUES (?,?,?,?,?)
      ON CONFLICT(app_id,key) DO UPDATE SET value=excluded.value, expires_at=excluded.expires_at, updated_at=excluded.updated_at`,
      this.spec.id,
      k,
      text,
      ttlSeconds ? Date.now() + Math.max(1, Number(ttlSeconds)) * 1000 : null,
      Date.now(),
    )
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
      Math.max(1, Math.min(1000, Number(limit) || 100)),
    )
    return rows.map((r) => ({ key: r.key, value: JSON.parse(r.value) as unknown }))
  }

  private scoped(where: string, args: (string | number)[], limit: number) {
    const scope = scopeSql(this.spec.addresses)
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
}
