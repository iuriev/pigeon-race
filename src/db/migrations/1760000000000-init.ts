import type { MigrationInterface, QueryRunner } from 'typeorm';

export class Init1760000000000 implements MigrationInterface {
  name = 'Init1760000000000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "events" (
        "id" bigserial PRIMARY KEY,
        "type" text NOT NULL,
        "idem_key" text NOT NULL,
        "payload" jsonb NOT NULL,
        "raw" jsonb NOT NULL,
        "race_id" text,
        "timer_id" text,
        "ring" text,
        "received_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "uq_events_idem_key" UNIQUE ("idem_key")
      )`);
    await q.query(`CREATE INDEX "idx_events_type" ON "events" ("type")`);
    await q.query(`CREATE INDEX "idx_events_race_id" ON "events" ("race_id")`);
    await q.query(
      `CREATE INDEX "idx_events_timer_id" ON "events" ("timer_id")`,
    );
    await q.query(`
      CREATE TABLE "event_conflicts" (
        "id" bigserial PRIMARY KEY,
        "idem_key" text NOT NULL,
        "raw" jsonb NOT NULL,
        "received_at" timestamptz NOT NULL DEFAULT now()
      )`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "event_conflicts"`);
    await q.query(`DROP TABLE "events"`);
  }
}
