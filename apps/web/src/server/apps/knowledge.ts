import type { Store } from '@powerbox/storage'
import type { KnowledgeHit } from '@powerbox/powerapps'
import { Problem, type Settings } from '../access'
import { htmlToText } from '../html'
import { documentText, embed } from './ai'
import { config } from './config'

export type SourceRow = {
  id: string
  app_id: string
  kind: 'page' | 'site' | 'text' | 'file' | 'thread'
  title: string
  url: string | null
  r2_key: string | null
  status: 'pending' | 'indexing' | 'ready' | 'failed'
  error: string | null
  chunks: number
  refresh_hours: number | null
  refreshed_at: number | null
  created_at: number
}

const CHUNK = 1200
const OVERLAP = 150
const MAX_PAGES = 25
const MAX_PAGE_BYTES = 2 * 1024 * 1024
const MAX_CHUNKS = 2000
export const MAX_FILE_BYTES = 10 * 1024 * 1024
const FETCH_TIMEOUT_MS = 15_000
export const knowledgeKey = (app: string, id: string) => `knowledge/${app}/${id}`

/** Splits text into overlapping chunks on paragraph and sentence breaks. */
export function chunk(text: string) {
  const clean = text.replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
  const chunks: string[] = []
  let start = 0
  while (start < clean.length && chunks.length < MAX_CHUNKS) {
    let end = Math.min(clean.length, start + CHUNK)
    if (end < clean.length) {
      const window = clean.slice(start + CHUNK / 2, end)
      const breakAt = Math.max(window.lastIndexOf('\n\n'), window.lastIndexOf('. '), window.lastIndexOf('\n'))
      if (breakAt > 0) end = start + CHUNK / 2 + breakAt + 1
    }
    const piece = clean.slice(start, end).trim()
    if (piece.length > 20) chunks.push(piece)
    if (end >= clean.length) break
    start = Math.max(end - OVERLAP, start + 1)
  }
  return chunks
}

function safeUrl(value: string) {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Problem(400, 'Enter a full web address, starting with https://.')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:')
    throw new Problem(400, 'Only web pages can be added.')
  if (url.username || url.password) throw new Problem(400, 'The address can’t contain a password.')
  url.hash = ''
  return url
}
export const checkUrl = (value: string) => safeUrl(value).href

async function readLimited(response: Response) {
  const reader = response.body?.getReader()
  if (!reader) return new Uint8Array()
  const parts: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > MAX_PAGE_BYTES) {
      await reader.cancel()
      break
    }
    parts.push(value)
  }
  const out = new Uint8Array(Math.min(size, MAX_PAGE_BYTES))
  let offset = 0
  for (const p of parts) {
    out.set(p.subarray(0, out.length - offset), offset)
    offset += p.length
    if (offset >= out.length) break
  }
  return out
}

type Page = { url: string; title: string; text: string; links: string[] }

