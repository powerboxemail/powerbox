#!/usr/bin/env node
/**
 * For developing apps only: a chat model on localhost, answered by the
 * Claude Code CLI you're signed in to. It speaks the OpenAI protocol, so a
 * local powerbox uses it like any other service (docs/powerapps.md):
 *
 *   npm run dev:llm
 *   LLM_URL=http://127.0.0.1:8917/v1 LLM_MODEL=claude-opus-5-6
 *
 * Every request starts a CLI process without tools, settings or project
 * files. Don't point a deployed powerbox at it.
 *
 * PORT, LLM_MODEL, LLM_EFFORT and LLM_PARALLEL change the defaults.
 * CLAUDE_CONFIG_DIR picks the account, as it does for the CLI.
 */
import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

/** The system prompt, and the rest as one prompt for the CLI. */
export function promptOf(messages) {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content)
  const turns = messages.filter((m) => m.role !== 'system')
  if (turns.length < 2) return { system: system.join('\n\n'), prompt: turns[0]?.content ?? '' }
  system.push('The conversation so far is between <turn> tags. Write only the next assistant turn, without tags.')
  return {
    system: system.join('\n\n'),
    prompt: turns.map((m) => `<turn role="${m.role}">\n${m.content}\n</turn>`).join('\n\n'),
  }
}

export function startLlm({
  port = 8917,
  model = 'claude-opus-5-6',
  effort = 'medium',
  parallel = 6,
  command = 'claude',
} = {}) {
  // An empty folder, so no CLAUDE.md is read.
  const cwd = mkdtempSync(join(tmpdir(), 'powerbox-llm-'))
  const stats = { requests: 0, failed: 0, ms: 0 }
  let running = 0
  const waiting = []
  const slot = async () => {
    if (running >= parallel) await new Promise((resolve) => waiting.push(resolve))
    running++
  }
  const release = () => {
    running--
    waiting.shift()?.()
  }

  /** Runs the CLI once. `onDelta` gets text and thinking as they arrive. */
  const ask = (messages, onDelta, signal) =>
    new Promise((resolve, reject) => {
      const { system, prompt } = promptOf(messages)
      const child = spawn(
        command,
        [
          '-p', '--model', model, '--effort', effort, '--tools', '', '--setting-sources', '',
          '--strict-mcp-config', '--no-session-persistence', '--system-prompt', system || 'You are a helpful assistant.',
          '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
        ],
        { cwd, stdio: ['pipe', 'pipe', 'pipe'] },
      )
      const stop = () => child.kill()
      signal.addEventListener('abort', stop, { once: true })
      let result = null
      let errors = ''
      child.stderr.on('data', (d) => (errors += d))
      child.on('error', reject)
      createInterface({ input: child.stdout }).on('line', (line) => {
        let event
        try {
          event = JSON.parse(line)
        } catch {
          return
        }
        if (event.type === 'result') result = event
        const delta = event.type === 'stream_event' && event.event?.type === 'content_block_delta' && event.event.delta
        if (delta?.type === 'text_delta') onDelta({ content: delta.text })
        if (delta?.type === 'thinking_delta') onDelta({ reasoning_content: delta.thinking })
      })
      child.on('close', () => {
        signal.removeEventListener('abort', stop)
        if (result && !result.is_error) resolve(result)
        else reject(new Error(result?.result || errors.trim().slice(0, 300) || 'The CLI stopped without an answer'))
      })
      child.stdin.on('error', () => {})
      child.stdin.end(prompt)
    })

  const server = createServer(async (req, res) => {
    const json = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    // Pages in your browser can reach localhost too; they send an Origin.
    if (req.headers.origin) return json(403, { error: { message: 'Not for browsers' } })
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') return json(404, { error: { message: 'Not found' } })
    let body = ''
    for await (const chunk of req) body += chunk
    let request
    try {
      request = JSON.parse(body)
      if (!Array.isArray(request.messages)) throw new Error()
    } catch {
      return json(400, { error: { message: 'Send messages' } })
    }
    const gone = new AbortController()
    res.on('close', () => gone.abort())
    await slot()
    const start = Date.now()
    try {
      if (gone.signal.aborted) return
      stats.requests++
      const send = (choice, usage) => res.write('data: ' + JSON.stringify({ choices: [{ index: 0, ...choice }], ...(usage ? { usage } : {}) }) + '\n\n')
      if (request.stream) res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const result = await ask(request.messages, (delta) => request.stream && send({ delta }), gone.signal)
      const usage = {
        prompt_tokens: (result.usage?.input_tokens ?? 0) + (result.usage?.cache_read_input_tokens ?? 0) + (result.usage?.cache_creation_input_tokens ?? 0),
        completion_tokens: result.usage?.output_tokens ?? 0,
      }
      usage.total_tokens = usage.prompt_tokens + usage.completion_tokens
      const finish_reason = result.stop_reason === 'max_tokens' ? 'length' : 'stop'
      if (!request.stream) return json(200, { choices: [{ index: 0, message: { role: 'assistant', content: result.result }, finish_reason }], usage })
      send({ delta: {}, finish_reason }, usage)
      res.end('data: [DONE]\n\n')
    } catch (error) {
      if (gone.signal.aborted) return
      stats.failed++
      if (res.headersSent) res.destroy()
      else json(503, { error: { message: String(error.message ?? error) } })
    } finally {
      stats.ms += Date.now() - start
      release()
    }
  })
  return new Promise((resolve, reject) => {
    server.on('error', reject)
    server.listen(port, '127.0.0.1', () =>
      resolve({ url: `http://127.0.0.1:${server.address().port}/v1`, model, stats, close: () => server.close() }),
    )
  })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { PORT, LLM_MODEL, LLM_EFFORT, LLM_PARALLEL } = process.env
  const { url, model } = await startLlm({
    ...(PORT ? { port: Number(PORT) } : {}),
    ...(LLM_MODEL ? { model: LLM_MODEL } : {}),
    ...(LLM_EFFORT ? { effort: LLM_EFFORT } : {}),
    ...(LLM_PARALLEL ? { parallel: Number(LLM_PARALLEL) } : {}),
  })
  console.log(`${model} on ${url}`)
}
