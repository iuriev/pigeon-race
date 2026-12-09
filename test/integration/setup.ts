import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import pg from 'pg';

const databaseUrl =
  process.env.DATABASE_URL ??
  'postgres://pigeon:pigeon@localhost:5432/pigeon_test';

async function ensureDatabase(): Promise<void> {
  const url = new URL(databaseUrl);
  const dbName = decodeURIComponent(url.pathname.slice(1));
  url.pathname = '/postgres';
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  try {
    const found = await client.query(
      'SELECT 1 FROM pg_database WHERE datname = $1',
      [dbName],
    );
    if (found.rowCount === 0) {
      await client.query(`CREATE DATABASE "${dbName.replace(/"/g, '""')}"`);
    }
  } finally {
    await client.end();
  }
}

/** Boots the real AppModule against DATABASE_URL (migrations run on init). */
export async function createTestApp(): Promise<INestApplication> {
  await ensureDatabase();
  process.env.DATABASE_URL = databaseUrl;
  const { AppModule } = await import('../../src/app.module.js');
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>();
  const { configureApp } = await import('../../src/configure-app.js');
  configureApp(app);
  await app.init();
  return app;
}

export async function truncateAll(app: INestApplication): Promise<void> {
  await app
    .get(DataSource)
    .query('TRUNCATE TABLE events, event_conflicts RESTART IDENTITY');
}
