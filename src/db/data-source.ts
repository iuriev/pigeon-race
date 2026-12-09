import 'reflect-metadata';
import { DataSource, type DataSourceOptions } from 'typeorm';
import { config } from '../config.js';
import { EventConflictEntity } from './event-conflict.entity.js';
import { EventEntity } from './event.entity.js';
import { Init1760000000000 } from './migrations/1760000000000-init.js';
import { ConflictHash1760000000001 } from './migrations/1760000000001-conflict-hash.js';

export function dataSourceOptions(databaseUrl: string): DataSourceOptions {
  return {
    type: 'postgres',
    url: databaseUrl,
    entities: [EventEntity, EventConflictEntity],
    migrations: [Init1760000000000, ConflictHash1760000000001],
    migrationsRun: true,
    synchronize: false,
  };
}

/** Used by the TypeORM CLI (npm run migration:*). */
export default new DataSource(dataSourceOptions(config.databaseUrl));
