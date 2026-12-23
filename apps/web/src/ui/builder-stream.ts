import type { BuildSession } from '../apps-model'
import { ApiError } from '../mail-api'

export type BuildPhase = 'thinking' | 'replying' | 'coding' | 'checking'

export type BuildEvent =
  | { type: 'start'; id: string }
  | { type: 'phase'; phase: BuildPhase }
  | { type: 'thinking' | 'message' | 'code'; text: string }
  | { type: 'fix'; problem: string }
  | { type: 'done'; session: BuildSession & { changed: boolean } }

/**
 * Sends a builder turn and calls `on` for each event as the server streams
 * it. Resolves once the turn is done; rejects with the server's error.
 */
export async function streamBuild(
  body: { id?: string; appId?: string; message?: string; code?: string },
  on: (event: BuildEvent) => void,
  signal: AbortSignal,
) {
  const res = await fetch('/api/builder', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify(body),
    signal,
  })
  if (!res.ok || !res.body) {
    const json = (await res.json().catch(() => ({}))) as { error?: string }
    throw new ApiError(res.status, json.error || 'The builder didn’t answer.')
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  let finished = false
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += value
    let end
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, end)
      buffer = buffer.slice(end + 2)
      let name = 'message'
      let data = ''
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) name = line.slice(6).trim()
        else if (line.startsWith('data:')) data += line.slice(5).trim()
      }
      const payload = JSON.parse(data || '{}')
      if (name === 'error')
        throw new ApiError(500, payload.error || 'The builder stopped.')
      if (name === 'done') {
        finished = true
        on({ type: 'done', session: payload })
      } else on({ ...payload, type: name } as BuildEvent)
    }
  }
  if (!finished)
    throw new ApiError(
      502,
      'The connection dropped before the builder finished.',
    )
}
