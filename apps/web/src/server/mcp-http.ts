import type { Store } from '@powerbox/storage'
import { Problem, type Settings } from './access'
import {
  addressSql,
  assertReadAddress,
  assertSendAddress,
  assertWriteAddress,
  canReadAddress,
  type AccessScope,
} from './access-scope'
import { accountForAddress, transportFor } from './accounts'
import { act } from './actions'
import {
  assertApiKeyAddress,
  assertApiKeyMessage,
  assertApiKeyMode,
  assertApiKeyRecipients,
  consumeApiKeySendQuota,
  type ApiKeyRecord,
} from './api-keys'
import type { AuditEntry } from './audit'
import {
  getDraft,
  newDraft,
  recipients,
  saveDraft,
  sendStoredDraft,
  unschedule,
} from './drafts'
import type { Actor } from './edition'
import { listScheduled, scheduleDraft } from './schedule'
import { recordSync } from './sync'
import { dispatchWebhookEvent } from './webhooks'

export const MCP_PROTOCOL_VERSION = '2025-03-26'

export const MCP_TOOLS = [
  {
    name: 'search_messages',
    description: 'Search workspace messages with Powerbox full-text search and operators (respects scoped key addresses).',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search terms or operators (e.g. from:stripe invoice)' },
        folder: { type: 'string', description: 'Optional folder filter (inbox, sent, archive, all)' },
        limit: { type: 'number', description: 'Max results (default 20, max 100)' },
      },
      required: ['query'],
    },
  },
  {
    name: 'list_unread',
    description: 'List unread inbox messages accessible to the current scoped credentials.',
    inputSchema: {
      type: 'object',
      properties: {
        address: { type: 'string', description: 'Optional mailbox address filter' },
        limit: { type: 'number', description: 'Max results (default 20, max 100)' },
      },
    },
  },
  {
    name: 'read_thread',
    description: 'Read all messages in a conversation thread by threadId.',
    inputSchema: {
      type: 'object',
      properties: {
        threadId: { type: 'string', description: 'Conversation thread ID' },
      },
      required: ['threadId'],
    },
  },
  {
    name: 'extract_verification_code',
    description: 'Extract the newest 4–8 digit OTP / verification code from recent unread/inbox emails.',
    inputSchema: {
      type: 'object',
      properties: {
        senderContains: { type: 'string', description: 'Optional sender/domain filter (e.g. github.com)' },
        address: { type: 'string', description: 'Optional mailbox address filter' },
      },
    },
  },
  {
    name: 'create_draft',
    description: 'Create and save a draft for human review (permitted for draft-only and send-guarded keys).',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string' },
        to: { type: 'string' },
        subject: { type: 'string' },
        body: { type: 'string' },
        replyToMessageId: { type: 'string' },
      },
      required: ['from', 'to', 'subject', 'body'],
    },
  },
  {
    name: 'reply_message',
    description: 'Reply to an existing message (sends if send-guarded; creates draft if draft-only).',
    inputSchema: {
      type: 'object',
      properties: {
        messageId: { type: 'string' },
        body: { type: 'string' },
        send: { type: 'boolean', description: 'If true, send immediately (requires send-guarded key)' },
      },
      required: ['messageId', 'body'],
    },
  },
  {
    name: 'send_email',
    description: 'Send an email now, or at a later time with sendAt (requires send-guarded key; enforces address scope, recipient allowlist, and daily quota).',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string' },
        to: { type: 'string' },
        subject: { type: 'string' },
        body: { type: 'string' },
        html: { type: 'string' },
        sendAt: { type: 'string', description: 'Optional ISO 8601 time with an offset, within a year (e.g. 2027-01-04T09:00:00+01:00)' },
      },
      required: ['from', 'to', 'subject', 'body'],
    },
  },
  {
    name: 'list_scheduled',
    description: 'List emails scheduled to be sent later.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'cancel_scheduled',
    description: 'Cancel a scheduled email by its id. It stays as a draft (requires send-guarded key).',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
    },
  },
  {
    name: 'label_or_archive',
    description: 'Archive a thread or add/remove a label (requires draft-only or send-guarded mode).',
    inputSchema: {
      type: 'object',
      properties: {
        threadId: { type: 'string' },
        action: { type: 'string', enum: ['archive', 'inbox', 'read', 'unread', 'label', 'unlabel'] },
        label: { type: 'string' },
      },
      required: ['threadId', 'action'],
    },
  },
] as const

