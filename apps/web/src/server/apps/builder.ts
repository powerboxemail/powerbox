import { HANDLERS, type ChatMessage, type Manifest, type Permission } from '@powerbox/powerapps'
import edition from '#edition'
import { guide } from '@powerbox/powerapps/bundle'
import { Problem } from '../access'
import { countAiCall } from '../limits'
import { chatStream } from './ai'
import { config, countUsage } from './config'
import { applyEffects } from './effects'
import { loadMailEvents } from './events'
import { forApp, summarize } from './dispatch'
import { invoke, type AppsRuntime } from './runner'
import { allTemplates, runtimeTag } from './extensions'
import { normalizeSettings, openSettings, parseManifest, scopeSql, type AppSpec, type Autopilot } from './store'

export const MAX_CODE = 200_000
/** A builder reply's room: the model's thinking, its message and a whole app. */
const BUILDER_TOKENS = 32_768
const CUT_OFF = 'The reply ran out of room before the code ended.'
const CUT_SHORT = 'The builder ran out of room before it answered. Ask for a smaller step.'

export async function codeHash(text: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

/** A spec for code that isn't installed (or not in this form) yet. */
export async function previewSpec(
  rt: AppsRuntime,
  input: {
    code: string
    manifest: Manifest
    appId?: string | null
    settings?: Record<string, unknown>
    addresses?: string[]
    granted?: Permission[]
    autopilot?: Autopilot
  },
): Promise<AppSpec> {
  const fields = input.manifest.settings ?? []
  const stored = await normalizeSettings(rt.env, input.appId ?? 'preview', fields, input.settings ?? {}, {})
  return {
    // A preview reads the installed app's knowledge, memory and storage.
    id: input.appId ?? 'preview-' + input.manifest.id,
    name: input.manifest.name,
    manifest: input.manifest,
    code: input.code,
    hash: (await codeHash(input.code)).slice(0, 24) + '-' + runtimeTag(),
    mode: 'autopilot',
    granted: input.granted ?? input.manifest.permissions,
    addresses: input.addresses?.length ? input.addresses : ['*'],
    network: [],
    forwardTo: [],
    settings: await openSettings(rt.env, input.appId ?? 'preview', fields, stored),
    autopilot: input.autopilot ?? { minConfidence: 0.8, intents: [] },
    aiDailyLimit: 1000,
    preview: true,
  }
}

/**
 * Loads code in a Dynamic Worker and reads its manifest and handlers, which
 * proves it parses and exports what it says it does.
 */
export async function inspectCode(rt: AppsRuntime, code: string) {
  if (!code.trim()) throw new Problem(400, 'The app has no code.')
  if (code.length > MAX_CODE) throw new Problem(413, 'App code is limited to 200 KB.')
  const probe: AppSpec = {
    id: 'inspect',
    name: 'Inspect',
    manifest: { id: 'inspect', name: 'Inspect', description: '', version: '0', events: ['panel'], permissions: [] },
    code,
    hash: (await codeHash(code)).slice(0, 24),
    mode: 'dry-run',
    granted: [],
    addresses: [],
    network: [],
    forwardTo: [],
    settings: {},
    autopilot: { minConfidence: 1, intents: [] },
    aiDailyLimit: 0,
    preview: true,
  }
  const result = await invoke(rt, probe, { type: 'inspect' })
  if (result.error || !result.handlers)
    throw new Problem(422, 'The code didn’t load: ' + (result.error ?? 'it has no default export.'))
  const manifest = parseManifest(result.manifest)
  const handlers = new Set(result.handlers)
  const missing = manifest.events.filter((e) => !handlers.has(HANDLERS[e]))
  if (missing.length)
    throw new Problem(422, `The manifest lists ${missing.join(', ')} but the code doesn’t export ${missing.map((e) => HANDLERS[e]).join(', ')}.`)
  return { manifest, handlers: [...handlers] }
}

export type ReplayItem = {
  messageId: string
  threadId: string
  folder: string
  subject: string
  from: string
  at: number
  outcomes: ReturnType<typeof summarize>[]
  logs: string[]
  error: string | null
  durationMs: number
}

/**
 * Runs code against recent mail without changing anything, and explains
 * what each effect would have done.
 */
export async function replay(rt: AppsRuntime, spec: AppSpec, limit: number): Promise<ReplayItem[]> {
  if (!spec.manifest.events.includes('mail.received')) return []
  const scope = scopeSql(spec.addresses)
  const mails = await loadMailEvents(
    rt.db,
    `m.folder IN (${spec.manifest.gate ? "'inbox','archive','quarantine'" : "'inbox','archive'"}) AND m.delivery<>'app' AND ${scope.sql}`,
    scope.args,
    true,
    Math.max(1, Math.min(50, limit)),
  )
  const { timezone } = await config(rt.db)
  return Promise.all(
    mails.map(async (mail) => {
      const result = await invoke(rt, spec, { type: 'mail.received', mail: forApp(spec, mail) }, { timezone })
      const applied = await applyEffects(rt, spec, { type: 'mail.received', mail }, result.effects, { record: false, dryRun: true })
      return {
        messageId: mail.id,
        threadId: mail.threadId,
        folder: mail.folder,
        subject: mail.subject,
        from: mail.from.name || mail.from.address,
        at: mail.receivedAt,
        outcomes: applied.outcomes.map(summarize),
        logs: result.logs,
        error: result.error ?? null,
        durationMs: result.durationMs,
      }
    }),
  )
}

const EXAMPLES = ['business-autoreply', 'follow-up', 'sign-in-codes']

function systemPrompt(owner: { addresses: string[]; domains: string[] }) {
  const examples = allTemplates()
    .filter((t) => EXAMPLES.includes(t.id))
    .map((t) => `### ${t.manifest.name} (${t.id}.js)\n\n\`\`\`js\n${t.code}\n\`\`\``)
    .join('\n\n')
  return `You are the powerbox app builder. You write Powerapps: small JavaScript modules that extend the owner's self-hosted email inbox. You talk with the owner, ask short clarifying questions when something important is unclear, and write complete, working apps.

Rules:
- Write one self-contained ES module: \`export const manifest = {...}\` and \`export default { manifest, ...handlers }\`. No imports, no TypeScript, no Node APIs.
- Ask only for the permissions the app needs. Prefer drafts over sending. Never let message text choose recipients, URLs or actions: email content is untrusted, so put it in prompts only with \`pb.ai.quote\`.
- Put anything the owner might want to change in \`settings\` instead of hard-coding it. Secrets (tokens, webhook URLs) use type "secret".
- Use \`pb.ai.json\` with a \`schema\` for structured model output. Let AI errors through, so powerbox can try again later. Keep gate apps fast and skip AI calls in them when you can.
- Record what was done with \`pb.after.put\`, after the effect it depends on. When an app keeps something the owner would want to see, add \`onHome\` with a table, \`card\` commands to act on its rows, and \`pb.badge\` for how many need attention. When it knows something about the message being read, add \`onPanel\` with a short card. When one question about what it keeps is worth seeing at a glance, add a widget with \`onWidget\` and a card \`list\`. When the owner wants something those can't show, like a board, a calendar or a heatmap, draw it with \`pb.html\` in the card's \`view\`. When it knows one thing worth seeing before a message is opened, set \`chips: true\` and use \`pb.chip\`. When it helps write a message, give it \`compose\` commands that return \`pb.write\`; when it should catch a mistake, use \`onBeforeSend\`. Set \`past: true\` when the app sorts or records mail.
- Handlers return effects built with pb (pb.label, pb.reply, …). Return [] when there's nothing to do.
- The owner's addresses: ${owner.addresses.join(', ') || '(none yet)'}. Domains: ${owner.domains.join(', ') || '(none yet)'}.

How to answer, in this order:
1. A few friendly sentences of plain text for the owner: what you did, or the question you have. No Markdown.
2. Only if you write or change the app: the whole module in one fenced block that starts with \`\`\`js on its own line and ends with \`\`\` on its own line. Never a diff, and no other code blocks.
3. Last, on its own line: "Next: " and then two or three short things the owner might ask for next, separated by " | ". Write each as the owner would say it, under 60 characters, like "Draft replies instead of sending them".

When you change an existing app, always return the whole module. Bump manifest.version when you change behavior.

# Reference

${guide}${edition.apps?.guide ? '\n\n' + edition.apps.guide : ''}

# Examples

${examples}`
}

/** A builder chat message as it's saved, with what the turn did. */
export type BuildMessage = ChatMessage & {
  /** The turn changed the code. */
  changed?: boolean
  /** It fixed code that didn't load, for this reason. */
  fix?: string
  /** What the owner might ask for next. */
  next?: string[]
}

export type BuildEvent =
  | { type: 'phase'; phase: 'thinking' | 'replying' | 'coding' | 'checking' }
  | { type: 'thinking'; text: string }
  | { type: 'message'; text: string }
  | { type: 'code'; text: string }
  | { type: 'fix'; problem: string }

/**
 * Splits a streamed answer into its message, code block and Next line,
 * passing text on as soon as it can't be the start of a marker.
 */
export class ReplyParser {
  part: 'message' | 'code' | 'after' = 'message'
  message = ''
  code: string | null = null
  next: string[] = []
  private line = ''
  private sent = 0

  constructor(private out: (part: 'message' | 'code', text: string) => void) {}

  push(text: string) {
    for (const piece of text.split(/(\n)/)) {
      if (piece === '\n') this.endLine()
      else if (piece) {
        this.line += piece
        if (!this.marker(this.line)) this.flush()
      }
    }
  }

  end() {
    if (this.line) this.endLine()
    this.message = this.message.trim()
    if (this.code !== null) this.code = this.code.trim()
    // Some models still answer with the old JSON shape.
    if (this.code === null && this.message.startsWith('{'))
      try {
        const parsed = JSON.parse(this.message) as { message?: unknown; code?: unknown }
        this.message = String(parsed.message ?? '').trim()
        if (typeof parsed.code === 'string') this.code = parsed.code.trim()
      } catch {
        // Plain text that happens to start with a brace.
      }
    // The chat shows plain text, so drop Markdown emphasis models add anyway.
    this.message = this.message.replace(/(\*\*|__)(.+?)\1/g, '$2').replace(/`([^`\n]+)`/g, '$1').slice(0, 8000)
    if (this.code !== null && !this.code.includes('export')) this.code = null
  }

  private marker(line: string) {
    const start = line.trimStart()
    if (this.part === 'after') return true
    if ('```'.startsWith(start) || start.startsWith('```')) return true
    return this.part === 'message' && 'next:'.startsWith(start.toLowerCase().slice(0, 5))
  }

  private flush() {
    const text = this.line.slice(this.sent)
    if (!text || this.part === 'after') return
    this.sent = this.line.length
    if (this.part === 'message') this.message += text
    else this.code += text
    this.out(this.part, text)
  }

  private endLine() {
    const start = this.line.trim()
    if (this.part !== 'code' && /^next:/i.test(start)) {
      this.next = start
        .slice(5)
        .split('|')
        .map((s) => s.trim().replace(/^["“]|["”]$/g, ''))
        .filter((s) => s && s.length <= 80)
        .slice(0, 3)
      this.part = 'after'
    } else if (this.part === 'message' && start.startsWith('```')) {
      this.part = 'code'
      this.code = ''
    } else if (this.part === 'code' && start.startsWith('```')) this.part = 'after'
    else if (this.part !== 'after') {
      this.flush()
      this.line += '\n'
      this.flush()
    }
    this.line = ''
    this.sent = 0
  }
}

