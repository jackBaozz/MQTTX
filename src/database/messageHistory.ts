import type { EntityManager } from 'typeorm'
import moment from 'moment'
import { sqliteDateFormat } from '@/utils/time'

export interface HistoryFilter {
  connectionId?: string
  topic?: string
  payload?: string
  out?: number
  qos?: number
  retain?: number
  start?: string
  end?: string
}
export interface HistoryRow {
  id: string
  connectionId: string
  createAt: string
  topic: string
  payload: string
  out: number
  qos: 0 | 1 | 2
  retain: number
  meta?: string
}
export interface HistoryConnection {
  id: string
  name: string
  host: string
  port: number
  days: number
  count?: number
  bytes?: number
}
export interface HistorySnapshot {
  maxRowId: number
  revision: number
}
export interface HistoryPage {
  snapshot?: HistorySnapshot
  offset?: number
  limit: number
  before?: Pick<HistoryRow, 'createAt' | 'id'>
  full?: boolean
}

export const containsPattern = (term: string): string => '%' + term.replace(/[\\%_]/g, (char) => '\\' + char) + '%'

// All history reads and writes share the main process SQLite connection. Track deletions
// in its temp schema only. Even a single deletion can shift OFFSET or free a rowid for reuse.
// Trigger changes roll back with the delete. No per-message state or overhead on insert.
async function historyBoundary(db: EntityManager, connectionId?: string): Promise<HistorySnapshot> {
  await db.query(`CREATE TEMP TABLE IF NOT EXISTS HistoryRevisions(scope TEXT PRIMARY KEY, revision INTEGER NOT NULL)`)
  await db.query(`CREATE TEMP TRIGGER IF NOT EXISTS historyDeleted AFTER DELETE ON main.MessageEntity
    BEGIN
      UPDATE HistoryRevisions SET revision=revision+1 WHERE scope='' OR scope=OLD.connection_id;
    END`)
  const scope = connectionId || ''
  await db.query('INSERT OR IGNORE INTO HistoryRevisions VALUES (?,0)', [scope])
  // Match the maximum to the tracked scope: deleting another connection's last row
  // can make its rowid available to the next insert on this connection.
  const where = scope ? ' WHERE connection_id=?' : ''
  return (
    await db.query(
      `SELECT revision,(SELECT COALESCE(MAX(rowid),0) FROM MessageEntity${where}) AS maxRowId FROM HistoryRevisions WHERE scope=?`,
      scope ? [scope, scope] : [scope],
    )
  )[0]
}

export async function readHistory(db: EntityManager, filter: HistoryFilter, page: HistoryPage) {
  const snapshot = page.snapshot ?? (await historyBoundary(db, filter.connectionId))
  if (page.snapshot) {
    const [current] = await db.query('SELECT revision FROM temp.HistoryRevisions WHERE scope=?', [
      filter.connectionId || '',
    ])
    if (snapshot.revision !== current?.revision) return { expired: true, rows: [] as HistoryRow[], total: 0, snapshot }
  }
  const terms = ['rowid <= ?']
  const args: (number | string)[] = [snapshot.maxRowId]
  const add = (sql: string, value: string | number) => {
    terms.push(sql)
    args.push(value)
  }
  if (filter.connectionId) add('connection_id = ?', filter.connectionId)
  for (const key of ['out', 'qos', 'retain'] as const) {
    const value = filter[key]
    if (value != null) add(key + ' = ?', value)
  }
  for (const key of ['topic', 'payload'] as const) {
    const value = filter[key]
    if (value) add(key + " LIKE ? ESCAPE '\\'", containsPattern(value))
  }
  if (filter.start) add('createAt >= ?', filter.start.replace(/:000$/, ''))
  if (filter.end) add('createAt <= ?', filter.end)
  if (page.before) {
    terms.push('(createAt,id) < (?,?)')
    args.push(page.before.createAt, page.before.id)
  }
  const from = ' FROM MessageEntity WHERE ' + terms.join(' AND ')
  const total: number = page.snapshot == null ? (await db.query('SELECT COUNT(*) AS n' + from, args))[0].n : 0
  let limit = Math.min(200, Math.max(1, page.limit))
  // Bound IPC and JSON/CSV buffers for large payloads. Always make progress on one oversized row.
  if (page.full) {
    const sizes: { bytes: number }[] = await db.query(
      'SELECT length(CAST(payload AS blob)) + length(CAST(topic AS blob)) + coalesce(length(CAST(meta AS blob)),0) AS bytes' +
        from +
        ' ORDER BY createAt DESC,id DESC LIMIT ? OFFSET ?',
      [...args, limit, page.offset ?? 0],
    )
    if (!sizes.length) return { expired: false, rows: [] as HistoryRow[], total, snapshot }
    let bytes = 0
    limit = 0
    for (const row of sizes) {
      bytes += row.bytes
      if (limit && bytes > 4 * 1024 * 1024) break
      limit++
    }
  }
  const fields = page.full ? 'payload,meta' : 'substr(payload,1,240) AS payload'
  const rows: HistoryRow[] = await db.query(
    'SELECT id,connection_id AS connectionId,createAt,topic,out,CAST(qos AS integer) AS qos,retain,' +
      fields +
      from +
      ' ORDER BY createAt DESC,id DESC LIMIT ? OFFSET ?',
    [...args, limit, page.offset ?? 0],
  )
  return { expired: false, rows, total, snapshot }
}

export function historyConnections(db: EntityManager, stats: boolean): Promise<HistoryConnection[]> {
  // Logical content size in UTF-8 bytes. SQLite pages and indexes are shared across connections.
  return db.query(`SELECT c.id,c.name,c.host,c.port,COALESCE(r.days,0) AS days
    ${stats ? ',COUNT(m.id) AS count,COALESCE(SUM(length(CAST(m.topic AS blob))+length(CAST(m.payload AS blob))),0) AS bytes' : ''}
    FROM ConnectionEntity c LEFT JOIN HistoryRetention r ON r.connectionId=c.id
    ${stats ? 'LEFT JOIN MessageEntity m ON m.connection_id=c.id GROUP BY c.id' : ''}
    ORDER BY c.name COLLATE NOCASE,c.id`)
}

export async function setRetention(db: EntityManager, id: string, days: number) {
  if (!id || !Number.isInteger(days) || days < 0 || days > 36500) throw new RangeError('Invalid retention policy')
  if (days === 0) await db.query('DELETE FROM HistoryRetention WHERE connectionId=?', [id])
  else await db.query('INSERT OR REPLACE INTO HistoryRetention(connectionId,days) VALUES (?,?)', [id, days])
}

// Read the policy inside each batch so turning it off also stops a cleanup already in progress.
export async function pruneHistory(db: EntityManager, id: string, now = new Date()): Promise<number> {
  return db.transaction(async (tx) => {
    const [policy] = await tx.query('SELECT days FROM HistoryRetention WHERE connectionId=?', [id])
    if (!policy) return 0
    const cutoff = moment(now).subtract(policy.days, 'days').format(sqliteDateFormat)
    const rows: { id: string }[] = await tx.query(
      'SELECT id FROM MessageEntity WHERE connection_id=? AND createAt < ? ORDER BY createAt,id LIMIT 500',
      [id, cutoff],
    )
    if (!rows.length) return 0
    const ids = rows.map((row) => row.id)
    const list = '(' + ids.map(() => '?').join(',') + ')'
    await tx.query('UPDATE TopicNodeEntity SET messageId=NULL WHERE messageId IN ' + list, ids)
    await tx.query('DELETE FROM MessageEntity WHERE id IN ' + list, ids)
    return ids.length
  })
}
