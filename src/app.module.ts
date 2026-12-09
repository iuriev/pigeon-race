import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { config } from './config.js';
import { dataSourceOptions } from './db/data-source.js';
import { EventsModule } from './events/events.module.js';
import { HealthController } from './health/health.controller.js';

@Module({
  imports: [
    TypeOrmModule.forRootAsync({
      useFactory: () => dataSourceOptions(config.databaseUrl),
    }),
    EventsModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
