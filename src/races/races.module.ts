import { Module } from '@nestjs/common';
import { RaceContextRepository } from './race-context.repository.js';
import { RacesController } from './races.controller.js';

@Module({
  controllers: [RacesController],
  providers: [RaceContextRepository],
  exports: [RaceContextRepository],
})
export class RacesModule {}
