import { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * Replaces the original message indexes with ones that keep the (createAt, id)
 * row-value cursor and the `ORDER BY createAt DESC, id DESC` fully indexed,
 * and lets the published/received tabs seek on `out`.
 *
 * `out` moves to the tail of the first index so the COUNT(*)/SUM(out) aggregate
 * stays covered exactly as before.
 */
export class messageIndexes1797571200000 implements MigrationInterface {
  name = 'messageIndexes1797571200000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_MessageEntity_connection_createAt"`)
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_MessageEntity_connection_createAt_id" ON "MessageEntity" ("connection_id", "createAt", "id", "out")`,
    )
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_MessageEntity_connection_out_createAt_id" ON "MessageEntity" ("connection_id", "out", "createAt", "id")`,
    )
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_MessageEntity_connection_topic"`)
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_MessageEntity_connection_topic_createAt_id" ON "MessageEntity" ("connection_id", "topic", "createAt", "id")`,
    )
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_MessageEntity_connection_topic_createAt_id"`)
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_MessageEntity_connection_out_createAt_id"`)
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_MessageEntity_connection_createAt_id"`)
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_MessageEntity_connection_createAt" ON "MessageEntity" ("connection_id", "createAt", "out")`,
    )
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_MessageEntity_connection_topic" ON "MessageEntity" ("connection_id", "topic")`,
    )
  }
}