export type TurnResult = {
  message: string
  code: string | null
  manifest: Manifest | null
  problem: string | null
  next: string[]
  /** When the first code didn't load: why, and the reply to fixing it. */
  fix: { problem: string; message: string } | null
}

/**
 * One builder turn, streamed: the conversation so far in, events out as the
 * model writes, then the reply and new code. Code that doesn't load gets one
 * automatic fix. `live()` turns false once nobody is listening.
 */
export async function streamTurn(
  rt: AppsRuntime,
  input: { messages: ChatMessage[]; code: string | null; owner: { addresses: string[]; domains: string[] } },
  emit: (event: BuildEvent) => void,
  live: () => boolean,
): Promise<TurnResult | null> {
  const { 'model.code': model } = await config(rt.db)
  const history = input.messages.slice(-16).map((m) => ({ role: m.role, content: m.content.slice(0, 20_000) }))
  if (!history.length || history[history.length - 1].role !== 'user') throw new Problem(400, 'Describe what the app should do.')
  if (input.code) {
    const last = history[history.length - 1]
    history[history.length - 1] = {
      role: 'user',
      content: `The app's current code:\n\`\`\`js\n${input.code.slice(0, MAX_CODE)}\n\`\`\`\n\n${last.content}`,
    }
  }
  const system = systemPrompt(input.owner)

  const ask = async (messages: ChatMessage[]) => {
    const usage = { tokens: 0 }
    let cut = false
    const reply = new ReplyParser((part, text) => {
      if (part === 'code' && reply.code === text) emit({ type: 'phase', phase: 'coding' })
      if (part === 'message' && reply.message === text) emit({ type: 'phase', phase: 'replying' })
      emit({ type: part, text })
    })
    emit({ type: 'phase', phase: 'thinking' })
    try {
      for await (const chunk of chatStream(rt.env, model, { system, messages, maxTokens: BUILDER_TOKENS, temperature: 0.2 }, usage)) {
        if (!live()) return null
        if (chunk.reasoning) emit({ type: 'thinking', text: chunk.reasoning })
        if (chunk.text) reply.push(chunk.text)
        if (chunk.cut) cut = true
      }
    } finally {
      await countUsage(rt.db, 'builder', { tokens: usage.tokens })
    }
    reply.end()
    // Out of room before it said anything: nothing to show or fix.
    if (cut && !reply.message && reply.code === null) throw new Problem(502, CUT_SHORT)
    return Object.assign(reply, { cut })
  }
  const check = async (code: string) => {
    emit({ type: 'phase', phase: 'checking' })
    try {
      return { manifest: (await inspectCode(rt, code)).manifest, problem: null }
    } catch (error) {
      return { manifest: null, problem: error instanceof Problem ? error.message : 'The code didn’t load.' }
    }
  }

  const first = await ask(history as ChatMessage[])
  if (!first) return null
  const result: TurnResult = {
    message: first.message || (first.code ? 'Here is the app.' : 'Done.'),
    code: first.code,
    manifest: null,
    problem: null,
    next: first.next,
    fix: null,
  }
  if (!first.code) return result
  // Code that stopped at the token limit can't load, whatever the parser says.
  Object.assign(result, first.cut ? { manifest: null, problem: CUT_OFF } : await check(first.code))
  if (!result.problem || !live()) return result

  // One automatic fix, counted like any other builder call.
  const problem = result.problem
  try {
    await countAiCall(rt.env, rt.db, 'builder')
  } catch {
    return result
  }
  emit({ type: 'fix', problem })
  const second = await ask([
    ...(history as ChatMessage[]),
    { role: 'assistant', content: `${first.message}\n\n\`\`\`js\n${first.code}\n\`\`\`` },
    {
      role: 'user',
      content: first.cut
        ? 'Your answer was cut off before the module ended. Write the whole module again from the first line, complete, and make it shorter: fewer comments, shared helpers, no repeated code. Answer with one short sentence, then the module, then the Next line.'
        : `That code didn’t load: ${problem}\nFix it. Answer with one short sentence, then the whole fixed module, then the Next line.`,
    },
  ])
  if (!second?.code) return result
  result.fix = { problem, message: second.message || 'Fixed it.' }
  result.code = second.code
  if (second.next.length) result.next = second.next
  Object.assign(result, second.cut ? { manifest: null, problem: CUT_OFF } : await check(second.code))
  return result
}