export function extractOtpCode(text: string): string | null {
  const labeled = text.match(
    /(?:code|otp|passcode|pin|verification|verify|token)[^0-9]{0,24}\b([0-9]{4,8})\b/i,
  )
  if (labeled?.[1]) return labeled[1]
  const standalone = text.match(/\b([0-9]{6})\b/)
  return standalone?.[1] ?? null
}

/** A time with an offset. Without one it could mean any time zone. */
function sendTime(value: unknown) {
  const text = String(value).trim()
  const at = Date.parse(text)
  if (!/T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(text) || !Number.isFinite(at))
    throw new Problem(
      400,
      'sendAt must be an ISO 8601 time with an offset, like 2027-01-04T09:00:00+01:00.',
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

function addressScopeClause(
  key: ApiKeyRecord | undefined,
  accessScope: AccessScope | undefined,
  requested?: string,
): { sql: string; params: string[] } {
  if (requested) {
    assertApiKeyAddress(key, requested)
    if (accessScope && !accessScope.unrestricted)
      assertReadAddress(accessScope, requested, 403)
    return { sql: 'AND lower(address) = ?', params: [requested.trim().toLowerCase()] }
  }
  if (accessScope) {
    const clause = addressSql(accessScope, 'address')
    return clause ? { sql: `AND ${clause.sql}`, params: clause.args } : { sql: '', params: [] }
  }
  if (!key?.addresses?.length) return { sql: '', params: [] }
  const placeholders = key.addresses.map(() => '?').join(',')
  return { sql: `AND lower(address) IN (${placeholders})`, params: [...key.addresses] }
}

type JsonRpcRequest = {
  jsonrpc?: string
  id?: string | number | null
  method?: string
  params?: Record<string, unknown>
}

export async function handleMcpRpc(
  rpc: JsonRpcRequest,
  ctx: {
    env: Settings
    db: Store
    actor: Actor
    apiKey?: ApiKeyRecord
    accessScope?: AccessScope
    /** Adds to the audit log as whoever is calling. */
    log: (entry: AuditEntry) => Promise<void>
  },
): Promise<Record<string, unknown>> {
  const id = rpc.id ?? null
  if (rpc.method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: 'powerbox-mcp', version: '0.1.0' },
      },
    }
  }

  if (rpc.method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: { tools: MCP_TOOLS },
    }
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
    const output = await executeMcpTool(name, args, ctx)
    await ctx.log({
      category: 'api',
      action: `mcp:${name}`,
      target: String(args.threadId ?? args.messageId ?? args.to ?? args.query ?? ''),
    })
    return {
      jsonrpc: '2.0',
      id,
      result: {
        content: [{ type: 'text', text: JSON.stringify(output, null, 2) }],
        structuredContent: output,
      },
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    const status = err instanceof Problem && err.status === 403 ? 'denied' : 'error'
    await ctx.log({
      category: 'api',
      action: `mcp:${name}`,
      target: String(args.threadId ?? args.messageId ?? args.to ?? ''),
      status,
      detail: message,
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

async function executeMcpTool(
  name: string,
  args: Record<string, unknown>,
  ctx: {
    env: Settings
    db: Store
    actor: Actor
    apiKey?: ApiKeyRecord
    accessScope?: AccessScope
  },
): Promise<Record<string, unknown>> {
  const { env, db, actor, apiKey, accessScope } = ctx

  if (name === 'list_unread') {
    assertApiKeyMode(apiKey, 'read')
    const limit = Math.max(1, Math.min(100, Number(args.limit ?? 20) || 20))
    const scope = addressScopeClause(
      apiKey,
      accessScope,
      args.address ? String(args.address) : undefined,
    )
    const rows = await db.all<{
      id: string
      thread_id: string
      address: string
      sender: string
      sender_name: string | null
      subject: string
      created_at: number
    }>(
      `SELECT id, thread_id, address, sender, sender_name, subject, created_at
       FROM messages
       WHERE folder='inbox' AND unread=1 ${scope.sql}
       ORDER BY created_at DESC LIMIT ?`,
      ...scope.params,
      limit,
    )
    return { items: rows }
  }

  if (name === 'search_messages') {
    assertApiKeyMode(apiKey, 'read')
    const q = String(args.query ?? '').trim()
    if (!q) throw new Problem(400, 'query is required.')
    const limit = Math.max(1, Math.min(100, Number(args.limit ?? 20) || 20))
    const folder = args.folder ? String(args.folder) : undefined
    const scope = addressScopeClause(apiKey, accessScope)
    const pattern = `%${q.toLowerCase()}%`
    const folderSql = folder && folder !== 'all' ? 'AND folder = ?' : ''
    const params: (string | number)[] = [pattern, pattern, pattern, ...scope.params]
    if (folderSql) params.push(folder!)
    params.push(limit)
    const rows = await db.all<{
      id: string
      thread_id: string
      address: string
      folder: string
      sender: string
      subject: string
      body: string
      created_at: number
      unread: number
    }>(
      `SELECT id, thread_id, address, folder, sender, subject, body, created_at, unread
       FROM messages
       WHERE (lower(subject) LIKE ? OR lower(body) LIKE ? OR lower(sender) LIKE ?)
       ${scope.sql} ${folderSql}
       ORDER BY created_at DESC LIMIT ?`,
      ...params,
    )
    return {
      items: rows.map((r) => ({
        id: r.id,
        threadId: r.thread_id,
        address: r.address,
        folder: r.folder,
        sender: r.sender,
        subject: r.subject,
        snippet: r.body.slice(0, 180),
        unread: !!r.unread,
        createdAt: r.created_at,
      })),
    }
  }

  if (name === 'read_thread') {
    assertApiKeyMode(apiKey, 'read')
    const threadId = String(args.threadId ?? '').trim()
    if (!threadId) throw new Problem(400, 'threadId is required.')
    const scope = addressScopeClause(apiKey, accessScope)
    const rows = await db.all<{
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
    }>(
      `SELECT id, thread_id, address, folder, sender, sender_name, recipient, subject, body, created_at, unread
       FROM messages
       WHERE thread_id = ? ${scope.sql}
       ORDER BY created_at ASC`,
      threadId,
      ...scope.params,
    )
    if (!rows.length) throw new Problem(404, 'Thread not found or outside key address scope.')
    return { threadId, messages: rows }
  }

  if (name === 'extract_verification_code') {
    assertApiKeyMode(apiKey, 'read')
    const senderFilter = args.senderContains ? String(args.senderContains).trim().toLowerCase() : ''
    const scope = addressScopeClause(
      apiKey,
      accessScope,
      args.address ? String(args.address) : undefined,
    )
    const rows = await db.all<{
      id: string
      sender: string
      subject: string
      body: string
      created_at: number
    }>(
      `SELECT id, sender, subject, body, created_at
       FROM messages
       WHERE folder='inbox' ${scope.sql}
       ORDER BY created_at DESC LIMIT 25`,
      ...scope.params,
    )
    for (const r of rows) {
      if (senderFilter && !r.sender.toLowerCase().includes(senderFilter)) continue
      const code = extractOtpCode(`${r.subject}\n${r.body}`)
      if (code) {
        return {
          found: true,
          code,
          messageId: r.id,
          sender: r.sender,
          subject: r.subject,
          createdAt: r.created_at,
        }
      }
    }
    return { found: false, code: null }
  }

  if (name === 'create_draft') {
    assertApiKeyMode(apiKey, 'draft')
    const from = String(args.from ?? '').trim().toLowerCase()
    const to = String(args.to ?? '').trim()
    const subject = String(args.subject ?? '').trim()
    const body = String(args.body ?? '')
    const parent = args.replyToMessageId ? String(args.replyToMessageId) : undefined
    assertApiKeyAddress(apiKey, from)
    if (accessScope && !accessScope.unrestricted)
      assertWriteAddress(accessScope, from)
    await assertApiKeyMessage(db, apiKey, parent)
    if (apiKey?.recipientAllowlist) assertApiKeyRecipients(apiKey, recipients(to))
    const draft = await newDraft(env, db, actor.email, {
      from,
      to,
      subject,
      parent,
      mode: parent ? 'reply' : undefined,
      accessScope,
    })
    await saveDraft(
      db,
      actor.email,
      {
        id: draft.id,
        from,
        to,
        cc: '',
        bcc: '',
        subject,
        html: escapeHtml(body),
        parent,
      },
      draft.version,
      accessScope,
    )
    return { draftId: draft.id, status: 'draft_saved' }
  }

  if (name === 'reply_message') {
    const wantSend = Boolean(args.send)
    assertApiKeyMode(apiKey, wantSend ? 'send' : 'draft')
    const messageId = String(args.messageId ?? '').trim()
    const body = String(args.body ?? '')
    const [orig] = await db.all<{
      id: string
      address: string
      sender: string
      subject: string
    }>('SELECT id, address, sender, subject FROM messages WHERE id=?', messageId)
    if (!orig) throw new Problem(404, 'Message not found.')
    assertApiKeyAddress(apiKey, orig.address)
    if (accessScope && !accessScope.unrestricted) {
      if (wantSend) assertSendAddress(accessScope, actor, orig.address)
      else assertWriteAddress(accessScope, orig.address)
    }
    assertApiKeyRecipients(apiKey, recipients(orig.sender))
    const subject = orig.subject.toLowerCase().startsWith('re:')
      ? orig.subject
      : `Re: ${orig.subject}`
    const draft = await newDraft(env, db, actor.email, {
      from: orig.address,
      to: orig.sender,
      subject,
      parent: orig.id,
      mode: 'reply',
      accessScope,
    })
    await saveDraft(
      db,
      actor.email,
      {
        id: draft.id,
        from: orig.address,
        to: orig.sender,
        cc: '',
        bcc: '',
        subject,
        html: escapeHtml(body),
        parent: orig.id,
      },
      draft.version,
      accessScope,
    )
    if (!wantSend) return { draftId: draft.id, status: 'draft_saved' }
    const release = await consumeApiKeySendQuota(db, apiKey)
    try {
      const owner = await accountForAddress(db, env, orig.address.toLowerCase())
      await sendStoredDraft(env, db, actor.email, draft.id, transportFor(env, owner), undefined, {
        actor,
        account: owner,
        apiKey,
        accessScope,
      })
      await dispatchWebhookEvent(db, 'mail.sent', {
        address: orig.address,
        from: orig.address,
        to: orig.sender,
        subject,
      })
      return { ok: true, status: 'sent' }
    } catch (err) {
      await release()
      throw err
    }
  }

  if (name === 'send_email') {
    assertApiKeyMode(apiKey, 'send')
    const from = String(args.from ?? '').trim().toLowerCase()
    const to = String(args.to ?? '').trim()
    const subject = String(args.subject ?? '').trim()
    const body = String(args.body ?? '')
    const html = args.html ? String(args.html) : escapeHtml(body)
    assertApiKeyAddress(apiKey, from)
    if (accessScope && !accessScope.unrestricted)
      assertSendAddress(accessScope, actor, from)
    assertApiKeyRecipients(apiKey, recipients(to))
    const at = args.sendAt === undefined ? null : sendTime(args.sendAt)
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
        { id: draft.id, from, to, cc: '', bcc: '', subject, html },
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
        { id: draft.id, from, to, cc: '', bcc: '', subject, html },
        draft.version,
        accessScope,
      )
      const owner = await accountForAddress(db, env, from)
      await sendStoredDraft(env, db, actor.email, draft.id, transportFor(env, owner), undefined, {
        actor,
        account: owner,
        apiKey,
        accessScope,
      })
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
  }

  if (name === 'list_scheduled') {
    assertApiKeyMode(apiKey, 'read')
    const items = await listScheduled(db, actor.email)
    return {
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
    }
  }

  if (name === 'cancel_scheduled') {
    assertApiKeyMode(apiKey, 'send')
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
    return { ok: true, cancelled, draftId: id }
  }

  if (name === 'label_or_archive') {
    assertApiKeyMode(apiKey, 'mutate')
    const threadId = String(args.threadId ?? '').trim()
    const action = String(args.action ?? '') as
      | 'archive'
      | 'inbox'
      | 'read'
      | 'unread'
      | 'label'
      | 'unlabel'
    const scope = addressScopeClause(apiKey, accessScope)
    const [exists] = await db.all<{ id: string }>(
      `SELECT id FROM messages WHERE thread_id=? ${scope.sql} LIMIT 1`,
      threadId,
      ...scope.params,
    )
    if (!exists) throw new Problem(404, 'Thread not found or outside key address scope.')
    // The action applies to the whole conversation, so all of it must be in scope.
    const mailboxes = await db.all<{ address: string }>(
      'SELECT DISTINCT address FROM messages WHERE thread_id=?',
      threadId,
    )
    for (const m of mailboxes) {
      assertApiKeyAddress(apiKey, m.address)
      if (accessScope && !accessScope.unrestricted)
        assertWriteAddress(accessScope, m.address)
    }
    const res = await act(
      env,
      db,
      {
        action,
        threads: [threadId],
        label: args.label ? String(args.label) : undefined,
      },
      Date.now(),
      actor.email,
      accessScope,
    )
    return { ok: true, ...res }
  }

  throw new Problem(404, `Unknown MCP tool: ${name}`)
}
