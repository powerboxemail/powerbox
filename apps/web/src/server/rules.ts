import type { Store } from '@powerbox/storage'
import { Problem } from './access'
import {
  addressSql,
  assertWriteAddress,
  type AccessScope,
} from './access-scope'
import { recordSync } from './sync'

export const RULE_FOLDERS = ['archive', 'trash', 'quarantine'] as const
export type RuleFolder = (typeof RULE_FOLDERS)[number]

export type InboxRule = {
  id: string
  name: string
  enabled: boolean
  position: number
  address: string | null
  matchFrom: string | null
  matchTo: string | null
  matchSubject: string | null
  matchHasAttachment: boolean
  actionFolder: RuleFolder | null
  actionLabel: string | null
  actionMarkRead: boolean
  actionStar: boolean
  actionMute: boolean
  actionAssign: string | null
  stopProcessing: boolean
  createdBy: string
  createdAt: number
  updatedAt: number
}

export type RuleInput = {
  name: string
  enabled?: boolean
  position?: number
  address?: string | null
  matchFrom?: string | null
  matchTo?: string | null
  matchSubject?: string | null
  matchHasAttachment?: boolean
  actionFolder?: RuleFolder | null
  actionLabel?: string | null
  actionMarkRead?: boolean
  actionStar?: boolean
  actionMute?: boolean
  actionAssign?: string | null
  stopProcessing?: boolean
}

type RuleRow = {
  id: string
  name: string
  enabled: number
  position: number
  address: string | null
  match_from: string | null
  match_to: string | null
  match_subject: string | null
  match_has_attachment: number | null
  action_folder: string | null
  action_label: string | null
  action_mark_read: number
  action_star: number
  action_mute: number
  action_assign: string | null
  stop_processing: number
  created_by: string
  created_at: number
  updated_at: number
}

