import type { Store } from '@powerbox/storage'
import edition from '#edition'
import {
  effectiveMcpPolicy,
  type EffectiveMcpPolicy,
  type McpCapability,
} from '../mcp-permissions'
import { Problem, type Settings } from './access'
import {
  addressSql,
  assertReadAddress,
  assertSendAddress,
  assertWriteAddress,
  canReadAddress,
  canSendFromAddress,
  getWorkspaceSettings,
  type AccessScope,
} from './access-scope'
import { accountForAddress, transportFor } from './accounts'
import { act, afterWaking, assigneeOf, blockedAmong, isMuted } from './actions'
import {
  assertApiKeyAddress,
  assertApiKeyMessage,
  assertApiKeyMode,
  assertApiKeyRecipients,
  consumeApiKeySendQuota,
  type ApiKeyRecord,
} from './api-keys'
import { today } from './apps/config'
import { appsAvailable } from './apps/enabled'
import type { AppsRuntime } from './apps/runner'
import { appDraftTools, submitAppDraft, authoringGuide } from './apps/mcp'
import { searchKnowledge } from './apps/knowledge'
import type { AuditEntry } from './audit'
import { contacts } from './contacts'
import { loadContent, messageRow } from './content'
import {
  deleteDraft,
  getDraft,
  listDrafts,
  newDraft,
  recipients,
  saveDraft,
  saveUploadBytes,
  sendStoredDraft,
  unschedule,
} from './drafts'
import type { Actor } from './edition'
import { htmlToText } from './html'
import { listScheduled, scheduleDraft } from './schedule'
import { FOLDERS, searchMessages, type ListFolder } from './search'
import { recordSync } from './sync'
import { dispatchWebhookEvent } from './webhooks'

export const MCP_PROTOCOL_VERSION = '2025-03-26'

type ToolAnnotations = {
  readOnlyHint?: boolean
  destructiveHint?: boolean
  idempotentHint?: boolean
  openWorldHint?: boolean
}

type ToolDefinition = {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  annotations: ToolAnnotations
  requires?: McpCapability
  /** Special case: reply_message works with drafts when send is false, or send when true. */
  requiresAny?: readonly McpCapability[]
}

