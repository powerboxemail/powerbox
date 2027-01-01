import type { Store } from '@powerbox/storage'
import type { AccessScope } from './access-scope'
import { addressSql } from './access-scope'

export type SyncEntity =
  | 'message'
  | 'draft'
  | 'address'
  | 'domain'
  | 'label'
  | 'muted'
  | 'blocked'
  | 'assignment'
  | 'follow_up'
  | 'rule'

export type SyncOp = 'upsert' | 'delete'

export type SyncChange = {
  seq: number
  entity: SyncEntity
  id: string
  op: SyncOp
  payload: Record<string, unknown> | null
  at: number
}

export type SyncDelta = {
  cursor: number
  latestSeq: number
  hasMore: boolean
  reset: boolean
  changes: SyncChange[]
}

export type SyncScopeMeta = {
  address?: string | null
  owner?: string | null
}

export const SYNC_RETENTION_MS = 30 * 86_400_000
export const IDEMPOTENCY_RETENTION_MS = 24 * 3_600_000

/** Records one workspace change in the monotonic sync log and returns its seq. */
export async function recordSync(
  db: Store,
  entity: SyncEntity,
  entityId: string,
  op: SyncOp = 'upsert',
  payload?: Record<string, unknown> | null,
  at = Date.now(),
  meta?: SyncScopeMeta,
): Promise<number> {
  const [row] = await db.all<{ seq: number }>(
    'INSERT INTO sync_log(entity, entity_id, op, payload, at, address, owner) VALUES (?,?,?,?,?,?,?) RETURNING seq',
    entity,
    entityId,
    op,
    payload ? JSON.stringify(payload) : null,
    at,
    meta?.address ? meta.address.toLowerCase() : null,
    meta?.owner ? meta.owner.toLowerCase() : null,
  )
  return row?.seq ?? 0
}

/** Records a batch of changes for the same entity type and operation, in one write. */
export async function recordSyncBatch(
  db: Store,
  entity: SyncEntity,
  ids: readonly string[],
  op: SyncOp = 'upsert',
  payload?: Record<string, unknown> | null,
  at = Date.now(),
  meta?: SyncScopeMeta,
): Promise<number> {
  if (!ids.length) return 0
  const rows = await db.all<{ seq: number }>(
    `INSERT INTO sync_log(entity, entity_id, op, payload, at, address, owner)
     SELECT ?, value, ?, ?, ?, ?, ? FROM json_each(?) ORDER BY key RETURNING seq`,
    entity,
    op,
    payload ? JSON.stringify(payload) : null,
    at,
    meta?.address ? meta.address.toLowerCase() : null,
    meta?.owner ? meta.owner.toLowerCase() : null,
    JSON.stringify(ids),
  )
  return rows.reduce((last, r) => Math.max(last, r.seq), 0)
}

/** Latest committed sequence number for this workspace (0 if none yet). */
export async function latestSeq(db: Store): Promise<number> {
  const [row] = await db.all<{ seq: number }>(
    'SELECT max(coalesce((SELECT max(seq) FROM sync_log), 0), coalesce((SELECT pruned_through FROM sync_meta WHERE id=1), 0)) AS seq',
  )
  return row?.seq ?? 0
}

/**
 * Returns changes strictly after `cursor`. When `cursor` is older than the
 * pruned history window (or ahead of the server), sets `reset: true` so the
 * client knows to re-bootstrap from snapshot endpoints.
 */
export async function syncDelta(
  db: Store,
  cursor: number,
  limit = 500,
  filter?: { scope: AccessScope; owner?: string },
): Promise<SyncDelta> {
  const capped = Math.max(1, Math.min(1000, Math.floor(limit)))
  const [meta] = await db.all<{ pruned_through: number }>(
    'SELECT pruned_through FROM sync_meta WHERE id=1',
  )
  const pruned = meta?.pruned_through ?? 0
  const latest = await latestSeq(db)
  if (cursor < pruned || cursor > latest) {
    return {
      cursor: latest,
      latestSeq: latest,
      hasMore: false,
      reset: true,
      changes: [],
    }
  }
  const where = ['seq > ?']
  const args: (string | number)[] = [cursor]
  if (filter && !filter.scope.unrestricted) {
    const addrClause = addressSql(filter.scope, 'address')
    const owner = filter.owner?.toLowerCase() ?? ''
    if (addrClause) {
      // Drafts belong to their owner; mailbox entities must match allowed addresses;
      // workspace-level domain/blocked events with NULL address & NULL owner remain visible
      // only if they aren't message/assignment/label/muted/draft events.
      where.push(
        `((entity = 'draft' AND lower(coalesce(owner,'')) = ?)
          OR (entity <> 'draft' AND address IS NOT NULL AND ${addrClause.sql})
          OR (entity IN ('domain','blocked') AND address IS NULL AND owner IS NULL))`,
      )
      args.push(owner, ...addrClause.args)
    } else if (owner) {
      where.push(
        `(entity <> 'draft' OR lower(coalesce(owner,'')) = ?)`,
      )
      args.push(owner)
    }
  }
  const rows = await db.all<{
    seq: number
    entity: SyncEntity
    entity_id: string
    op: SyncOp
    payload: string | null
    at: number
  }>(
    `SELECT seq, entity, entity_id, op, payload, at FROM sync_log WHERE ${where.join(' AND ')} ORDER BY seq ASC LIMIT ?`,
    ...args,
    capped + 1,
  )
  const hasMore = rows.length > capped
  const page = hasMore ? rows.slice(0, capped) : rows
  const nextCursor = hasMore ? page[page.length - 1].seq : latest
  return {
    cursor: nextCursor,
    latestSeq: latest,
    hasMore,
    reset: false,
    changes: page.map((r) => ({
      seq: r.seq,
      entity: r.entity,
      id: r.entity_id,
      op: r.op,
      payload: r.payload ? (JSON.parse(r.payload) as Record<string, unknown>) : null,
      at: r.at,
    })),
  }
}

/** Prunes expired sync_log, idempotency_keys and device_codes during housekeeping. */
export async function syncHousekeeping(db: Store, now = Date.now()) {
  const cutoff = now - SYNC_RETENTION_MS
  const [maxPruned] = await db.all<{ seq: number | null }>(
    'SELECT max(seq) AS seq FROM sync_log WHERE at < ?',
    cutoff,
  )
  if (maxPruned?.seq) {
    await db.run(
      'UPDATE sync_meta SET pruned_through = max(pruned_through, ?) WHERE id=1',
      maxPruned.seq,
    )
    await db.run('DELETE FROM sync_log WHERE seq <= ?', maxPruned.seq)
  }
  await db.run(
    'DELETE FROM idempotency_keys WHERE created_at < ?',
    now - IDEMPOTENCY_RETENTION_MS,
  )
  await db.run('DELETE FROM device_codes WHERE expires_at < ?', now)
}