const LABEL = /^[^\r\n\u0000-\u001f]{1,40}$/
const EMAIL = /^[^\s@<>(),;:"[\]\\]+@[^\s@<>(),;:"[\]\\]+\.[^\s@<>(),;:"[\]\\]+$/
const MAX_RULES = 200

function toRule(row: RuleRow): InboxRule {
  return {
    id: row.id,
    name: row.name,
    enabled: !!row.enabled,
    position: row.position,
    address: row.address,
    matchFrom: row.match_from,
    matchTo: row.match_to,
    matchSubject: row.match_subject,
    matchHasAttachment: !!row.match_has_attachment,
    actionFolder: (RULE_FOLDERS as readonly string[]).includes(
      row.action_folder ?? '',
    )
      ? (row.action_folder as RuleFolder)
      : null,
    actionLabel: row.action_label,
    actionMarkRead: !!row.action_mark_read,
    actionStar: !!row.action_star,
    actionMute: !!row.action_mute,
    actionAssign: row.action_assign,
    stopProcessing: !!row.stop_processing,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

const cleanOptional = (value: string | null | undefined, max: number) => {
  const trimmed = value?.trim() ?? ''
  if (!trimmed) return null
  if (trimmed.length > max)
    throw new Problem(400, `Value must be at most ${max} characters.`)
  return trimmed
}

function normalizeRule(input: RuleInput, accessScope?: AccessScope) {
  const name = input.name.trim()
  if (!name || name.length > 80)
    throw new Problem(400, 'Give the rule a name (1 to 80 characters).')

  const address = cleanOptional(input.address, 254)?.toLowerCase() ?? null
  if (address && !EMAIL.test(address))
    throw new Problem(400, 'Choose a valid mailbox address for this rule.')
  if (accessScope && !accessScope.unrestricted) {
    if (address) {
      assertWriteAddress(accessScope, address)
    } else if (!accessScope.workspaceWide) {
      throw new Problem(
        403,
        'Choose one of your mailboxes to scope this rule to.',
      )
    }
  }

  const matchFrom = cleanOptional(input.matchFrom, 254)
  const matchTo = cleanOptional(input.matchTo, 254)
  const matchSubject = cleanOptional(input.matchSubject, 200)
  const matchHasAttachment = !!input.matchHasAttachment

  if (!matchFrom && !matchTo && !matchSubject && !matchHasAttachment) {
    throw new Problem(
      400,
      'Add at least one condition (from, to, subject, or attachments).',
    )
  }

  const actionFolder = input.actionFolder ?? null
  if (actionFolder && !(RULE_FOLDERS as readonly string[]).includes(actionFolder))
    throw new Problem(400, 'Invalid destination folder for rule.')

  const actionLabel = cleanOptional(input.actionLabel, 40)
  if (actionLabel && !LABEL.test(actionLabel))
    throw new Problem(400, 'Labels are 1 to 40 characters.')

  const actionAssign = cleanOptional(input.actionAssign, 254)?.toLowerCase() ?? null
  if (actionAssign && !EMAIL.test(actionAssign))
    throw new Problem(400, 'Choose a valid teammate email to assign.')

  const actionMarkRead = !!input.actionMarkRead
  const actionStar = !!input.actionStar
  const actionMute = !!input.actionMute

  if (
    !actionFolder &&
    !actionLabel &&
    !actionMarkRead &&
    !actionStar &&
    !actionMute &&
    !actionAssign
  ) {
    throw new Problem(400, 'Choose at least one action for this rule.')
  }

  return {
    name,
    enabled: input.enabled ?? true,
    position: Number.isFinite(input.position) ? Math.round(input.position!) : 0,
    address,
    matchFrom,
    matchTo,
    matchSubject,
    matchHasAttachment,
    actionFolder,
    actionLabel,
    actionMarkRead,
    actionStar,
    actionMute,
    actionAssign,
    stopProcessing: !!input.stopProcessing,
  }
}

export async function listRules(
  db: Store,
  accessScope?: AccessScope,
): Promise<InboxRule[]> {
  if (accessScope && !accessScope.unrestricted && !accessScope.workspaceWide) {
    const clause = addressSql(accessScope, 'address')
    if (!clause) return []
    const rows = await db.all<RuleRow>(
      `SELECT * FROM inbox_rules WHERE address IS NOT NULL AND ${clause.sql} ORDER BY position ASC, created_at ASC`,
      ...clause.args,
    )
    return rows.map(toRule)
  }
  const rows = await db.all<RuleRow>(
    'SELECT * FROM inbox_rules ORDER BY position ASC, created_at ASC',
  )
  return rows.map(toRule)
}

export async function createRule(
  db: Store,
  input: RuleInput,
  actorEmail: string,
  accessScope?: AccessScope,
  now = Date.now(),
): Promise<InboxRule> {
  const [counted] = await db.all<{ n: number }>(
    'SELECT count(*) n FROM inbox_rules',
  )
  if ((counted?.n ?? 0) >= MAX_RULES)
    throw new Problem(400, `You can have at most ${MAX_RULES} inbox rules.`)
  const norm = normalizeRule(input, accessScope)
  const [maxPos] = await db.all<{ p: number | null }>(
    'SELECT max(position) p FROM inbox_rules',
  )
  const position =
    input.position !== undefined ? norm.position : (maxPos?.p ?? -1) + 1
  const id = crypto.randomUUID()
  await db.run(
    `INSERT INTO inbox_rules(
      id, name, enabled, position, address,
      match_from, match_to, match_subject, match_has_attachment,
      action_folder, action_label, action_mark_read, action_star, action_mute, action_assign,
      stop_processing, created_by, created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id,
    norm.name,
    norm.enabled ? 1 : 0,
    position,
    norm.address,
    norm.matchFrom,
    norm.matchTo,
    norm.matchSubject,
    norm.matchHasAttachment ? 1 : null,
    norm.actionFolder,
    norm.actionLabel,
    norm.actionMarkRead ? 1 : 0,
    norm.actionStar ? 1 : 0,
    norm.actionMute ? 1 : 0,
    norm.actionAssign,
    norm.stopProcessing ? 1 : 0,
    actorEmail,
    now,
    now,
  )
  await recordSync(db, 'rule', id, 'upsert', null, now, {
    address: norm.address,
  })
  const [created] = await db.all<RuleRow>(
    'SELECT * FROM inbox_rules WHERE id=?',
    id,
  )
  return toRule(created!)
}

export async function updateRule(
  db: Store,
  id: string,
  patch: Partial<RuleInput>,
  accessScope?: AccessScope,
  now = Date.now(),
): Promise<InboxRule> {
  const [existing] = await db.all<RuleRow>(
    'SELECT * FROM inbox_rules WHERE id=?',
    id,
  )
  if (!existing) throw new Problem(404, 'Rule not found.')
  const current = toRule(existing)
  if (accessScope && !accessScope.unrestricted) {
    if (current.address) assertWriteAddress(accessScope, current.address)
    else if (!accessScope.workspaceWide)
      throw new Problem(403, 'You do not have permission to edit workspace-wide rules.')
  }
  const merged: RuleInput = {
    name: patch.name ?? current.name,
    enabled: patch.enabled ?? current.enabled,
    position: patch.position ?? current.position,
    address: patch.address !== undefined ? patch.address : current.address,
    matchFrom: patch.matchFrom !== undefined ? patch.matchFrom : current.matchFrom,
    matchTo: patch.matchTo !== undefined ? patch.matchTo : current.matchTo,
    matchSubject:
      patch.matchSubject !== undefined ? patch.matchSubject : current.matchSubject,
    matchHasAttachment:
      patch.matchHasAttachment !== undefined
        ? patch.matchHasAttachment
        : current.matchHasAttachment,
    actionFolder:
      patch.actionFolder !== undefined ? patch.actionFolder : current.actionFolder,
    actionLabel:
      patch.actionLabel !== undefined ? patch.actionLabel : current.actionLabel,
    actionMarkRead:
      patch.actionMarkRead !== undefined
        ? patch.actionMarkRead
        : current.actionMarkRead,
    actionStar:
      patch.actionStar !== undefined ? patch.actionStar : current.actionStar,
    actionMute:
      patch.actionMute !== undefined ? patch.actionMute : current.actionMute,
    actionAssign:
      patch.actionAssign !== undefined ? patch.actionAssign : current.actionAssign,
    stopProcessing:
      patch.stopProcessing !== undefined
        ? patch.stopProcessing
        : current.stopProcessing,
  }
  const norm = normalizeRule(merged, accessScope)
  await db.run(
    `UPDATE inbox_rules SET
      name=?, enabled=?, position=?, address=?,
      match_from=?, match_to=?, match_subject=?, match_has_attachment=?,
      action_folder=?, action_label=?, action_mark_read=?, action_star=?, action_mute=?, action_assign=?,
      stop_processing=?, updated_at=?
     WHERE id=?`,
    norm.name,
    norm.enabled ? 1 : 0,
    norm.position,
    norm.address,
    norm.matchFrom,
    norm.matchTo,
    norm.matchSubject,
    norm.matchHasAttachment ? 1 : null,
    norm.actionFolder,
    norm.actionLabel,
    norm.actionMarkRead ? 1 : 0,
    norm.actionStar ? 1 : 0,
    norm.actionMute ? 1 : 0,
    norm.actionAssign,
    norm.stopProcessing ? 1 : 0,
    now,
    id,
  )
  await recordSync(db, 'rule', id, 'upsert', null, now, {
    address: norm.address,
  })
  const [updated] = await db.all<RuleRow>(
    'SELECT * FROM inbox_rules WHERE id=?',
    id,
  )
  return toRule(updated!)
}

export async function deleteRule(
  db: Store,
  id: string,
  accessScope?: AccessScope,
  now = Date.now(),
) {
  const [existing] = await db.all<RuleRow>(
    'SELECT * FROM inbox_rules WHERE id=?',
    id,
  )
  if (!existing) throw new Problem(404, 'Rule not found.')
  if (accessScope && !accessScope.unrestricted) {
    if (existing.address) assertWriteAddress(accessScope, existing.address)
    else if (!accessScope.workspaceWide)
      throw new Problem(
        403,
        'You do not have permission to delete workspace-wide rules.',
      )
  }
  await db.run('DELETE FROM inbox_rules WHERE id=?', id)
  await recordSync(db, 'rule', id, 'delete', null, now, {
    address: existing.address,
  })
}

export type RuleMessage = {
  address: string
  sender: string
  senderName: string | null
  subject: string
  hasAttachment: boolean
}

export type RuleDecision = {
  matchedRuleIds: string[]
  folder: RuleFolder | null
  labels: string[]
  markRead: boolean
  star: boolean
  mute: boolean
  assign: string | null
}

function matchAddressPattern(value: string, pattern: string) {
  const needle = pattern.trim().toLowerCase()
  const hay = value.trim().toLowerCase()
  if (!needle) return true
  if (needle.startsWith('@')) return hay.endsWith(needle)
  return hay.includes(needle)
}

export function matchesRule(rule: InboxRule, message: RuleMessage): boolean {
  if (
    rule.address &&
    rule.address.toLowerCase() !== message.address.trim().toLowerCase()
  ) {
    return false
  }
  if (rule.matchFrom) {
    const senderMatch = matchAddressPattern(message.sender, rule.matchFrom)
    const nameMatch =
      !rule.matchFrom.trim().startsWith('@') &&
      !!message.senderName &&
      message.senderName
        .toLowerCase()
        .includes(rule.matchFrom.trim().toLowerCase())
    if (!senderMatch && !nameMatch) return false
  }
  if (rule.matchTo && !matchAddressPattern(message.address, rule.matchTo)) {
    return false
  }
  if (
    rule.matchSubject &&
    !message.subject
      .toLowerCase()
      .includes(rule.matchSubject.trim().toLowerCase())
  ) {
    return false
  }
  if (rule.matchHasAttachment && !message.hasAttachment) {
    return false
  }
  return true
}

export async function evaluateRules(
  db: Store,
  message: RuleMessage,
): Promise<RuleDecision> {
  const rows = await db.all<RuleRow>(
    'SELECT * FROM inbox_rules WHERE enabled=1 AND (address IS NULL OR lower(address)=lower(?)) ORDER BY position ASC, created_at ASC',
    message.address,
  )
  const decision: RuleDecision = {
    matchedRuleIds: [],
    folder: null,
    labels: [],
    markRead: false,
    star: false,
    mute: false,
    assign: null,
  }
  if (!rows.length) return decision
  const labels = new Set<string>()
  for (const row of rows) {
    const rule = toRule(row)
    if (!matchesRule(rule, message)) continue
    decision.matchedRuleIds.push(rule.id)
    if (rule.actionFolder && !decision.folder) decision.folder = rule.actionFolder
    if (rule.actionLabel) labels.add(rule.actionLabel)
    if (rule.actionMarkRead) decision.markRead = true
    if (rule.actionStar) decision.star = true
    if (rule.actionMute) decision.mute = true
    if (rule.actionAssign && !decision.assign) decision.assign = rule.actionAssign
    if (rule.stopProcessing) break
  }
  decision.labels = [...labels]
  return decision
}

export async function runRuleOnExisting(
  db: Store,
  id: string,
  actorEmail: string,
  accessScope?: AccessScope,
  now = Date.now(),
): Promise<{ matched: number }> {
  const [row] = await db.all<RuleRow>('SELECT * FROM inbox_rules WHERE id=?', id)
  if (!row) throw new Problem(404, 'Rule not found.')
  const rule = toRule(row)
  if (accessScope && !accessScope.unrestricted) {
    if (rule.address) assertWriteAddress(accessScope, rule.address)
    else if (!accessScope.workspaceWide)
      throw new Problem(403, 'You do not have permission to run workspace-wide rules.')
  }

  const where = ["raw_key IS NOT NULL", "folder IN ('inbox','archive')"]
  const args: string[] = []
  if (rule.address) {
    where.push('lower(address)=lower(?)')
    args.push(rule.address)
  } else if (accessScope && !accessScope.unrestricted) {
    const clause = addressSql(accessScope, 'address')
    if (!clause) return { matched: 0 }
    where.push(clause.sql)
    args.push(...clause.args)
  }

  const candidates = await db.all<{
    id: string
    thread_id: string
    address: string
    folder: string
    sender: string
    sender_name: string | null
    subject: string
    attachments: string
  }>(
    `SELECT id, thread_id, address, folder, sender, sender_name, subject, attachments
     FROM messages WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT 200`,
    ...args,
  )

  let matched = 0
  for (const m of candidates) {
    let hasAttachment = false
    try {
      const parsed = JSON.parse(m.attachments)
      hasAttachment = Array.isArray(parsed) && parsed.length > 0
    } catch {
      hasAttachment = false
    }
    if (
      !matchesRule(rule, {
        address: m.address,
        sender: m.sender,
        senderName: m.sender_name,
        subject: m.subject,
        hasAttachment,
      })
    ) {
      continue
    }
    matched++
    const updates: string[] = []
    const updateArgs: (string | number | null)[] = []
    if (rule.actionFolder && m.folder !== rule.actionFolder) {
      updates.push('folder=?')
      updateArgs.push(rule.actionFolder)
      if (rule.actionFolder === 'trash') {
        updates.push('prior_folder=?')
        updateArgs.push(m.folder)
      }
    }
    if (rule.actionMarkRead) {
      updates.push('unread=0')
    }
    if (rule.actionStar) {
      updates.push('starred=1')
    }
    if (updates.length) {
      await db.run(
        `UPDATE messages SET ${updates.join(',')} WHERE id=?`,
        ...updateArgs,
        m.id,
      )
      await recordSync(db, 'message', m.id, 'upsert', null, now, {
        address: m.address.toLowerCase(),
      })
    }
    if (rule.actionLabel) {
      await db.run(
        'INSERT INTO message_labels(message_id,label,created_at) VALUES (?,?,?) ON CONFLICT DO NOTHING',
        m.id,
        rule.actionLabel,
        now,
      )
      await recordSync(db, 'label', m.id, 'upsert', { label: rule.actionLabel }, now, {
        address: m.address.toLowerCase(),
      })
    }
    if (rule.actionMute) {
      await db.run(
        'INSERT INTO muted_threads(thread_id,created_at) VALUES (?,?) ON CONFLICT DO NOTHING',
        m.thread_id,
        now,
      )
    }
    if (rule.actionAssign) {
      await db.run(
        'INSERT INTO thread_assignments(thread_id,assignee_email,assigned_by,updated_at) VALUES (?,?,?,?) ON CONFLICT(thread_id) DO NOTHING',
        m.thread_id,
        rule.actionAssign,
        actorEmail || rule.actionAssign,
        now,
      )
    }
  }
  return { matched }
}