const TOOL_DEFS: readonly ToolDefinition[] = [
  ...appDraftTools,
  {
    name: 'get_context',
    description:
      'Inspect allowed mailboxes, effective MCP permissions, daily send quota, unread counts, and top labels.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'search_messages',
    description:
      'Search workspace conversations using Powerbox FTS5 full-text search and operators (from:, to:, subject:, has:attachment, is:unread|starred|muted, label:, assigned:, after:, before:, newer_than:, in:).',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Search terms or operators (e.g. from:stripe has:attachment)',
        },
        folder: {
          type: 'string',
          description:
            'Optional folder (inbox, starred, snoozed, sent, archive, quarantine, trash, all)',
        },
        address: {
          type: 'string',
          description: 'Optional mailbox address or @domain filter',
        },
        page: { type: 'number', description: '0-based page index (default 0)' },
        limit: { type: 'number', description: 'Max results from this page (default 20, max 40)' },
      },
      required: ['query'],
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'list_unread',
    description:
      'List unread inbox conversations accessible to the current credentials, including conversations that recently woke from snooze.',
    inputSchema: {
      type: 'object',
      properties: {
        address: { type: 'string', description: 'Optional mailbox address filter' },
        limit: { type: 'number', description: 'Max results (default 20, max 100)' },
      },
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'read_thread',
    description:
      'Read all messages in a conversation thread by threadId, with attachments metadata, labels, notes, snooze state, and optional quote stripping.',
    inputSchema: {
      type: 'object',
      properties: {
        threadId: { type: 'string', description: 'Conversation thread ID' },
        stripQuotes: {
          type: 'boolean',
          description: 'Strip trailing quoted reply history from plain-text bodies (default true)',
        },
        maxBodyChars: {
          type: 'number',
          description: 'Max characters per message body (default 16000, max 100000)',
        },
        includeTrash: {
          type: 'boolean',
          description: 'Include trashed messages in this thread (default false)',
        },
      },
      required: ['threadId'],
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'search_contacts',
    description: 'Search people and teammate addresses this mailbox writes with.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional name or email substring filter' },
        limit: { type: 'number', description: 'Max results (default 25, max 100)' },
      },
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'read_attachment',
    description:
      'Read an email attachment by messageId and index (or filename). Extracts text/CSV/JSON/HTML directly, converts PDF/Office files to Markdown when Workers AI is available, or returns image/base64 data.',
    inputSchema: {
      type: 'object',
      properties: {
        messageId: { type: 'string', description: 'Message ID owning the attachment' },
        index: { type: 'number', description: '0-based attachment index from read_thread' },
        filename: { type: 'string', description: 'Attachment filename (alternative to index)' },
        maxChars: { type: 'number', description: 'Max text characters to return (default 32000)' },
        asBase64: {
          type: 'boolean',
          description: 'Return base64/image content for binary or image attachments (up to 2 MB)',
        },
      },
      required: ['messageId'],
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    requires: 'attachments',
  },
  {
    name: 'extract_verification_code',
    description:
      'Extract the newest OTP verification code and/or magic sign-in link from recent inbox mail, optionally short-polling up to 20 seconds for newly arriving mail.',
    inputSchema: {
      type: 'object',
      properties: {
        senderContains: {
          type: 'string',
          description: 'Optional sender/domain filter (e.g. github.com)',
        },
        address: { type: 'string', description: 'Optional mailbox address filter' },
        afterTimestamp: {
          type: 'string',
          description: 'Only inspect messages received after this ISO timestamp or epoch ms',
        },
        includeLinks: {
          type: 'boolean',
          description: 'Also extract verification / magic sign-in URLs (default true)',
        },
        waitSeconds: {
          type: 'number',
          description: 'Optional short-poll duration in seconds (0–20) if no match is found yet',
        },
      },
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    requires: 'otp',
  },
  {
    name: 'list_drafts',
    description: 'List saved email drafts accessible within your address scope.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    requires: 'drafts',
  },
  {
    name: 'get_draft',
    description: 'Read a saved draft by its draftId.',
    inputSchema: {
      type: 'object',
      properties: { draftId: { type: 'string' } },
      required: ['draftId'],
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    requires: 'drafts',
  },
  {
    name: 'create_draft',
    description:
      'Create and save a draft for human review (supports cc, bcc, html, replyToMessageId, replyAll, and forwardMessageId).',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string' },
        to: { type: 'string' },
        cc: { type: 'string' },
        bcc: { type: 'string' },
        subject: { type: 'string' },
        body: { type: 'string' },
        html: { type: 'string' },
        replyToMessageId: { type: 'string' },
        replyAll: { type: 'boolean' },
        forwardMessageId: { type: 'string' },
      },
      required: ['from', 'to', 'subject', 'body'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    requires: 'drafts',
  },
  {
    name: 'update_draft',
    description: 'Update an existing saved draft by draftId (only supplied fields are changed).',
    inputSchema: {
      type: 'object',
      properties: {
        draftId: { type: 'string' },
        to: { type: 'string' },
        cc: { type: 'string' },
        bcc: { type: 'string' },
        subject: { type: 'string' },
        body: { type: 'string' },
        html: { type: 'string' },
      },
      required: ['draftId'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    requires: 'drafts',
  },
  {
    name: 'attach_to_draft',
    description:
      'Attach a file (UTF-8 text or base64 binary, up to 800 KB) to an existing saved draft.',
    inputSchema: {
      type: 'object',
      properties: {
        draftId: { type: 'string', description: 'Target draft ID' },
        filename: { type: 'string', description: 'Attachment filename (e.g. report.csv)' },
        content: { type: 'string', description: 'File contents as UTF-8 text or base64 string' },
        encoding: {
          type: 'string',
          enum: ['utf8', 'base64'],
          description: 'Encoding of content (default utf8)',
        },
        mimeType: {
          type: 'string',
          description: 'Optional MIME type (e.g. text/csv, application/pdf)',
        },
      },
      required: ['draftId', 'filename', 'content'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    requires: 'drafts',
  },
  {
    name: 'delete_draft',
    description: 'Delete a saved draft by draftId (requires destructive MCP permission).',
    inputSchema: {
      type: 'object',
      properties: { draftId: { type: 'string' } },
      required: ['draftId'],
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    requires: 'destructive',
  },
  {
    name: 'reply_message',
    description:
      'Reply to an existing message (honors Reply-To and optional replyAll; saves a draft unless send=true with send permission; supports sendAt, idempotencyKey, and dryRun).',
    inputSchema: {
      type: 'object',
      properties: {
        messageId: { type: 'string' },
        body: { type: 'string' },
        html: { type: 'string' },
        replyAll: { type: 'boolean' },
        cc: { type: 'string' },
        bcc: { type: 'string' },
        send: { type: 'boolean', description: 'If true, send or schedule immediately' },
        sendAt: {
          type: 'string',
          description: 'Optional ISO 8601 time with offset when send=true',
        },
        idempotencyKey: { type: 'string', description: 'Optional deduplication key for retries' },
        dryRun: { type: 'boolean', description: 'Validate and preview without sending' },
      },
      required: ['messageId', 'body'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    requiresAny: ['drafts', 'send'],
  },
  {
    name: 'send_email',
    description:
      'Send an email now or schedule it with sendAt (enforces address scope, recipient allowlist, daily quota, idempotencyKey, and optional dryRun preview).',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string' },
        to: { type: 'string' },
        cc: { type: 'string' },
        bcc: { type: 'string' },
        subject: { type: 'string' },
        body: { type: 'string' },
        html: { type: 'string' },
        sendAt: {
          type: 'string',
          description: 'Optional ISO 8601 time with an offset, within a year',
        },
        idempotencyKey: { type: 'string', description: 'Optional deduplication key for retries' },
        dryRun: { type: 'boolean', description: 'Validate and preview without sending' },
      },
      required: ['from', 'to', 'subject', 'body'],
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    requires: 'send',
  },
  {
    name: 'send_draft',
    description:
      'Send or schedule an existing saved draft by draftId (requires send permission; supports sendAt, idempotencyKey, and dryRun).',
    inputSchema: {
      type: 'object',
      properties: {
        draftId: { type: 'string' },
        sendAt: {
          type: 'string',
          description: 'Optional ISO 8601 time with offset to schedule instead of sending now',
        },
        idempotencyKey: { type: 'string', description: 'Optional deduplication key for retries' },
        dryRun: { type: 'boolean', description: 'Validate and preview without sending' },
      },
      required: ['draftId'],
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    requires: 'send',
  },
  {
    name: 'list_scheduled',
    description: 'List emails scheduled to be sent later.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'cancel_scheduled',
    description: 'Cancel a scheduled email by its id. It stays as a draft.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    requires: 'send',
  },
  {
    name: 'act_threads',
    description:
      'Run a triage or organization action on 1–50 conversation threads (archive, inbox, read, unread, star, unstar, label, unlabel, snooze, unsnooze, mute, unmute, assign, unassign; plus trash, restore, spam, notspam when destructive actions are enabled).',
    inputSchema: {
      type: 'object',
      properties: {
        threadIds: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: 50,
          description: 'Conversation thread IDs to act on',
        },
        action: {
          type: 'string',
          enum: [
            'archive',
            'inbox',
            'read',
            'unread',
            'star',
            'unstar',
            'label',
            'unlabel',
            'snooze',
            'unsnooze',
            'mute',
            'unmute',
            'assign',
            'unassign',
            'trash',
            'restore',
            'spam',
            'notspam',
          ],
        },
        label: { type: 'string', description: 'Required for label / unlabel' },
        until: {
          type: 'string',
          description: 'ISO 8601 time with offset (or epoch ms) for snooze',
        },
        assignee: { type: 'string', description: 'Teammate email for assign' },
        dryRun: { type: 'boolean', description: 'Preview how many threads would change' },
      },
      required: ['threadIds', 'action'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    requires: 'triage',
  },
  {
    name: 'label_or_archive',
    description: 'Archive a thread, change read state, or add/remove a label.',
    inputSchema: {
      type: 'object',
      properties: {
        threadId: { type: 'string' },
        action: {
          type: 'string',
          enum: ['archive', 'inbox', 'read', 'unread', 'label', 'unlabel'],
        },
        label: { type: 'string' },
      },
      required: ['threadId', 'action'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    requires: 'triage',
  },
  {
    name: 'search_knowledge',
    description:
      'Search indexed workspace Powerapp knowledge bases (docs, FAQs, policies) to ground email replies.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query' },
        appId: { type: 'string', description: 'Optional Powerapp ID to search within' },
        limit: { type: 'number', description: 'Max chunks to return (default 6, max 20)' },
      },
      required: ['query'],
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    requires: 'knowledge',
  },
] as const

export const MCP_TOOLS = TOOL_DEFS.map(
  ({ requires: _r, requiresAny: _ra, ...pub }) => pub,
)

const DESTRUCTIVE_THREAD_ACTIONS = new Set([
  'trash',
  'restore',
  'spam',
  'notspam',
])

function toolVisible(def: ToolDefinition, policy: EffectiveMcpPolicy): boolean {
  if (!policy.enabled) return false
  if (def.requires && !policy.capabilities[def.requires]) return false
  if (def.requiresAny && !def.requiresAny.some((cap) => policy.capabilities[cap]))
    return false
  return true
}

function visibleTools(policy: EffectiveMcpPolicy) {
  return TOOL_DEFS.filter((def) => toolVisible(def, policy)).map(
    ({ requires: _r, requiresAny: _ra, ...pub }) => {
      if (pub.name === 'act_threads' && !policy.capabilities.destructive) {
        const props = pub.inputSchema.properties as Record<string, Record<string, unknown>>
        return {
          ...pub,
          inputSchema: {
            ...pub.inputSchema,
            properties: {
              ...props,
              action: {
                type: 'string',
                enum: (props.action.enum as string[]).filter(
                  (a) => !DESTRUCTIVE_THREAD_ACTIONS.has(a),
                ),
              },
            },
          },
        }
      }
      return pub
    },
  )
}

function assertCapability(
  policy: EffectiveMcpPolicy,
  cap: McpCapability,
  actionLabel: string,
) {
  if (!policy.enabled) {
    throw new Problem(403, 'The MCP server is disabled in workspace settings.')
  }
  if (!policy.capabilities[cap]) {
    throw new Problem(
      403,
      `MCP capability "${cap}" is disabled for this workspace or API key (cannot ${actionLabel}).`,
    )
  }
}

export function extractOtpCode(text: string): string | null {
  const labeled = text.match(
    /(?:code|otp|passcode|pin|verification|verify|token)[^0-9A-Za-z]{0,24}\b([0-9]{4,8}|[A-Z0-9]{4}-[A-Z0-9]{4})\b/i,
  )
  if (labeled?.[1]) return labeled[1]
  const standalone = text.match(/\b([0-9]{6})\b/)
  return standalone?.[1] ?? null
}

const VERIFY_LINK_RE =
  /https?:\/\/[^\s<>"')\]}]+/gi
const VERIFY_LINK_HINT =
  /(?:verify|confirm|magic|login|signin|sign-in|auth|callback|activate|reset|token|code|sso)/i

export function extractVerificationLinks(text: string): string[] {
  const urls = text.match(VERIFY_LINK_RE) ?? []
  const cleaned: string[] = []
  const seen = new Set<string>()
  for (const raw of urls) {
    const url = raw.replace(/[.,;!?]+$/, '')
    if (seen.has(url)) continue
    if (!VERIFY_LINK_HINT.test(url)) continue
    seen.add(url)
    cleaned.push(url)
    if (cleaned.length >= 5) break
  }
  return cleaned
}

/** Strips trailing quoted reply history from plain-text email bodies while preserving inline answers. */
export function stripQuotedReply(body: string, subject = ''): string {
  if (/^\s*(?:fwd?|wg)\s*:/i.test(subject)) return body
  const lines = body.replace(/\r\n/g, '\n').split('\n')
  const markers = [
    /^On .+ wrote:\s*$/,
    /^-{2,}\s*Original Message\s*-{2,}\s*$/i,
    /^From:\s.+\n?$/i,
    /^_{5,}\s*$/,
  ]
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!.trim()
    if (!line) continue
    if (markers.some((re) => re.test(line))) {
      // Only cut when there's meaningful text before the quote marker.
      const before = lines.slice(0, i).join('\n').trim()
      if (before.length > 0) return before
    }
    if (line.startsWith('>')) {
      const rest = lines.slice(i)
      const allQuoted = rest.every(
        (l) => !l.trim() || l.trim().startsWith('>'),
      )
      if (allQuoted) {
        const before = lines.slice(0, i).join('\n').trim()
        if (before.length > 0) return before
      }
    }
  }
  return body.trim()
}

/** A time with an offset. Without one it could mean any time zone. */
function parseIsoWithOffset(value: unknown, field = 'sendAt') {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value)
  const text = String(value).trim()
  if (/^\d{10,15}$/.test(text)) return Number(text)
  const at = Date.parse(text)
  if (!/T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(text) || !Number.isFinite(at))
    throw new Problem(
      400,
      `${field} must be an ISO 8601 time with an offset, like 2027-01-04T09:00:00+01:00.`,
    )
  return at
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\n/g, '<br>')
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

function addressScopeClause(
  key: ApiKeyRecord | undefined,
  accessScope: AccessScope | undefined,
  requested?: string,
  column = 'address',
): { sql: string; params: string[] } {
  if (requested) {
    assertApiKeyAddress(key, requested)
    if (accessScope && !accessScope.unrestricted)
      assertReadAddress(accessScope, requested, 403)
    return {
      sql: `AND lower(${column}) = ?`,
      params: [requested.trim().toLowerCase()],
    }
  }
  if (accessScope) {
    const clause = addressSql(accessScope, column)
    return clause ? { sql: `AND ${clause.sql}`, params: clause.args } : { sql: '', params: [] }
  }
  if (!key?.addresses?.length) return { sql: '', params: [] }
  const placeholders = key.addresses.map(() => '?').join(',')
  return {
    sql: `AND lower(${column}) IN (${placeholders})`,
    params: [...key.addresses],
  }
}

async function withMcpIdempotency(
  db: Store,
  actor: Actor,
  rawKey: unknown,
  run: () => Promise<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const trimmed = typeof rawKey === 'string' ? rawKey.trim() : ''
  const key = trimmed && trimmed.length <= 120 ? `mcp:${trimmed}` : null
  if (key) {
    const [existing] = await db.all<{ response: string }>(
      'SELECT response FROM idempotency_keys WHERE key=? AND actor=?',
      key,
      actor.email,
    )
    if (existing) {
      return {
        ...(JSON.parse(existing.response) as Record<string, unknown>),
        idempotencyReplayed: true,
      }
    }
  }
  const output = await run()
  if (key) {
    await db.run(
      'INSERT INTO idempotency_keys(key, actor, status, response, created_at) VALUES (?,?,?,?,?) ON CONFLICT(key) DO NOTHING',
      key,
      actor.email,
      200,
      JSON.stringify(output),
      Date.now(),
    )
  }
  return output
}

function parseMetaInfo(raw: string | null) {
  if (!raw) return { to: undefined, cc: undefined, files: undefined, auth: undefined }
  try {
    const m = JSON.parse(raw) as {
      to?: string[]
      cc?: string[]
      attachments?: { name: string; type: string; size: number }[]
      auth?: Record<string, unknown>
    }
    return {
      to: m.to,
      cc: m.cc,
      files: m.attachments,
      auth: m.auth,
    }
  } catch {
    return { to: undefined, cc: undefined, files: undefined, auth: undefined }
  }
}

const MCP_PROMPTS = [
  {
    name: 'daily_briefing',
    description:
      'Summarize unread inbox mail and recently returned snoozed conversations, grouped by priority.',
    arguments: [
      {
        name: 'address',
        description: 'Optional mailbox address to focus on',
        required: false,
      },
    ],
  },
  {
    name: 'triage_inbox',
    description:
      'Review unread inbox conversations and recommend archive, label, snooze, or reply actions.',
    arguments: [
      {
        name: 'address',
        description: 'Optional mailbox address to triage',
        required: false,
      },
    ],
  },
  {
    name: 'draft_reply',
    description:
      'Read a conversation thread (and relevant workspace knowledge if available) and save a reply draft for human review.',
    arguments: [
      {
        name: 'threadId',
        description: 'Conversation thread ID to reply to',
        required: true,
      },
      {
        name: 'instructions',
        description: 'Optional guidance for tone or points to include',
        required: false,
      },
    ],
  },
  {
    name: 'follow_up_waiting',
    description:
      'Find sent conversations that have not received a reply recently and suggest follow-up drafts.',
    arguments: [
      {
        name: 'days',
        description: 'Minimum days since last message (default 3)',
        required: false,
      },
    ],
  },
] as const

type JsonRpcRequest = {
  jsonrpc?: string
  id?: string | number | null
  method?: string
  params?: Record<string, unknown>
}

export type McpContext = {
  appRuntime?: () => AppsRuntime
  env: Settings
  db: Store
  actor: Actor
  apiKey?: ApiKeyRecord
  accessScope?: AccessScope
  /** Adds to the audit log as whoever is calling. */
  log: (entry: AuditEntry) => Promise<void>
}

type ToolOutput = {
  data: Record<string, unknown>
  image?: { data: string; mimeType: string }
}

export async function handleMcpRpc(
  rpc: JsonRpcRequest,
  ctx: McpContext,
): Promise<Record<string, unknown>> {
  const id = rpc.id ?? null
  const [workspaceSettings, available] = await Promise.all([
    getWorkspaceSettings(ctx.db),
    appsAvailable(ctx.env),
  ])
  const appsOn = available && workspaceSettings.powerappsEnabled &&
    ctx.accessScope?.unrestricted !== false && !ctx.apiKey?.addresses?.length
  const policy = effectiveMcpPolicy(workspaceSettings.mcp, {
    apiKey: ctx.apiKey,
    actorCanSend: ctx.actor.send,
    appsEnabled: appsOn,
    canBuildApps: !!ctx.appRuntime,
  })

  if (rpc.method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {
          tools: {},
          resources: { subscribe: true },
          prompts: {},
        },
        serverInfo: { name: 'powerbox-mcp', version: '0.3.0' },
      },
    }
  }

  if (rpc.method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} }
  }

  if (rpc.method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: { tools: visibleTools(policy) },
    }
  }

  if (rpc.method === 'resources/list') {
    if (!policy.enabled) {
      return { jsonrpc: '2.0', id, result: { resources: [] } }
    }
    const resources = [
      {
        uri: 'powerbox://context',
        name: 'Workspace & Mailbox Context',
        description: 'Allowed mailboxes, MCP permissions, quotas, counts, and labels.',
        mimeType: 'application/json',
      },
      {
        uri: 'powerbox://inbox/unread',
        name: 'Unread Inbox',
        description: 'Current unread inbox conversations.',
        mimeType: 'application/json',
      },
      ...(policy.capabilities.drafts
        ? [
            {
              uri: 'powerbox://drafts',
              name: 'Saved Drafts',
              description: 'Drafts accessible within your address scope.',
              mimeType: 'application/json',
            },
          ]
        : []),
      {
        uri: 'powerbox://scheduled',
        name: 'Scheduled Emails',
        description: 'Emails scheduled to send later.',
        mimeType: 'application/json',
      },
    ]
    return { jsonrpc: '2.0', id, result: { resources } }
  }

  if (rpc.method === 'resources/templates/list') {
    if (!policy.enabled) {
      return { jsonrpc: '2.0', id, result: { resourceTemplates: [] } }
    }
    const resourceTemplates = [
      {
        uriTemplate: 'powerbox://threads/{threadId}',
        name: 'Conversation Thread',
        description: 'Read all messages in a conversation thread.',
        mimeType: 'application/json',
      },
      ...(policy.capabilities.drafts
        ? [
            {
              uriTemplate: 'powerbox://drafts/{draftId}',
              name: 'Saved Draft',
              description: 'Read a specific saved draft.',
              mimeType: 'application/json',
            },
          ]
        : []),
    ]
    return { jsonrpc: '2.0', id, result: { resourceTemplates } }
  }

  if (rpc.method === 'resources/read') {
    const uri = String(rpc.params?.uri ?? '').trim()
    try {
      if (!policy.enabled)
        throw new Problem(403, 'The MCP server is disabled in workspace settings.')
      const data = await readMcpResource(uri, ctx, policy, appsOn)
      await ctx.log({ category: 'api', action: 'mcp:resource', target: uri })
      return {
        jsonrpc: '2.0',
        id,
        result: {
          contents: [
            {
              uri,
              mimeType: 'application/json',
              text: JSON.stringify(data, null, 2),
            },
          ],
        },
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const status = err instanceof Problem && err.status === 403 ? 'denied' : 'error'
      await ctx.log({
        category: 'api',
        action: 'mcp:resource',
        target: uri,
        status,
        detail: message,
      })
      return {
        jsonrpc: '2.0',
        id,
        error: { code: err instanceof Problem && err.status === 404 ? -32002 : -32000, message },
      }
    }
  }

  if (rpc.method === 'resources/subscribe' || rpc.method === 'resources/unsubscribe') {
    if (!policy.enabled) {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32000, message: 'The MCP server is disabled in workspace settings.' },
      }
    }
    return { jsonrpc: '2.0', id, result: {} }
  }

  if (rpc.method === 'prompts/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: { prompts: policy.enabled ? MCP_PROMPTS : [] },
    }
  }

  if (rpc.method === 'prompts/get') {
    if (!policy.enabled) {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32000, message: 'The MCP server is disabled in workspace settings.' },
      }
    }
    const promptName = String(rpc.params?.name ?? '')
    const promptArgs = (rpc.params?.arguments ?? {}) as Record<string, string | undefined>
    const prompt = buildPrompt(promptName, promptArgs, policy)
    if (!prompt) {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32602, message: `Unknown prompt: ${promptName}` },
      }
    }
    return { jsonrpc: '2.0', id, result: prompt }
  }

  if (rpc.method !== 'tools/call') {
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${String(rpc.method)}` },
    }
  }

  const name = String(rpc.params?.name ?? '')
  const args = (rpc.params?.arguments ?? {}) as Record<string, unknown>

  try {
    if (!policy.enabled) {
      throw new Problem(403, 'The MCP server is disabled in workspace settings.')
    }
    const result = await executeMcpTool(name, args, ctx, policy, appsOn)
    await ctx.log({
      category: 'api',
      action: `mcp:${name}`,
      target: String(
        (name === 'powerapps_create_draft' ? result.data.buildId : undefined) ??
        args.threadId ??
          (Array.isArray(args.threadIds) ? args.threadIds.join(',').slice(0, 120) : '') ??
          args.draftId ??
          args.messageId ??
          args.to ??
          args.query ??
          '',
      ),
    })
    const content: Record<string, unknown>[] = [
      { type: 'text', text: JSON.stringify(result.data, null, 2) },
    ]
    if (result.image) {
      content.push({
        type: 'image',
        data: result.image.data,
        mimeType: result.image.mimeType,
      })
    }
    return {
      jsonrpc: '2.0',
      id,
      result: {
        content,
        structuredContent: result.data,
      },
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    const status = err instanceof Problem && err.status === 403 ? 'denied' : 'error'
    await ctx.log({
      category: 'api',
      action: `mcp:${name}`,
      target: String(args.threadId ?? args.draftId ?? args.messageId ?? args.to ?? ''),
      status,
      detail: name === 'powerapps_create_draft' ? 'App submission rejected' : message,
    })
    return {
      jsonrpc: '2.0',
      id,
      result: {
        isError: true,
        content: [{ type: 'text', text: message }],
      },
    }
  }
}

function buildPrompt(
  name: string,
  args: Record<string, string | undefined>,
  policy: EffectiveMcpPolicy,
) {
  const addrHint = args.address ? ` Focus on mailbox ${args.address}.` : ''
  if (name === 'daily_briefing') {
    return {
      description: 'Daily inbox briefing',
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text:
              `Call get_context and list_unread.${addrHint} Group unread conversations into: ` +
              '1) Urgent / needs reply, 2) Returned from snooze (wokeAt set), 3) FYI / newsletters. ' +
              'Summarize each item in one concise line with sender and threadId.',
          },
        },
      ],
    }
  }
  if (name === 'triage_inbox') {
    const actionNote = policy.capabilities.triage
      ? 'Present your triage plan first; only call act_threads after confirming or when clearly safe.'
      : 'This key is read-only; present a triage checklist the human can apply.'
    return {
      description: 'Triage unread inbox conversations',
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Call get_context and list_unread.${addrHint} For each unread conversation, classify whether to archive, label, snooze, or reply. ${actionNote}`,
          },
        },
      ],
    }
  }
  if (name === 'draft_reply') {
    const threadId = args.threadId?.trim() || '<threadId>'
    const extra = args.instructions ? ` Guidance: ${args.instructions}` : ''
    const knowledgeStep = policy.capabilities.knowledge
      ? ' If company policies or product details are needed, call search_knowledge first.'
      : ''
    return {
      description: 'Draft a reply for a conversation thread',
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text:
              `Call read_thread for threadId "${threadId}".${knowledgeStep} ` +
              `Then save a clear, concise reply draft via reply_message (with send: false) for human review.${extra}`,
          },
        },
      ],
    }
  }
  if (name === 'follow_up_waiting') {
    const days = Math.max(1, Math.min(90, Number(args.days ?? 3) || 3))
    return {
      description: 'Find sent threads awaiting reply',
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text:
              `Call search_messages with folder="sent" and query="older_than:${days}d". ` +
              'Inspect recent threads via read_thread to identify conversations where our sent message was the last message and warrants a follow-up.',
          },
        },
      ],
    }
  }
  return null
}

