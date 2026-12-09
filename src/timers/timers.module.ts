import { Module } from '@nestjs/common';
import { RacesModule } from '../races/races.module.js';
import { TimersController } from './timers.controller.js';

@Module({
  imports: [RacesModule],
  controllers: [TimersController],
})
export class TimersModule {}
