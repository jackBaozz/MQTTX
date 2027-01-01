import type { MigrationInterface, QueryRunner } from 'typeorm'

export class messageHistory1798675200000 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query('CREATE INDEX IF NOT EXISTS IDX_MessageEntity_time_id ON MessageEntity(createAt,id)')
    await db.query(`CREATE TABLE IF NOT EXISTS HistoryRetention (
      connectionId varchar PRIMARY KEY REFERENCES ConnectionEntity(id) ON DELETE CASCADE,
      days integer NOT NULL CHECK(days BETWEEN 1 AND 36500)
    )`)
  }

  async down(db: QueryRunner) {
    await db.query('DROP TABLE IF EXISTS HistoryRetention')
    await db.query('DROP INDEX IF EXISTS IDX_MessageEntity_time_id')
  }
}