async function readMcpResource(
  uri: string,
  ctx: McpContext,
  policy: EffectiveMcpPolicy,
  appsOn: boolean,
): Promise<Record<string, unknown>> {
  if (uri === 'powerbox://context') {
    return (await executeMcpTool('get_context', {}, ctx, policy, appsOn)).data
  }
  if (uri === 'powerbox://inbox/unread') {
    return (await executeMcpTool('list_unread', { limit: 30 }, ctx, policy, appsOn)).data
  }
  if (uri === 'powerbox://drafts') {
    return (await executeMcpTool('list_drafts', {}, ctx, policy, appsOn)).data
  }
  if (uri === 'powerbox://scheduled') {
    return (await executeMcpTool('list_scheduled', {}, ctx, policy, appsOn)).data
  }
  if (uri.startsWith('powerbox://threads/')) {
    const threadId = decodeURIComponent(uri.slice('powerbox://threads/'.length))
    return (await executeMcpTool('read_thread', { threadId }, ctx, policy, appsOn)).data
  }
  if (uri.startsWith('powerbox://drafts/')) {
    const draftId = decodeURIComponent(uri.slice('powerbox://drafts/'.length))
    return (await executeMcpTool('get_draft', { draftId }, ctx, policy, appsOn)).data
  }
  throw new Problem(404, `Unknown MCP resource: ${uri}`)
}

