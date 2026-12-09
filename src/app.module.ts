import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { config } from './config.js';
import { dataSourceOptions } from './db/data-source.js';
import { EventsModule } from './events/events.module.js';
import { HealthController } from './health/health.controller.js';
import { RacesModule } from './races/races.module.js';
import { TimersModule } from './timers/timers.module.js';

@Module({
  imports: [
    TypeOrmModule.forRootAsync({
      useFactory: () => dataSourceOptions(config.databaseUrl),
    }),
    EventsModule,
    RacesModule,
    TimersModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
