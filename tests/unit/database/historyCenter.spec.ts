import 'reflect-metadata'
import { createConnection, type Connection } from 'typeorm'
import { expect } from 'chai'
import { messageHistory1798675200000 } from '@/database/migration/1798675200000-messageHistory'
import { historyConnections, pruneHistory, readHistory, setRetention } from '@/database/messageHistory'

describe('History center SQLite', () => {
  let db: Connection
  beforeEach(async () => {
    db = await createConnection({ name: 'history-center', type: 'sqlite', database: ':memory:' })
    await db.query('PRAGMA foreign_keys=ON')
    await db.query('CREATE TABLE ConnectionEntity(id TEXT PRIMARY KEY,name TEXT,host TEXT,port INTEGER)')
    await db.query(
      'CREATE TABLE MessageEntity(id TEXT PRIMARY KEY,connection_id TEXT,createAt TEXT,topic TEXT,out BOOLEAN,qos TEXT,retain BOOLEAN,payload TEXT,meta TEXT)',
    )
    await db.query('CREATE TABLE TopicNodeEntity(id TEXT PRIMARY KEY,messageId TEXT REFERENCES MessageEntity(id))')
    await new messageHistory1798675200000().up(db.createQueryRunner())
    await db.query(
      "INSERT INTO ConnectionEntity VALUES('a','A','localhost',1883),('b','B','localhost',1883),('empty','C','localhost',1883)",
    )
    await db.query(`INSERT INTO MessageEntity VALUES
      ('1','a','2026-01-01 10:00:00:012','x_1',0,0,0,'100%中',NULL),
      ('2','b','2026-01-01 10:00:00:012','xX1',0,0,0,'100X中',NULL),
      ('3','a','2026-01-02 10:00:00:000','y',1,2,1,'ok',NULL)`)
  })
  afterEach(async () => {
    await db.close()
  })
  it('combines literal text, zeros, connection and inclusive millisecond filters', async () => {
    const time = '2026-01-01 10:00:00:012'
    const result = await readHistory(
      db.manager,
      { topic: '_', payload: '%', start: time, end: time, out: 0, qos: 0, retain: 0 },
      { limit: 20 },
    )
    expect(result.rows.map((row) => row.id)).to.deep.equal(['1'])
    expect(
      (await readHistory(db.manager, { connectionId: 'a', out: 1, retain: 1, qos: 2 }, { limit: 1 })).rows[0].qos,
    ).to.equal(2)
    expect((await readHistory(db.manager, { end: '2026-01-01 10:00:00:011' }, { limit: 20 })).total).to.equal(0)
  })
  it('keeps cross-connection page jumps and export cursors stable while receiving messages', async () => {
    const { rows, total, snapshot } = await readHistory(db.manager, {}, { limit: 2 })
    expect(total).to.equal(3)
    expect(rows.map((row) => row.id)).to.deep.equal(['3', '2'])
    await db.query("INSERT INTO MessageEntity VALUES('4','b','2026-01-03','z',0,0,0,'new',NULL)")
    for (const page of [{ offset: 2 }, { before: rows[1], full: true }]) {
      expect(
        (await readHistory(db.manager, {}, { snapshot, limit: 2, ...page })).rows.map((row) => row.id),
      ).to.deep.equal(['1'])
    }
    expect((await readHistory(db.manager, {}, { limit: 20 })).total).to.equal(4)
  })
  it('invalidates pages and exports if SQLite reuses a deleted rowid', async () => {
    const { snapshot } = await readHistory(db.manager, {}, { limit: 1 })
    await db.query("DELETE FROM MessageEntity WHERE id='3'")
    await db.query("INSERT INTO MessageEntity VALUES('4','a','2026-01-01','z',0,0,0,'replacement',NULL)")
    expect(await db.query("SELECT rowid FROM MessageEntity WHERE id='4'")).to.deep.equal([{ rowid: 3 }])
    for (const full of [false, true]) {
      const result = await readHistory(db.manager, {}, { snapshot, limit: 50, full })
      expect(result.rows).to.deep.equal([])
      expect(result.expired).to.equal(true)
    }
    expect((await readHistory(db.manager, {}, { limit: 50 })).rows.map((r) => r.id)).to.include('4')
  })
  it('keeps an unrelated connection stable across reuse and rolls back invalidation with a delete', async () => {
    const filter = { connectionId: 'b' }
    const { snapshot } = await readHistory(db.manager, filter, { limit: 10 })
    await db.query('BEGIN')
    await db.query("DELETE FROM MessageEntity WHERE id='2'")
    await db.query('ROLLBACK')
    await db.query("DELETE FROM MessageEntity WHERE id='3'")
    await db.query("INSERT INTO MessageEntity VALUES('4','b','2026-01-01','z',0,0,0,'replacement',NULL)")
    const next = await readHistory(db.manager, filter, { limit: 10, snapshot, full: true })
    expect(next.expired).to.equal(false)
    expect(next.rows.map((row) => row.id)).to.deep.equal(['2'])
    await setRetention(db.manager, 'b', 1)
    await pruneHistory(db.manager, 'b', new Date(2026, 1, 1))
    expect((await readHistory(db.manager, filter, { limit: 10, snapshot, full: true })).expired).to.equal(true)
  })
  it('bounds large payload previews and export batches without losing the next page', async () => {
    const content = 'A'.repeat(4 * 1024 * 1024 + 10)
    await db.query("UPDATE MessageEntity SET payload=? WHERE id='3'", [content])
    const first = await readHistory(db.manager, {}, { limit: 50 })
    expect(first.rows[0].payload.length).to.equal(240)
    const page = { limit: 50, snapshot: first.snapshot, full: true }
    const batch = await readHistory(db.manager, {}, page)
    expect(batch.rows).to.have.length(1)
    expect(batch.rows[0].payload.length).to.equal(content.length)
    expect(
      (await readHistory(db.manager, {}, { ...page, before: batch.rows[0] })).rows.map((row) => row.id),
    ).to.deep.equal(['2', '1'])
  })
  it('reports UTF-8 bytes including empty connections and only deletes expired rows with a policy', async () => {
    const stats = await historyConnections(db.manager, true)
    expect(stats[0]).to.include({ bytes: 13, count: 2, days: 0 })
    expect(stats[2]).to.include({ bytes: 0, count: 0 })
    const now = new Date(2026, 0, 3, 10)
    expect(await pruneHistory(db.manager, 'a', now)).to.equal(0)
    await db.query("INSERT INTO TopicNodeEntity VALUES('node','1')")
    await setRetention(db.manager, 'a', 1)
    expect(await pruneHistory(db.manager, 'a', now)).to.equal(1)
    expect(await db.query('SELECT * FROM TopicNodeEntity')).to.deep.equal([{ id: 'node', messageId: null }])
    expect((await readHistory(db.manager, {}, { limit: 20 })).rows.map((row) => row.id)).to.deep.equal(['3', '2'])
    await setRetention(db.manager, 'a', 0)
    expect(await pruneHistory(db.manager, 'a', new Date(2030, 1, 1))).to.equal(0)
  })
  it('rechecks the policy between batches and drops it when deleting the connection', async () => {
    await db.query(`WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<510)
      INSERT INTO MessageEntity(id,connection_id,createAt) SELECT 'old'||x,'a','2000-01-01' FROM n`)
    await setRetention(db.manager, 'a', 1)
    expect(await pruneHistory(db.manager, 'a', new Date(2025, 0, 1))).to.equal(500)
    await setRetention(db.manager, 'a', 0)
    expect(await pruneHistory(db.manager, 'a')).to.equal(0)
    await setRetention(db.manager, 'a', 30)
    await db.query("DELETE FROM ConnectionEntity WHERE id='a'")
    expect(await db.query('SELECT * FROM HistoryRetention')).to.deep.equal([])
  })
})
