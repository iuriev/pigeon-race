import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ConflictHash1760000000001 implements MigrationInterface {
  name = 'ConflictHash1760000000001';

  async up(q: QueryRunner): Promise<void> {
    // Conflict rows are only an audit trail; drop pre-hash rows rather than invent hashes.
    await q.query(`DELETE FROM "event_conflicts"`);
    await q.query(
      `ALTER TABLE "event_conflicts" ADD COLUMN "payload_hash" text NOT NULL`,
    );
    await q.query(
      `ALTER TABLE "event_conflicts" ADD CONSTRAINT "uq_event_conflicts_key_hash" UNIQUE ("idem_key", "payload_hash")`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE "event_conflicts" DROP CONSTRAINT "uq_event_conflicts_key_hash"`,
    );
    await q.query(`ALTER TABLE "event_conflicts" DROP COLUMN "payload_hash"`);
  }
}
