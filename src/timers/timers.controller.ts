import { Controller, Get, NotFoundException, Param } from '@nestjs/common';
import { config } from '../config.js';
import { cmp } from '../domain/compare.js';
import {
  checkTimerIntegrity,
  type IntegrityReport,
} from '../domain/integrity.js';
import type { TimerEvent } from '../domain/types.js';
import { RaceContextRepository } from '../races/race-context.repository.js';

/** Spec §7 / ADR-0007: clock-integrity report per timer (the chosen dispute). */
@Controller('timers')
export class TimersController {
  constructor(private readonly repo: RaceContextRepository) {}

  /** Every timer that sent any timer event, sorted by timerId, with its verdict. */
  @Get()
  async list(): Promise<{ timerId: string; verdict: 'ok' | 'suspicious' }[]> {
    const byTimer = new Map<string, TimerEvent[]>();
    for (const e of await this.repo.timerEvents()) {
      const list = byTimer.get(e.timerId);
      if (list) list.push(e);
      else byTimer.set(e.timerId, [e]);
    }
    return [...byTimer.keys()].sort(cmp).map((timerId) => ({
      timerId,
      verdict: checkTimerIntegrity(
        timerId,
        byTimer.get(timerId)!,
        config.clockToleranceMs,
      ).verdict,
    }));
  }

  /** 404 `{"message":"timer not found"}` when the timer has no events. */
  @Get(':timerId/integrity')
  async integrity(@Param('timerId') timerId: string): Promise<IntegrityReport> {
    const events = await this.repo.timerEvents(timerId);
    if (events.length === 0) {
      throw new NotFoundException({ message: 'timer not found' });
    }
    return checkTimerIntegrity(timerId, events, config.clockToleranceMs);
  }
}
