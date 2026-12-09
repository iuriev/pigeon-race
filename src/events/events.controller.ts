import { Body, Controller, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { NormalizedEvent } from '../protocol/normalize.js';
import { EventStore, type IngestStatus } from './event-store.js';
import { EventValidationPipe } from './event-validation.pipe.js';

@Controller('events')
export class EventsController {
  constructor(private readonly store: EventStore) {}

  @Post()
  async ingest(
    @Body(EventValidationPipe) event: NormalizedEvent,
    @Body() raw: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ status: IngestStatus }> {
    const result = await this.store.ingest(event, raw);
    res.status(result.status === 'accepted' ? 201 : 200);
    return result;
  }
}
