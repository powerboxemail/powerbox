import type { Store } from '@powerbox/storage'
import { Problem, type Settings } from './access'
import { accountForAddress, transportFor } from './accounts'
import { act } from './actions'
import {
  assertApiKeyAddress,
  assertApiKeyMode,
  assertApiKeyRecipients,
  consumeApiKeySendQuota,
  recordAuditLog,
  type ApiKeyRecord,
} from './api-keys'
import { newDraft, saveDraft, sendStoredDraft } from './drafts'
import type { Actor } from './edition'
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
    description: 'Send an email directly (requires send-guarded key; enforces address scope, recipient allowlist, and daily quota).',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string' },
        to: { type: 'string' },
        subject: { type: 'string' },
        body: { type: 'string' },
        html: { type: 'string' },
      },
      required: ['from', 'to', 'subject', 'body'],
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

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\n/g, '<br>')
}

function splitRecipients(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

function addressScopeClause(
  key: ApiKeyRecord | undefined,
  requested?: string,
): { sql: string; params: string[] } {
  if (requested) {
    assertApiKeyAddress(key, requested)
    return { sql: 'AND lower(address) = ?', params: [requested.trim().toLowerCase()] }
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
    await recordAuditLog(ctx.db, {
      keyId: ctx.apiKey?.id,
      actor: ctx.actor.email,
      action: `mcp:${name}`,
      target: String(args.threadId ?? args.messageId ?? args.to ?? args.query ?? ''),
      status: 'ok',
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
    await recordAuditLog(ctx.db, {
      keyId: ctx.apiKey?.id,
      actor: ctx.actor.email,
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
  ctx: { env: Settings; db: Store; actor: Actor; apiKey?: ApiKeyRecord },
): Promise<Record<string, unknown>> {
  const { env, db, actor, apiKey } = ctx

  if (name === 'list_unread') {
    assertApiKeyMode(apiKey, 'read')
    const limit = Math.max(1, Math.min(100, Number(args.limit ?? 20) || 20))
    const scope = addressScopeClause(apiKey, args.address ? String(args.address) : undefined)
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
    const scope = addressScopeClause(apiKey)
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
    const scope = addressScopeClause(apiKey)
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
    const scope = addressScopeClause(apiKey, args.address ? String(args.address) : undefined)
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
    assertApiKeyAddress(apiKey, from)
    assertApiKeyRecipients(apiKey, splitRecipients(to))
    const draft = await newDraft(env, db, actor.email, {
      from,
      to,
      subject,
      parent: args.replyToMessageId ? String(args.replyToMessageId) : undefined,
      mode: args.replyToMessageId ? 'reply' : undefined,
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
        parent: args.replyToMessageId ? String(args.replyToMessageId) : undefined,
      },
      draft.version,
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
    assertApiKeyRecipients(apiKey, [orig.sender])
    const subject = orig.subject.toLowerCase().startsWith('re:')
      ? orig.subject
      : `Re: ${orig.subject}`
    const draft = await newDraft(env, db, actor.email, {
      from: orig.address,
      to: orig.sender,
      subject,
      parent: orig.id,
      mode: 'reply',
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
    )
    if (!wantSend) return { draftId: draft.id, status: 'draft_saved' }
    const release = await consumeApiKeySendQuota(db, apiKey)
    try {
      const owner = await accountForAddress(db, env, orig.address.toLowerCase())
      await sendStoredDraft(env, db, actor.email, draft.id, transportFor(env, owner), undefined, {
        actor,
        account: owner,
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
    assertApiKeyRecipients(apiKey, splitRecipients(to))
    const release = await consumeApiKeySendQuota(db, apiKey)
    try {
      const draft = await newDraft(env, db, actor.email, { from, to, subject })
      await saveDraft(
        db,
        actor.email,
        { id: draft.id, from, to, cc: '', bcc: '', subject, html },
        draft.version,
      )
      const owner = await accountForAddress(db, env, from)
      await sendStoredDraft(env, db, actor.email, draft.id, transportFor(env, owner), undefined, {
        actor,
        account: owner,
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
    const scope = addressScopeClause(apiKey)
    const [exists] = await db.all<{ id: string }>(
      `SELECT id FROM messages WHERE thread_id=? ${scope.sql} LIMIT 1`,
      threadId,
      ...scope.params,
    )
    if (!exists) throw new Problem(404, 'Thread not found or outside key address scope.')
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
    )
    return { ok: true, ...res }
  }

  throw new Problem(404, `Unknown MCP tool: ${name}`)
}