async function executeMcpTool(
  name: string,
  args: Record<string, unknown>,
  ctx: McpContext,
  policy: EffectiveMcpPolicy,
  appsOn: boolean,
): Promise<ToolOutput> {
  const { env, db, actor, apiKey, accessScope } = ctx

  if (name === 'powerapps_guide' || name === 'powerapps_create_draft') {
    assertCapability(policy, 'appDrafts', 'propose Powerapps')
    if (!ctx.appRuntime) throw new Problem(403, 'App authoring is unavailable.')
    if (name === 'powerapps_guide') return { data: authoringGuide() }
    return { data: await submitAppDraft(ctx.appRuntime(), args) }
  }

  if (name === 'get_context') {
    assertApiKeyMode(apiKey, 'read')
    const scope = addressScopeClause(apiKey, accessScope, undefined, 'address')
    const msgScope = addressScopeClause(apiKey, accessScope, undefined, 'm.address')
    const [allAddresses, countsRow, labelRows, usageRow, scopedDrafts, scopedScheduled] = await Promise.all([
      db.all<{ address: string; display_name: string | null; kind?: string }>(
        `SELECT address, display_name, kind FROM addresses WHERE active=1 ${scope.sql} ORDER BY address`,
        ...scope.params,
      ),
      afterWaking(db, async () => {
        const [row] = await db.all<{
          unreadInbox: number
          snoozed: number
          quarantine: number
        }>(
          `SELECT
            (SELECT count(DISTINCT thread_id) FROM messages WHERE folder='inbox' AND unread=1 ${scope.sql}) unreadInbox,
            (SELECT count(DISTINCT thread_id) FROM messages WHERE folder='snoozed' ${scope.sql}) snoozed,
            (SELECT count(DISTINCT thread_id) FROM messages WHERE folder='quarantine' AND unread=1 ${scope.sql}) quarantine`,
          ...scope.params,
          ...scope.params,
          ...scope.params,
        )
        return row
      }),
      db.all<{ label: string }>(
        `SELECT l.label FROM message_labels l JOIN messages m ON m.id=l.message_id
         WHERE 1=1 ${msgScope.sql}
         GROUP BY l.label COLLATE NOCASE ORDER BY count(*) DESC, l.label LIMIT 50`,
        ...msgScope.params,
      ),
      apiKey && apiKey.maxSendsPerDay !== null
        ? db.all<{ sends: number }>(
            'SELECT sends FROM api_key_usage WHERE key_id=? AND day=?',
            apiKey.id,
            today(),
          )
        : Promise.resolve([]),
      policy.capabilities.drafts ? listDrafts(db, actor.email) : Promise.resolve([]),
      listScheduled(db, actor.email),
    ])
    const inScope = (addr: string) =>
      (!accessScope || accessScope.unrestricted || !addr || canReadAddress(accessScope, addr)) &&
      (!apiKey?.addresses?.length || !addr || apiKey.addresses.includes(addr.toLowerCase()))
    const usedToday = usageRow[0]?.sends ?? 0
    return {
      data: {
        actor: actor.email,
        mode: apiKey?.mode ?? (actor.send ? 'send-guarded' : 'draft-only'),
        permissions: policy.capabilities,
        recipientAllowlist: apiKey?.recipientAllowlist ?? null,
        dailySendQuota:
          apiKey?.maxSendsPerDay != null
            ? {
                used: usedToday,
                limit: apiKey.maxSendsPerDay,
                remaining: Math.max(0, apiKey.maxSendsPerDay - usedToday),
              }
            : null,
        mailboxes: allAddresses.map((a) => ({
          address: a.address,
          displayName: a.display_name,
          kind: a.kind ?? 'shared',
          canSend:
            policy.capabilities.send &&
            (!accessScope || canSendFromAddress(accessScope, actor, a.address)),
        })),
        counts: {
          ...countsRow,
          drafts: scopedDrafts.filter((d) => inScope(d.from)).length,
          scheduled: scopedScheduled.filter((d) => inScope(d.from)).length,
        },
        labels: labelRows.map((r) => r.label),
        team: !!edition.member,
        apps: appsOn,
      },
    }
  }

  if (name === 'list_unread') {
    assertApiKeyMode(apiKey, 'read')
    const limit = Math.max(1, Math.min(100, Number(args.limit ?? 20) || 20))
    const scope = addressScopeClause(
      apiKey,
      accessScope,
      args.address ? String(args.address) : undefined,
    )
    const rows = await afterWaking(db, () =>
      db.all<{
        id: string
        thread_id: string
        address: string
        sender: string
        sender_name: string | null
        subject: string
        body: string
        created_at: number
        woke_at: number | null
        starred: number
        attachments: string
      }>(
        `SELECT id, thread_id, address, sender, sender_name, subject, substr(body,1,180) body,
                created_at, woke_at, starred, attachments
         FROM messages
         WHERE folder='inbox' AND unread=1 ${scope.sql}
         ORDER BY coalesce(woke_at, created_at) DESC LIMIT ?`,
        ...scope.params,
        limit,
      ),
    )
    return {
      data: {
        items: rows.map((r) => {
          let files = 0
          try {
            files = (JSON.parse(r.attachments || '[]') as unknown[]).length
          } catch {}
          return {
            id: r.id,
            thread_id: r.thread_id,
            threadId: r.thread_id,
            address: r.address,
            sender: r.sender,
            sender_name: r.sender_name,
            subject: r.subject,
            snippet: r.body.replace(/\s+/g, ' ').trim(),
            created_at: r.created_at,
            wokeAt: r.woke_at,
            starred: !!r.starred,
            attachmentsCount: files,
          }
        }),
      },
    }
  }

  if (name === 'search_messages') {
    assertApiKeyMode(apiKey, 'read')
    const q = String(args.query ?? '').trim()
    if (!q) throw new Problem(400, 'query is required.')
    const limit = Math.max(1, Math.min(40, Number(args.limit ?? 20) || 20))
    const page = Math.max(0, Math.floor(Number(args.page ?? 0) || 0))
    const requestedFolder = args.folder ? String(args.folder).trim().toLowerCase() : 'inbox'
    const folder: ListFolder = (FOLDERS as readonly string[]).includes(requestedFolder)
      ? (requestedFolder as ListFolder)
      : 'inbox'
    const effectiveQuery =
      requestedFolder === 'all' && !/\bin:/i.test(q) ? `${q} in:all` : q
    const scopeArg = args.address ? String(args.address).trim().toLowerCase() : ''
    if (scopeArg && !scopeArg.startsWith('@')) {
      assertApiKeyAddress(apiKey, scopeArg)
      if (accessScope && !accessScope.unrestricted)
        assertReadAddress(accessScope, scopeArg, 403)
    }
    const effectiveScope =
      accessScope ??
      (apiKey?.addresses?.length
        ? {
            unrestricted: false,
            read: new Set(apiKey.addresses),
            write: new Set(apiKey.mode === 'read-only' ? [] : apiKey.addresses),
            send: new Set(apiKey.mode === 'send-guarded' ? apiKey.addresses : []),
            primary: null,
            workspaceWide: false,
            wildcards: { all: false, domains: new Set<string>() },
          }
        : undefined)
    const result = await afterWaking(db, () =>
      searchMessages(db, {
        folder,
        query: effectiveQuery,
        page,
        scope: scopeArg,
        actorEmail: actor.email,
        includeApps: false,
        accessScope: effectiveScope,
      }),
    )
    const items = result.items.slice(0, limit)
    return {
      data: {
        folder: result.folder,
        page,
        hasMore: result.more || result.items.length > limit,
        items: items.map((r) => ({
          id: r.id,
          threadId: r.thread_id,
          address: r.address,
          folder: r.folder,
          sender: r.sender,
          senderName: r.sender_name,
          subject: r.subject,
          snippet: r.body.replace(/\s+/g, ' ').trim().slice(0, 180),
          unread: !!r.unread,
          starred: !!r.starred,
          count: r.count,
          people: r.people,
          attachmentsCount: r.files,
          labels: r.labels,
          muted: r.muted,
          assignee: r.assignee,
          snoozedUntil: r.snoozed_until,
          wokeAt: r.woke_at,
          createdAt: r.created_at,
        })),
      },
    }
  }

  if (name === 'read_thread') {
    assertApiKeyMode(apiKey, 'read')
    const threadId = String(args.threadId ?? '').trim()
    if (!threadId) throw new Problem(400, 'threadId is required.')
    const stripQuotes = args.stripQuotes !== false
    const maxBodyChars = Math.max(
      500,
      Math.min(100_000, Number(args.maxBodyChars ?? 16_000) || 16_000),
    )
    const includeTrash = Boolean(args.includeTrash)
    const scope = addressScopeClause(apiKey, accessScope, undefined, 'm.address')
    const trashFilter = includeTrash ? '' : "AND m.folder <> 'trash'"
    const [rows, muted, assignee] = await Promise.all([
      db.all<{
        id: string
        thread_id: string
        address: string
        folder: string
        sender: string
        sender_name: string | null
        recipient: string
        subject: string
        body: string
        created_at: number
        unread: number
        starred: number
        attachments: string
        meta: string | null
        raw_key: string | null
        snoozed_until: number | null
        woke_at: number | null
        labels: string
      }>(
        `SELECT m.id, m.thread_id, m.address, m.folder, m.sender, m.sender_name, m.recipient,
                m.subject, m.body, m.created_at, m.unread, m.starred, m.attachments, m.meta,
                m.raw_key, m.snoozed_until, m.woke_at,
                (SELECT json_group_array(label) FROM message_labels l WHERE l.message_id=m.id) labels
         FROM messages m
         WHERE m.thread_id = ? ${trashFilter} ${scope.sql}
         ORDER BY m.created_at ASC, m.id ASC`,
        threadId,
        ...scope.params,
      ),
      isMuted(db, threadId),
      assigneeOf(db, threadId),
    ])
    if (!rows.length)
      throw new Problem(404, 'Thread not found or outside key address scope.')
    const ids = rows.map((r) => r.id)
    const senders = [
      ...new Set(rows.filter((r) => r.raw_key !== null).map((r) => r.sender.toLowerCase())),
    ]
    const [notes, blocked] = await Promise.all([
      appsOn ? db.all<{
        message_id: string
        app_id: string
        tone: string
        title: string
        body: string | null
      }>(
        `SELECT message_id, app_id, tone, title, body FROM message_notes
         WHERE message_id IN (${ids.map(() => '?').join(',')}) ORDER BY id`,
        ...ids,
      ) : [],
      blockedAmong(db, senders, rows[0]?.address),
    ])
    return {
      data: {
        threadId,
        muted,
        assignee,
        messages: rows.map((r) => {
          const outgoing = r.raw_key === null
          const parsedLabels = (
            JSON.parse(r.labels || '[]') as (string | null)[]
          ).filter((l): l is string => !!l)
          const meta = parseMetaInfo(r.meta)
          let names: string[] = []
          try {
            names = JSON.parse(r.attachments || '[]') as string[]
          } catch {}
          const attachments = names.map((filename, index) => {
            const info = meta.files?.[index]
            return {
              index,
              name: filename,
              type: info?.name === filename ? info.type : undefined,
              size: info?.name === filename ? info.size : undefined,
            }
          })
          const cleaned = stripQuotes ? stripQuotedReply(r.body, r.subject) : r.body
          const truncated = cleaned.length > maxBodyChars
          const body = truncated
            ? cleaned.slice(0, maxBodyChars) + '\n…[truncated]'
            : cleaned
          return {
            id: r.id,
            thread_id: r.thread_id,
            address: r.address,
            folder: r.folder,
            sender: r.sender,
            sender_name: r.sender_name,
            recipient: r.recipient,
            to: meta.to,
            cc: meta.cc,
            subject: r.subject,
            body,
            truncated,
            created_at: r.created_at,
            unread: !!r.unread,
            starred: !!r.starred,
            outgoing,
            blocked: !outgoing && blocked.has(r.sender.toLowerCase()),
            quarantined: r.folder === 'quarantine',
            labels: parsedLabels,
            attachments,
            snoozedUntil: r.snoozed_until,
            wokeAt: r.woke_at,
            notes: notes
              .filter((n) => n.message_id === r.id)
              .map((n) => ({
                app: n.app_id,
                tone: n.tone,
                title: n.title,
                body: n.body,
              })),
          }
        }),
      },
    }
  }

  if (name === 'search_contacts') {
    assertApiKeyMode(apiKey, 'read')
    const q = String(args.query ?? '').trim().toLowerCase()
    const limit = Math.max(1, Math.min(100, Number(args.limit ?? 25) || 25))
    const all = await contacts(db, accessScope)
    const filtered = q
      ? all.filter(
          (c) =>
            c.email.toLowerCase().includes(q) ||
            (c.name?.toLowerCase().includes(q) ?? false),
        )
      : all
    return { data: { items: filtered.slice(0, limit) } }
  }

  if (name === 'read_attachment') {
    assertApiKeyMode(apiKey, 'read')
    assertCapability(policy, 'attachments', 'read attachments')
    const messageId = String(args.messageId ?? '').trim()
    if (!messageId) throw new Problem(400, 'messageId is required.')
    const row = await messageRow(db, messageId, actor.email)
    assertApiKeyAddress(apiKey, row.address)
    if (accessScope && !accessScope.unrestricted)
      assertReadAddress(accessScope, row.address, 404)
    const content = await loadContent(env, row)
    const attachments = content.parts.filter((p) => !p.inline)
    const filename = args.filename ? String(args.filename).trim().toLowerCase() : ''
    const idx =
      filename
        ? attachments.findIndex((p) => p.name.toLowerCase() === filename)
        : Number(args.index ?? 0)
    const part = Number.isInteger(idx) && idx >= 0 ? attachments[idx] : undefined
    if (!part) throw new Problem(404, 'Attachment not found.')
    const buf = await part.load()
    const bytes = new Uint8Array(buf)
    const mime = (part.type || 'application/octet-stream').toLowerCase()
    const maxChars = Math.max(500, Math.min(100_000, Number(args.maxChars ?? 32_000) || 32_000))
    const asBase64 = Boolean(args.asBase64)

    if (asBase64) {
      if (bytes.byteLength > 2 * 1024 * 1024) {
        throw new Problem(413, 'Attachment exceeds the 2 MB inline base64 limit.')
      }
      const b64 = bytesToBase64(bytes)
      const isImage = /^image\/(png|jpeg|jpg|webp|gif)$/.test(mime)
      return {
        data: {
          messageId,
          index: idx,
          name: part.name,
          mimeType: mime,
          size: bytes.byteLength,
          encoding: 'base64',
          ...(isImage ? {} : { base64: b64 }),
        },
        ...(isImage ? { image: { data: b64, mimeType: mime === 'image/jpg' ? 'image/jpeg' : mime } } : {}),
      }
    }

    if (
      /^text\/(plain|markdown|csv|tab-separated-values|calendar|xml)|^application\/(json|xml)/.test(
        mime,
      ) ||
      /\.(txt|md|csv|tsv|json|xml|ics|log|ya?ml)$/i.test(part.name)
    ) {
      const text = new TextDecoder().decode(bytes)
      const truncated = text.length > maxChars
      return {
        data: {
          messageId,
          index: idx,
          name: part.name,
          mimeType: mime,
          size: bytes.byteLength,
          text: truncated ? text.slice(0, maxChars) : text,
          truncated,
        },
      }
    }

    if (/html/.test(mime) || /\.html?$/i.test(part.name)) {
      const text = htmlToText(new TextDecoder().decode(bytes))
      const truncated = text.length > maxChars
      return {
        data: {
          messageId,
          index: idx,
          name: part.name,
          mimeType: mime,
          size: bytes.byteLength,
          text: truncated ? text.slice(0, maxChars) : text,
          truncated,
        },
      }
    }

    if (env.AI && bytes.byteLength <= 10 * 1024 * 1024) {
      const [converted] = (await env.AI.toMarkdown([
        { name: part.name, blob: new Blob([bytes], { type: mime }) },
      ])) as unknown as ({ format: 'markdown' | 'text'; data: string } | { format: 'error'; error: string })[]
      if (converted && converted.format !== 'error') {
        const truncated = converted.data.length > maxChars
        return {
          data: {
            messageId,
            index: idx,
            name: part.name,
            mimeType: mime,
            size: bytes.byteLength,
            text: truncated ? converted.data.slice(0, maxChars) : converted.data,
            truncated,
          },
        }
      }
    }

    return {
      data: {
        messageId,
        index: idx,
        name: part.name,
        mimeType: mime,
        size: bytes.byteLength,
        text: null,
        note: 'Binary attachment cannot be decoded as text here. Pass asBase64=true (up to 2 MB) to inspect raw bytes or images.',
      },
    }
  }

  if (name === 'extract_verification_code') {
    assertApiKeyMode(apiKey, 'read')
    assertCapability(policy, 'otp', 'extract verification codes')
    const senderFilter = args.senderContains
      ? String(args.senderContains).trim().toLowerCase()
      : ''
    const includeLinks = args.includeLinks !== false
    const afterMs =
      args.afterTimestamp !== undefined
        ? parseIsoWithOffset(args.afterTimestamp, 'afterTimestamp')
        : 0
    const waitSeconds = Math.max(
      0,
      Math.min(20, Number(args.waitSeconds ?? 0) || 0),
    )
    const scope = addressScopeClause(
      apiKey,
      accessScope,
      args.address ? String(args.address) : undefined,
    )
    const scan = async () => {
      const rows = await db.all<{
        id: string
        sender: string
        subject: string
        body: string
        created_at: number
      }>(
        `SELECT id, sender, subject, body, created_at
         FROM messages
         WHERE folder='inbox' AND created_at >= ? ${scope.sql}
         ORDER BY created_at DESC LIMIT 25`,
        afterMs,
        ...scope.params,
      )
      for (const r of rows) {
        if (senderFilter && !r.sender.toLowerCase().includes(senderFilter)) continue
        const full = `${r.subject}\n${r.body}`
        const code = extractOtpCode(full)
        const links = includeLinks ? extractVerificationLinks(r.body) : []
        if (code || links.length > 0) {
          return {
            found: true,
            code,
            links,
            messageId: r.id,
            sender: r.sender,
            subject: r.subject,
            createdAt: r.created_at,
          }
        }
      }
      return null
    }

    const deadline = Date.now() + waitSeconds * 1000
    for (;;) {
      const hit = await scan()
      if (hit) return { data: hit }
      const remaining = deadline - Date.now()
      if (remaining <= 0) break
      await new Promise((r) => setTimeout(r, Math.min(1000, remaining)))
    }
    return { data: { found: false, code: null, links: [] } }
  }

  if (name === 'list_drafts') {
    assertApiKeyMode(apiKey, 'draft')
    assertCapability(policy, 'drafts', 'list drafts')
    const items = await listDrafts(db, actor.email)
    return {
      data: {
        items: items.filter(
          (d) =>
            (!accessScope ||
              accessScope.unrestricted ||
              !d.from ||
              canReadAddress(accessScope, d.from)) &&
            (!apiKey?.addresses?.length ||
              !d.from ||
              apiKey.addresses.includes(d.from.toLowerCase())),
        ),
      },
    }
  }

  if (name === 'get_draft') {
    assertApiKeyMode(apiKey, 'draft')
    assertCapability(policy, 'drafts', 'read drafts')
    const draftId = String(args.draftId ?? '').trim()
    if (!draftId) throw new Problem(400, 'draftId is required.')
    const draft = await getDraft(db, actor.email, draftId)
    if (draft.from) {
      assertApiKeyAddress(apiKey, draft.from)
      if (accessScope && !accessScope.unrestricted)
        assertReadAddress(accessScope, draft.from, 404)
    }
    return {
      data: {
        ...draft,
        text: htmlToText(draft.html),
      },
    }
  }

  if (name === 'create_draft') {
    assertApiKeyMode(apiKey, 'draft')
    assertCapability(policy, 'drafts', 'create drafts')
    const from = String(args.from ?? '').trim().toLowerCase()
    const to = String(args.to ?? '').trim()
    const cc = String(args.cc ?? '').trim()
    const bcc = String(args.bcc ?? '').trim()
    const subject = String(args.subject ?? '').trim()
    const body = String(args.body ?? '')
    const html = args.html ? String(args.html) : escapeHtml(body)
    const parent = args.replyToMessageId ? String(args.replyToMessageId) : undefined
    const forward = args.forwardMessageId ? String(args.forwardMessageId) : undefined
    assertApiKeyAddress(apiKey, from)
    if (accessScope && !accessScope.unrestricted)
      assertWriteAddress(accessScope, from)
    await assertApiKeyMessage(db, apiKey, parent)
    await assertApiKeyMessage(db, apiKey, forward)
    if (apiKey?.recipientAllowlist) {
      assertApiKeyRecipients(apiKey, recipients([to, cc, bcc].filter(Boolean).join(',')))
    }
    const mode = forward
      ? 'forward'
      : parent
        ? args.replyAll
          ? 'replyAll'
          : 'reply'
        : undefined
    const draft = await newDraft(env, db, actor.email, {
      from,
      to,
      subject,
      parent: forward ?? parent,
      mode,
      accessScope,
    })
    const mergedTo = to || draft.to
    const mergedCc = cc || draft.cc
    const mergedHtml = draft.html ? `${html}<br>${draft.html}` : html
    await saveDraft(
      db,
      actor.email,
      {
        id: draft.id,
        from,
        to: mergedTo,
        cc: mergedCc,
        bcc,
        subject: subject || draft.subject,
        html: mergedHtml,
        parent: draft.parent,
        forward: draft.forward,
      },
      draft.version,
      accessScope,
    )
    return {
      data: {
        draftId: draft.id,
        status: 'draft_saved',
        from,
        to: mergedTo,
        cc: mergedCc,
        subject: subject || draft.subject,
      },
    }
  }

  if (name === 'update_draft') {
    assertApiKeyMode(apiKey, 'draft')
    assertCapability(policy, 'drafts', 'update drafts')
    const draftId = String(args.draftId ?? '').trim()
    if (!draftId) throw new Problem(400, 'draftId is required.')
    const existing = await getDraft(db, actor.email, draftId)
    if (existing.from) {
      assertApiKeyAddress(apiKey, existing.from)
      if (accessScope && !accessScope.unrestricted)
        assertWriteAddress(accessScope, existing.from)
    }
    const nextTo = args.to !== undefined ? String(args.to).trim() : existing.to
    const nextCc = args.cc !== undefined ? String(args.cc).trim() : existing.cc
    const nextBcc = args.bcc !== undefined ? String(args.bcc).trim() : existing.bcc
    const nextSubject =
      args.subject !== undefined ? String(args.subject).trim() : existing.subject
    const nextHtml =
      args.html !== undefined
        ? String(args.html)
        : args.body !== undefined
          ? escapeHtml(String(args.body))
          : existing.html
    if (apiKey?.recipientAllowlist) {
      assertApiKeyRecipients(
        apiKey,
        recipients([nextTo, nextCc, nextBcc].filter(Boolean).join(',')),
      )
    }
    const saved = await saveDraft(
      db,
      actor.email,
      {
        id: existing.id,
        from: existing.from,
        to: nextTo,
        cc: nextCc,
        bcc: nextBcc,
        subject: nextSubject,
        html: nextHtml,
        parent: existing.parent,
        forward: existing.forward,
      },
      existing.version,
      accessScope,
    )
    return {
      data: {
        draftId: existing.id,
        version: saved.version,
        status: 'draft_updated',
      },
    }
  }

  if (name === 'attach_to_draft') {
    assertApiKeyMode(apiKey, 'draft')
    assertCapability(policy, 'drafts', 'attach files to drafts')
    const draftId = String(args.draftId ?? '').trim()
    const filename = String(args.filename ?? '').trim()
    const content = typeof args.content === 'string' ? args.content : ''
    const encoding = args.encoding === 'base64' ? 'base64' : 'utf8'
    if (!draftId || !filename)
      throw new Problem(400, 'draftId and filename are required.')
    const existing = await getDraft(db, actor.email, draftId)
    if (existing.from) {
      assertApiKeyAddress(apiKey, existing.from)
      if (accessScope && !accessScope.unrestricted)
        assertWriteAddress(accessScope, existing.from)
    }
    let bytes: Uint8Array
    if (encoding === 'base64') {
      const normalized = content.replace(/\s+/g, '')
      if (normalized.length > 1_100_000)
        throw new Problem(413, 'Attachment exceeds the 800 KB MCP inline limit.')
      let binary: string
      try {
        binary = atob(normalized)
      } catch {
        throw new Problem(400, 'Invalid base64 attachment content.')
      }
      bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    } else {
      bytes = new TextEncoder().encode(content)
    }
    if (bytes.byteLength > 800 * 1024)
      throw new Problem(413, 'Attachment exceeds the 800 KB MCP inline limit.')
    const mimeType =
      typeof args.mimeType === 'string' && args.mimeType.trim()
        ? args.mimeType.trim()
        : encoding === 'utf8'
          ? /\.csv$/i.test(filename)
            ? 'text/csv'
            : /\.json$/i.test(filename)
              ? 'application/json'
              : /\.md$/i.test(filename)
                ? 'text/markdown'
                : 'text/plain'
          : 'application/octet-stream'
    const upload = await saveUploadBytes(env, db, actor.email, draftId, {
      name: filename,
      type: mimeType,
      bytes,
    })
    return {
      data: {
        ok: true,
        draftId,
        attachment: upload,
      },
    }
  }

  if (name === 'delete_draft') {
    assertApiKeyMode(apiKey, 'draft')
    assertCapability(policy, 'destructive', 'delete drafts')
    const draftId = String(args.draftId ?? '').trim()
    if (!draftId) throw new Problem(400, 'draftId is required.')
    const existing = await getDraft(db, actor.email, draftId)
    if (existing.from) {
      assertApiKeyAddress(apiKey, existing.from)
      if (accessScope && !accessScope.unrestricted)
        assertWriteAddress(accessScope, existing.from)
    }
    await unschedule(db, actor.email, draftId)
    await deleteDraft(env, db, actor.email, draftId)
    return { data: { ok: true, draftId, status: 'deleted' } }
  }

  if (name === 'reply_message') {
    const wantSend = Boolean(args.send)
    assertApiKeyMode(apiKey, wantSend ? 'send' : 'draft')
    assertCapability(
      policy,
      wantSend ? 'send' : 'drafts',
      wantSend ? 'send replies' : 'draft replies',
    )
    const messageId = String(args.messageId ?? '').trim()
    const body = String(args.body ?? '')
    const html = args.html ? String(args.html) : escapeHtml(body)
    const replyAll = Boolean(args.replyAll)
    const extraCc = String(args.cc ?? '').trim()
    const bcc = String(args.bcc ?? '').trim()
    const dryRun = Boolean(args.dryRun)
    const at = wantSend && args.sendAt !== undefined ? parseIsoWithOffset(args.sendAt) : null
    const [orig] = await db.all<{
      id: string
      address: string
      sender: string
      reply_to: string | null
      subject: string
    }>(
      'SELECT id, address, sender, reply_to, subject FROM messages WHERE id=?',
      messageId,
    )
    if (!orig) throw new Problem(404, 'Message not found.')
    assertApiKeyAddress(apiKey, orig.address)
    if (accessScope && !accessScope.unrestricted) {
      if (wantSend) assertSendAddress(accessScope, actor, orig.address)
      else assertWriteAddress(accessScope, orig.address)
    }
    const targetTo = orig.reply_to || orig.sender
    const subject = orig.subject.toLowerCase().startsWith('re:')
      ? orig.subject
      : `Re: ${orig.subject}`
    if (dryRun) {
      const checkRecipients = recipients([targetTo, extraCc, bcc].filter(Boolean).join(','))
      assertApiKeyRecipients(apiKey, checkRecipients)
      return {
        data: {
          dryRun: true,
          action: wantSend ? (at ? 'schedule_reply' : 'send_reply') : 'create_reply_draft',
          from: orig.address,
          to: targetTo,
          cc: extraCc,
          bcc,
          subject,
          ...(at ? { sendAt: new Date(at).toISOString() } : {}),
        },
      }
    }

    const execute = async () => {
      const draft = await newDraft(env, db, actor.email, {
        from: orig.address,
        to: targetTo,
        subject,
        parent: orig.id,
        mode: replyAll ? 'replyAll' : 'reply',
        accessScope,
      })
      const finalTo = draft.to || targetTo
      const finalCc = [draft.cc, extraCc].filter(Boolean).join(', ')
      const allRecipients = recipients([finalTo, finalCc, bcc].filter(Boolean).join(','))
      assertApiKeyRecipients(apiKey, allRecipients)
      await saveDraft(
        db,
        actor.email,
        {
          id: draft.id,
          from: orig.address,
          to: finalTo,
          cc: finalCc,
          bcc,
          subject,
          html: draft.html ? `${html}<br>${draft.html}` : html,
          parent: orig.id,
        },
        draft.version,
        accessScope,
      )
      if (!wantSend) {
        return {
          draftId: draft.id,
          status: 'draft_saved',
          from: orig.address,
          to: finalTo,
          cc: finalCc,
          subject,
        }
      }
      if (at !== null) {
        const scheduled = await scheduleDraft(
          env,
          db,
          actor,
          { id: draft.id, at },
          apiKey,
          Date.now(),
          accessScope,
        )
        return {
          ok: true,
          status: 'scheduled',
          id: draft.id,
          sendAt: new Date(scheduled.at).toISOString(),
        }
      }
      const release = await consumeApiKeySendQuota(db, apiKey)
      try {
        const owner = await accountForAddress(db, env, orig.address.toLowerCase())
        await sendStoredDraft(
          env,
          db,
          actor.email,
          draft.id,
          transportFor(env, owner),
          undefined,
          { actor, account: owner, apiKey, accessScope },
        )
        await dispatchWebhookEvent(db, 'mail.sent', {
          address: orig.address,
          from: orig.address,
          to: finalTo,
          subject,
        })
        return { ok: true, status: 'sent', from: orig.address, to: finalTo, subject }
      } catch (err) {
        await release()
        throw err
      }
    }

    return {
      data: wantSend
        ? await withMcpIdempotency(db, actor, args.idempotencyKey, execute)
        : await execute(),
    }
  }

  if (name === 'send_email') {
    assertApiKeyMode(apiKey, 'send')
    assertCapability(policy, 'send', 'send emails')
    const from = String(args.from ?? '').trim().toLowerCase()
    const to = String(args.to ?? '').trim()
    const cc = String(args.cc ?? '').trim()
    const bcc = String(args.bcc ?? '').trim()
    const subject = String(args.subject ?? '').trim()
    const body = String(args.body ?? '')
    const html = args.html ? String(args.html) : escapeHtml(body)
    const dryRun = Boolean(args.dryRun)
    assertApiKeyAddress(apiKey, from)
    if (accessScope && !accessScope.unrestricted)
      assertSendAddress(accessScope, actor, from)
    const allRecipients = recipients([to, cc, bcc].filter(Boolean).join(','))
    assertApiKeyRecipients(apiKey, allRecipients)
    const at = args.sendAt === undefined ? null : parseIsoWithOffset(args.sendAt)

    if (dryRun) {
      return {
        data: {
          dryRun: true,
          status: at !== null ? 'would_schedule' : 'would_send',
          from,
          to,
          cc,
          bcc,
          subject,
          recipientCount: allRecipients.length,
          ...(at !== null ? { sendAt: new Date(at).toISOString() } : {}),
        },
      }
    }

    const data = await withMcpIdempotency(db, actor, args.idempotencyKey, async () => {
      if (at !== null) {
        const draft = await newDraft(env, db, actor.email, {
          from,
          to,
          subject,
          accessScope,
        })
        await saveDraft(
          db,
          actor.email,
          { id: draft.id, from, to, cc, bcc, subject, html },
          draft.version,
          accessScope,
        )
        const scheduled = await scheduleDraft(
          env,
          db,
          actor,
          { id: draft.id, at },
          apiKey,
          Date.now(),
          accessScope,
        )
        return {
          ok: true,
          status: 'scheduled',
          id: draft.id,
          sendAt: new Date(scheduled.at).toISOString(),
        }
      }
      const release = await consumeApiKeySendQuota(db, apiKey)
      try {
        const draft = await newDraft(env, db, actor.email, {
          from,
          to,
          subject,
          accessScope,
        })
        await saveDraft(
          db,
          actor.email,
          { id: draft.id, from, to, cc, bcc, subject, html },
          draft.version,
          accessScope,
        )
        const owner = await accountForAddress(db, env, from)
        await sendStoredDraft(
          env,
          db,
          actor.email,
          draft.id,
          transportFor(env, owner),
          undefined,
          { actor, account: owner, apiKey, accessScope },
        )
        await dispatchWebhookEvent(db, 'mail.sent', {
          address: from,
          from,
          to,
          subject,
        })
        return { ok: true, status: 'sent', from, to, subject }
      } catch (err) {
        await release()
        throw err
      }
    })
    return { data }
  }

  if (name === 'send_draft') {
    assertApiKeyMode(apiKey, 'send')
    assertCapability(policy, 'send', 'send drafts')
    const draftId = String(args.draftId ?? '').trim()
    if (!draftId) throw new Problem(400, 'draftId is required.')
    const dryRun = Boolean(args.dryRun)
    const draft = await getDraft(db, actor.email, draftId)
    if (!draft.from) throw new Problem(400, 'Draft has no sender address.')
    assertApiKeyAddress(apiKey, draft.from)
    if (accessScope && !accessScope.unrestricted)
      assertSendAddress(accessScope, actor, draft.from)
    const allRecipients = recipients(
      [draft.to, draft.cc, draft.bcc].filter(Boolean).join(','),
    )
    assertApiKeyRecipients(apiKey, allRecipients)
    const at = args.sendAt === undefined ? null : parseIsoWithOffset(args.sendAt)

    if (dryRun) {
      return {
        data: {
          dryRun: true,
          draftId,
          status: at !== null ? 'would_schedule' : 'would_send',
          from: draft.from,
          to: draft.to,
          cc: draft.cc,
          bcc: draft.bcc,
          subject: draft.subject,
          recipientCount: allRecipients.length,
          ...(at !== null ? { sendAt: new Date(at).toISOString() } : {}),
        },
      }
    }

    const data = await withMcpIdempotency(db, actor, args.idempotencyKey, async () => {
      if (at !== null) {
        const scheduled = await scheduleDraft(
          env,
          db,
          actor,
          { id: draftId, at },
          apiKey,
          Date.now(),
          accessScope,
        )
        return {
          ok: true,
          status: 'scheduled',
          id: draftId,
          sendAt: new Date(scheduled.at).toISOString(),
        }
      }
      const release = await consumeApiKeySendQuota(db, apiKey)
      try {
        const owner = await accountForAddress(db, env, draft.from.toLowerCase())
        await sendStoredDraft(
          env,
          db,
          actor.email,
          draftId,
          transportFor(env, owner),
          undefined,
          { actor, account: owner, apiKey, accessScope },
        )
        await dispatchWebhookEvent(db, 'mail.sent', {
          address: draft.from,
          from: draft.from,
          to: draft.to,
          subject: draft.subject,
        })
        return {
          ok: true,
          status: 'sent',
          draftId,
          from: draft.from,
          to: draft.to,
          subject: draft.subject,
        }
      } catch (err) {
        await release()
        throw err
      }
    })
    return { data }
  }

  if (name === 'list_scheduled') {
    assertApiKeyMode(apiKey, 'read')
    const items = await listScheduled(db, actor.email)
    return {
      data: {
        items: items
          .filter(
            (d) =>
              (!accessScope ||
                accessScope.unrestricted ||
                !d.from ||
                canReadAddress(accessScope, d.from)) &&
              (!apiKey?.addresses?.length ||
                apiKey.addresses.includes(d.from.toLowerCase())),
          )
          .map((d) => ({
            id: d.id,
            from: d.from,
            to: d.to,
            subject: d.subject,
            sendAt: new Date(d.sendAt).toISOString(),
            state: d.state,
            error: d.error,
          })),
      },
    }
  }

  if (name === 'cancel_scheduled') {
    assertApiKeyMode(apiKey, 'send')
    assertCapability(policy, 'send', 'cancel scheduled emails')
    const id = String(args.id ?? '').trim()
    const draft = await getDraft(db, actor.email, id)
    assertApiKeyAddress(apiKey, draft.from)
    if (accessScope && !accessScope.unrestricted)
      assertWriteAddress(accessScope, draft.from)
    const cancelled = await unschedule(db, actor.email, id)
    if (cancelled)
      await recordSync(
        db,
        'draft',
        id,
        'upsert',
        { scheduledAt: null },
        Date.now(),
        { address: draft.from || null, owner: actor.email },
      )
    return { data: { ok: true, cancelled, draftId: id } }
  }

  if (name === 'act_threads' || name === 'label_or_archive') {
    assertApiKeyMode(apiKey, 'mutate')
    const action = String(args.action ?? '') as
      | 'archive'
      | 'inbox'
      | 'read'
      | 'unread'
      | 'star'
      | 'unstar'
      | 'label'
      | 'unlabel'
      | 'snooze'
      | 'unsnooze'
      | 'mute'
      | 'unmute'
      | 'assign'
      | 'unassign'
      | 'trash'
      | 'restore'
      | 'spam'
      | 'notspam'
    const destructive = DESTRUCTIVE_THREAD_ACTIONS.has(action)
    assertCapability(
      policy,
      destructive ? 'destructive' : 'triage',
      `${action} threads`,
    )
    const rawThreads =
      name === 'label_or_archive'
        ? [String(args.threadId ?? '').trim()]
        : Array.isArray(args.threadIds)
          ? args.threadIds.map((t) => String(t).trim())
          : []
    const threadIds = [...new Set(rawThreads.filter(Boolean))]
    if (!threadIds.length || threadIds.length > 50)
      throw new Problem(400, 'Provide between 1 and 50 thread IDs.')

    const placeholders = threadIds.map(() => '?').join(',')
    const rows = await db.all<{ thread_id: string; address: string }>(
      `SELECT DISTINCT thread_id, address FROM messages WHERE thread_id IN (${placeholders})`,
      ...threadIds,
    )
    const foundThreads = new Set(rows.map((r) => r.thread_id))
    if (!foundThreads.size)
      throw new Problem(404, 'Thread not found or outside key address scope.')
    for (const r of rows) {
      assertApiKeyAddress(apiKey, r.address)
      if (accessScope && !accessScope.unrestricted)
        assertWriteAddress(accessScope, r.address)
    }
    const until =
      action === 'snooze' ? parseIsoWithOffset(args.until, 'until') : undefined
    if (args.dryRun) {
      return {
        data: {
          dryRun: true,
          action,
          matchedThreads: [...foundThreads],
          ...(until ? { until: new Date(until).toISOString() } : {}),
        },
      }
    }
    const res = await act(
      env,
      db,
      {
        action,
        threads: [...foundThreads],
        label: args.label ? String(args.label) : undefined,
        until,
        assignee: args.assignee ? String(args.assignee) : undefined,
      },
      Date.now(),
      actor.email,
      accessScope,
    )
    return { data: { ok: true, ...res } }
  }

  if (name === 'search_knowledge') {
    assertApiKeyMode(apiKey, 'read')
    assertCapability(policy, 'knowledge', 'search app knowledge')
    const query = String(args.query ?? '').trim()
    if (!query) throw new Problem(400, 'query is required.')
    const limit = Math.max(1, Math.min(20, Number(args.limit ?? 6) || 6))
    const requestedApp = args.appId ? String(args.appId).trim() : ''
    const appRows = requestedApp
      ? [{ id: requestedApp }]
      : await db.all<{ id: string }>(
          "SELECT DISTINCT app_id id FROM app_sources WHERE status='ready' ORDER BY app_id LIMIT 15",
        )
    const hits: { appId: string; source: string; text: string; score: number }[] = []
    for (const app of appRows) {
      const found = await searchKnowledge(env, db, app.id, query, limit)
      for (const h of found) {
        hits.push({ appId: app.id, source: h.source, text: h.text, score: h.score })
      }
    }
    hits.sort((a, b) => b.score - a.score)
    return { data: { items: hits.slice(0, limit) } }
  }

  throw new Problem(404, `Unknown MCP tool: ${name}`)
}