async function fetchPage(env: Settings, url: string): Promise<Page | null> {
  const response = await fetch(url, {
    headers: { 'User-Agent': 'powerbox knowledge reader', Accept: 'text/html,text/plain,application/pdf;q=0.9,*/*;q=0.5' },
    redirect: 'follow',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  })
  if (!response.ok) throw new Problem(502, `${url} answered ${response.status}.`)
  const type = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
  const bytes = await readLimited(response)
  const final = response.url || url
  if (type === 'text/html' || type === 'application/xhtml+xml') {
    const html = new TextDecoder().decode(bytes)
    const title = htmlToText(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '').trim() || final
    const body = html.replace(/<(script|style|noscript|svg|nav|footer|header)\b[\s\S]*?<\/\1>/gi, ' ')
    const links: string[] = []
    for (const m of html.matchAll(/<a\b[^>]*?\bhref\s*=\s*(["'])(.*?)\1/gi)) {
      try {
        const next = new URL(m[2].replace(/&amp;/g, '&'), final)
        next.hash = ''
        if (next.protocol.startsWith('http')) links.push(next.href)
      } catch {}
    }
    return { url: final, title: title.slice(0, 200), text: htmlToText(body), links }
  }
  const name = decodeURIComponent(new URL(final).pathname.split('/').pop() || 'document')
  return { url: final, title: name, text: await documentText(env, name, type, bytes), links: [] }
}

/** Reads a page, or crawls a site from it, staying on the same host. */
async function crawl(env: Settings, start: string, site: boolean) {
  const origin = new URL(start)
  const queue = [origin.href]
  const seen = new Set(queue)
  const pages: Page[] = []
  while (queue.length && pages.length < (site ? MAX_PAGES : 1)) {
    const url = queue.shift()!
    const page = await fetchPage(env, url).catch((error) => {
      if (!pages.length) throw error
      return null
    })
    if (!page) continue
    pages.push(page)
    if (!site) break
    for (const link of page.links) {
      const next = new URL(link)
      next.search = ''
      if (next.host !== origin.host || seen.has(next.href)) continue
      if (/\.(png|jpe?g|gif|webp|svg|ico|css|js|zip|mp4|mp3|woff2?)$/i.test(next.pathname)) continue
      seen.add(next.href)
      queue.push(next.href)
    }
  }
  return pages
}

async function textOf(env: Settings, db: Store, source: SourceRow) {
  if (source.kind === 'page' || source.kind === 'site') {
    const pages = await crawl(env, source.url!, source.kind === 'site')
    return pages.map((p) => ({ label: p.title + ' (' + p.url + ')', text: p.text }))
  }
  if (source.kind === 'thread') {
    const rows = await db.all<{ sender: string; subject: string; body: string; created_at: number }>(
      'SELECT sender,subject,body,created_at FROM messages WHERE thread_id=? ORDER BY created_at',
      source.url,
    )
    if (!rows.length) throw new Problem(404, 'That conversation is gone.')
    return [
      {
        label: source.title,
        text: rows.map((r) => `${new Date(r.created_at).toISOString().slice(0, 10)} ${r.sender}: ${r.subject}\n${r.body}`).join('\n\n'),
      },
    ]
  }
  const object = source.r2_key ? await env.MAIL.get(source.r2_key) : null
  if (!object) throw new Problem(404, 'The stored copy of this source is missing.')
  const bytes = new Uint8Array(await object.arrayBuffer())
  if (source.kind === 'text') return [{ label: source.title, text: new TextDecoder().decode(bytes) }]
  return [{ label: source.title, text: await documentText(env, source.title, object.httpMetadata?.contentType ?? '', bytes) }]
}

/**
 * Where an app's vectors are kept. One index can serve many workspaces, so
 * theirs are kept apart: otherwise the nearest neighbours of a question
 * would mostly be other workspaces' text, which is never shown and leaves
 * no room for the app's own. Vectorize takes names up to 64 bytes.
 */
async function namespaceOf(env: Settings, app: string) {
  if (!env.WORKSPACE_ID) return app
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(env.WORKSPACE_ID + ':' + app))
  return Array.from(new Uint8Array(digest, 0, 20), (b) => b.toString(16).padStart(2, '0')).join('')
}

async function dropChunks(env: Settings, db: Store, source: SourceRow) {
  const ids = (await db.all<{ id: string }>('SELECT id FROM app_chunks WHERE source_id=?', source.id)).map((r) => r.id)
  await db.run('DELETE FROM app_chunks WHERE source_id=?', source.id)
  if (env.VECTORIZE && ids.length)
    for (let i = 0; i < ids.length; i += 500) await env.VECTORIZE.deleteByIds(ids.slice(i, i + 500)).catch(() => {})
}

/** (Re)builds one source's chunks and vectors. */
export async function indexSource(env: Settings, db: Store, id: string) {
  const [source] = await db.all<SourceRow>('SELECT * FROM app_sources WHERE id=?', id)
  if (!source) return
  await db.run("UPDATE app_sources SET status='indexing', error=NULL WHERE id=?", id)
  try {
    const parts = await textOf(env, db, source)
    const pieces = parts.flatMap((p) => chunk(p.text).map((text) => ({ label: p.label, text })))
    if (!pieces.length) throw new Problem(422, 'No readable text was found.')
    await dropChunks(env, db, source)
    const rows = pieces.slice(0, MAX_CHUNKS).map((p, i) => ({
      id: source.id + ':' + i,
      text: (parts.length > 1 ? p.label + '\n' : '') + p.text,
    }))
    // D1 allows about 1,000 queries per invocation and 100 bound values per
    // query, so chunks go in 20 at a time.
    for (let i = 0; i < rows.length; i += 20) {
      const batch = rows.slice(i, i + 20)
      await db.run(
        'INSERT INTO app_chunks(id,app_id,source_id,idx,text) VALUES ' + batch.map(() => '(?,?,?,?,?)').join(','),
        ...batch.flatMap((r, j) => [r.id, source.app_id, source.id, i + j, r.text]),
      )
    }
    // Keyword search works without vectors, so a vector failure isn't fatal.
    if (env.VECTORIZE && env.AI)
      try {
        const { 'model.embedding': model } = await config(db)
        const namespace = await namespaceOf(env, source.app_id)
        for (let i = 0; i < rows.length; i += 50) {
          const batch = rows.slice(i, i + 50)
          const vectors = await embed(env, model, batch.map((r) => r.text))
          if (vectors)
            await env.VECTORIZE.upsert(
              batch.map((r, j) => ({ id: r.id, values: vectors[j], namespace, metadata: { source: source.id } })),
            )
        }
      } catch {
        console.error('powerbox knowledge vectors failed; keyword search still works', source.id)
      }
    await db.run(
      "UPDATE app_sources SET status='ready', error=NULL, chunks=?, refreshed_at=? WHERE id=?",
      rows.length,
      Date.now(),
      id,
    )
  } catch (error) {
    await db.run(
      "UPDATE app_sources SET status='failed', error=?, refreshed_at=? WHERE id=?",
      (error instanceof Problem ? error.message : 'Couldn’t read this source.').slice(0, 300),
      Date.now(),
      id,
    )
  }
}

export async function removeSource(env: Settings, db: Store, source: SourceRow) {
  await dropChunks(env, db, source)
  if (source.r2_key) await env.MAIL.delete(source.r2_key).catch(() => {})
  await db.run('DELETE FROM app_sources WHERE id=?', source.id)
}

const ftsQuery = (text: string) =>
  [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])]
    .slice(0, 24)
    .map((w) => '"' + w.replace(/"/g, '') + '"')
    .join(' OR ')

/**
 * Finds an app's most relevant chunks: keyword matches from SQLite and, when
 * Vectorize is bound, nearest neighbours, merged by reciprocal rank.
 */
export async function searchKnowledge(env: Settings, db: Store, app: string, query: string, limit: number): Promise<KnowledgeHit[]> {
  const k = Math.max(1, Math.min(20, limit))
  const scores = new Map<string, number>()
  const add = (ids: string[]) => ids.forEach((id, rank) => scores.set(id, (scores.get(id) ?? 0) + 1 / (60 + rank)))
  const match = ftsQuery(query)
  if (match)
    add(
      (
        await db.all<{ id: string }>(
          'SELECT id FROM app_chunks_fts WHERE app_chunks_fts MATCH ? AND app_id=? ORDER BY bm25(app_chunks_fts) LIMIT ?',
          match,
          app,
          k * 3,
        )
      ).map((r) => r.id),
    )
  if (env.VECTORIZE && env.AI) {
    try {
      const { 'model.embedding': model } = await config(db)
      const [vector] = (await embed(env, model, [query])) ?? []
      if (vector) {
        const found = await env.VECTORIZE.query(vector, { topK: k * 2, namespace: await namespaceOf(env, app) })
        add(found.matches.map((m) => m.id))
      }
    } catch {
      console.error('powerbox knowledge vector search failed', app)
    }
  }
  // When it all fits, the app gets all of it: a question in another
  // language, or in other words, shares none with the answer.
  const every = await db.all<{ id: string }>('SELECT id FROM app_chunks WHERE app_id=? ORDER BY rowid LIMIT ?', app, k + 1)
  if (every.length <= k) for (const { id } of every) if (!scores.has(id)) scores.set(id, 0)
  const ids = [...scores.entries()].sort((a, b) => b[1] - a[1]).slice(0, k)
  if (!ids.length) return []
  const rows = await db.all<{ id: string; text: string; title: string; url: string | null }>(
    `SELECT c.id,c.text,s.title,s.url FROM app_chunks c JOIN app_sources s ON s.id=c.source_id
    WHERE c.app_id=? AND c.id IN (${ids.map(() => '?').join(',')})`,
    app,
    ...ids.map(([id]) => id),
  )
  const byId = new Map(rows.map((r) => [r.id, r]))
  return ids
    .map(([id, score]) => {
      const r = byId.get(id)
      return r ? { text: r.text, source: r.title, score: Math.round(score * 1e4) / 1e4 } : null
    })
    .filter((h): h is KnowledgeHit => !!h)
}
