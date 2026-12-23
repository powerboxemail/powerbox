// @ts-check
// Runs inside each app's Dynamic Worker. It turns one event into a call to
// the app's handler and gives the handler `pb`, the app's toolkit.

/** @typedef {import('../types').AppEvent} AppEvent */
/** @typedef {import('../types').AppResult} AppResult */
/** @typedef {import('../types').Effect} Effect */
/** @typedef {import('../types').Host} Host */
/** @typedef {import('../types').AiRequest} AiRequest */
/** @typedef {import('../types').Card} Card */
/** @typedef {import('../types').Tone} Tone */
/** @typedef {import('../types').RuntimeExtension} RuntimeExtension */

/** @type {Record<string, string>} */
const HANDLERS = {
  'mail.received': 'onMail',
  'mail.beforeSend': 'onBeforeSend',
  'mail.sent': 'onSent',
  schedule: 'onSchedule',
  command: 'onCommand',
  panel: 'onPanel',
}
const MAX_LOGS = 50
const MAX_EFFECTS = 100

/**
 * Pulls the first JSON object or array out of model output, which may wrap
 * it in prose or a code fence.
 * @param {string} text
 */
export function parseJson(text) {
  const clean = text.replace(/<think>[\s\S]*?<\/think>/g, '').trim()
  try {
    return JSON.parse(clean)
  } catch {}
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(clean)
  if (fenced) {
    try {
      return JSON.parse(fenced[1])
    } catch {}
  }
  const start = clean.search(/[[{]/)
  if (start >= 0) {
    const open = clean[start]
    const close = open === '{' ? '}' : ']'
    let depth = 0
    let quoted = false
    for (let i = start; i < clean.length; i++) {
      const c = clean[i]
      if (quoted) {
        if (c === '\\') i++
        else if (c === '"') quoted = false
      } else if (c === '"') quoted = true
      else if (c === open) depth++
      else if (c === close && --depth === 0) {
        try {
          return JSON.parse(clean.slice(start, i + 1))
        } catch {
          break
        }
      }
    }
  }
  throw new Error('The model did not answer with JSON.')
}

/** @param {string | AiRequest} input */
const request = (input) =>
  typeof input === 'string' ? { prompt: input } : { ...input }

/**
 * @param {Host} host
 * @param {AppEvent} event
 * @param {string[]} logs
 */
export function createPb(host, event, logs) {
  /** @param {Effect} effect */
  const fx = (effect) => effect
  return {
    app: event.app,
    settings: event.app.settings,
    now: event.now,
    /** The owner's IANA time zone, like Europe/Berlin. */
    timezone: event.timezone || 'UTC',
    /** @param {...unknown} parts */
    log(...parts) {
      if (logs.length < MAX_LOGS)
        logs.push(
          parts
            .map((p) => (typeof p === 'string' ? p : JSON.stringify(p)))
            .join(' ')
            .slice(0, 500),
        )
    },
    fetch: (/** @type {RequestInfo} */ input, /** @type {RequestInit=} */ init) =>
      fetch(input, init),
    ai: {
      /** @param {string | AiRequest} input @param {Partial<AiRequest>=} options */
      async text(input, options) {
        return (await host.ai({ ...request(input), ...options, json: false }))
          .text
      },
      /** @param {string | AiRequest} input @param {Partial<AiRequest>=} options */
      async json(input, options) {
        const { text } = await host.ai({
          ...request(input),
          ...options,
          json: true,
        })
        return parseJson(text)
      },
      /**
       * Picks one of `labels` for `text`, with a confidence from 0 to 1.
       * @param {string} text
       * @param {string[]} labels
       * @param {string=} instructions
       */
      async classify(text, labels, instructions) {
        const { text: answer } = await host.ai({
          system:
            'You classify text. Answer only with JSON: {"label": one of the allowed labels, "confidence": number from 0 to 1}.' +
            (instructions ? ' ' + instructions : ''),
          prompt:
            'Allowed labels: ' +
            JSON.stringify(labels) +
            '\n\nText:\n' +
            text.slice(0, 8000),
          json: true,
          maxTokens: 200,
          temperature: 0,
        })
        const result = parseJson(answer)
        const label = labels.includes(result?.label) ? result.label : labels[0]
        const confidence = Math.max(0, Math.min(1, Number(result?.confidence) || 0))
        return { label, confidence }
      },
    },
    knowledge: {
      /** @param {string} query @param {number=} limit */
      search: (query, limit = 5) => host.knowledge(query, limit),
    },
    memory: {
      list: () => host.memoryList(),
      /** @param {string} fact */
      add: (fact) => host.memoryAdd(fact),
    },
    storage: {
      /** @param {string} key */
      get: (key) => host.storageGet(key),
      /** @param {string} key @param {unknown} value @param {{ ttl?: number }=} options */
      put: (key, value, options) => host.storagePut(key, value, options?.ttl),
      /** @param {string} key */
      delete: (key) => host.storageDelete(key),
      /** @param {string=} prefix @param {number=} limit */
      list: (prefix = '', limit = 100) => host.storageList(prefix, limit),
    },
    mail: {
      /** @param {string} id */
      get: (id) => host.mailGet(id),
      /** @param {string} threadId */
      thread: (threadId) => host.mailThread(threadId),
      /** @param {string} query @param {number=} limit */
      search: (query, limit = 20) => host.mailSearch(query, limit),
    },
    /** @param {string} label @param {string=} messageId */
    label: (label, messageId) => fx({ type: 'label', label, messageId }),
    /** @param {string} label @param {string=} messageId */
    unlabel: (label, messageId) => fx({ type: 'unlabel', label, messageId }),
    /** @param {'inbox' | 'archive' | 'quarantine'} folder @param {{ reason?: string, messageId?: string }=} options */
    move: (folder, options) => fx({ type: 'move', folder, ...options }),
    /** @param {string=} reason @param {string=} messageId */
    quarantine: (reason, messageId) =>
      fx({ type: 'move', folder: 'quarantine', reason, messageId }),
    /** @param {string=} messageId */
    archive: (messageId) => fx({ type: 'move', folder: 'archive', messageId }),
    /** @param {boolean=} value @param {string=} messageId */
    star: (value = true, messageId) => fx({ type: 'star', value, messageId }),
    /** @param {boolean=} value @param {string=} messageId */
    markRead: (value = true, messageId) =>
      fx({ type: 'read', value, messageId }),
    /** @param {Tone} tone @param {string} title @param {string=} body @param {string=} messageId */
    annotate: (tone, title, body, messageId) =>
      fx({ type: 'annotate', tone, title, body, messageId }),
    /** @param {string} text @param {{ html?: string, messageId?: string, intent?: string, confidence?: number }=} options */
    draft: (text, options) => fx({ type: 'draft', text, ...options }),
    /** @param {string} text @param {{ html?: string, messageId?: string, intent?: string, confidence?: number }=} options */
    reply: (text, options) => fx({ type: 'reply', text, ...options }),
    /** @param {string} to @param {string=} note @param {string=} messageId */
    forward: (to, note, messageId) => fx({ type: 'forward', to, note, messageId }),
    /** @param {string} title @param {string=} body @param {string=} messageId */
    notify: (title, body, messageId) => fx({ type: 'notify', title, body, messageId }),
    /** @param {string} subject @param {string} text @param {{ html?: string, address?: string }=} options */
    post: (subject, text, options) => fx({ type: 'post', subject, text, ...options }),
    /** @param {string} message */
    warn: (message) => fx({ type: 'warn', message }),
    /** @param {Card} card */
    card: (card) => fx({ type: 'card', card }),
  }
}

/** @param {unknown} value @returns {Effect[]} */
function effectsOf(value) {
  const list = Array.isArray(value) ? value.flat(2) : value ? [value] : []
  return list
    .filter(
      (e) => !!e && typeof e === 'object' && typeof e.type === 'string',
    )
    .slice(0, MAX_EFFECTS)
}

/**
 * Runs one event against an app module. `extension` is the edition's runtime
 * extension: it handles `edition` events and can add to `pb`.
 * @param {Record<string, unknown>} app
 * @param {AppEvent} event
 * @param {Host} host
 * @param {RuntimeExtension} [extension]
 * @returns {Promise<AppResult>}
 */
export async function handle(app, event, host, extension = {}) {
  /** @type {string[]} */
  const logs = []
  const module = /** @type {Record<string, unknown>} */ (app ?? {})
  const own = (/** @type {Record<string, string> | undefined} */ names) =>
    names ? Object.values(names).filter((name) => typeof module[name] === 'function') : []
  if (event.type === 'inspect')
    return {
      effects: [],
      logs,
      handlers: [...new Set([...own(HANDLERS), ...own(extension.handlers)])],
      manifest: JSON.parse(JSON.stringify(module.manifest ?? null)),
    }
  const name =
    event.type === 'edition'
      ? Object.hasOwn(extension.handlers ?? {}, event.name)
        ? extension.handlers?.[event.name]
        : undefined
      : HANDLERS[event.type]
  const handler = name ? module[name] : undefined
  if (typeof handler !== 'function') return { effects: [], logs }
  const pb = createPb(host, event, logs)
  try {
    extension.extend?.(pb, event)
    if (event.type === 'edition') {
      const value = await handler.call(module, event.input, pb)
      const { effects, output } = extension.result
        ? extension.result(value, event)
        : { effects: value, output: undefined }
      return { effects: effectsOf(effects), output, logs }
    }
    const subject =
      event.type === 'mail.received' ||
      event.type === 'mail.sent' ||
      event.type === 'panel'
        ? event.mail
        : event.type === 'mail.beforeSend'
          ? event.draft
          : event.type === 'command'
            ? event.command
            : undefined
    const out =
      event.type === 'schedule'
        ? await handler.call(module, pb)
        : await handler.call(module, subject, pb)
    return { effects: effectsOf(out), logs }
  } catch (error) {
    return {
      effects: [],
      logs,
      error: String(
        error instanceof Error ? error.message : error || 'Unknown error',
      ).slice(0, 500),
    }
  }
}
