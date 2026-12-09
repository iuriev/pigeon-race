import { Controller, Get, NotFoundException, Param } from '@nestjs/common';
import { config } from '../config.js';
import {
  computeRaceReport,
  toResults,
  type EntryReport,
  type RaceReport,
} from '../domain/race-report.js';
import { RaceContextRepository } from './race-context.repository.js';

const iso = (ms: number): string => new Date(ms).toISOString();

const notFound = (): NotFoundException =>
  new NotFoundException({ message: 'race not found' });

/** Spec §5.3: the report with every instant rendered as an ISO-8601 UTC string. */
function renderReport(r: RaceReport) {
  return {
    raceId: r.raceId,
    releaseAt: iso(r.releaseAt),
    entries: r.entries.map((e: EntryReport) => ({
      ring: e.ring,
      loftId: e.loftId,
      status: e.status,
      distanceM: e.distanceM,
      speedMPerMin: e.speedMPerMin,
      finish: e.finish && {
        timerId: e.finish.timerId,
        seq: e.finish.seq,
        ringRead: e.finish.ringRead,
        rawClock: iso(e.finish.rawClock),
        trueTime: iso(e.finish.trueTime),
        offsetMs: e.finish.offsetMs,
        loftTier: e.finish.loftTier,
        timerSuspicious: e.finish.timerSuspicious,
      },
    })),
    timers: r.timers.map((t) => ({
      timerId: t.timerId,
      loftId: t.loftId,
      tier: t.tier,
    })),
  };
}

@Controller('races')
export class RacesController {
  constructor(private readonly repo: RaceContextRepository) {}

  @Get()
  async list(): Promise<{ raceId: string; releaseAt: string }[]> {
    const races = await this.repo.listRaces();
    return races.map((r) => ({
      raceId: r.raceId,
      releaseAt: iso(r.releaseAt),
    }));
  }

  /** Spec §5.2: exactly [{ring, speed_m_per_min}], or 404 for a race without a race event. */
  @Get(':raceId/results')
  async results(
    @Param('raceId') raceId: string,
  ): Promise<{ ring: string; speed_m_per_min: number }[]> {
    const input = await this.repo.load(raceId);
    if (!input) throw notFound();
    return toResults(computeRaceReport(input, config.clockToleranceMs));
  }

  @Get(':raceId/report')
  async report(@Param('raceId') raceId: string) {
    const input = await this.repo.load(raceId);
    if (!input) throw notFound();
    return renderReport(computeRaceReport(input, config.clockToleranceMs));
  }
}
