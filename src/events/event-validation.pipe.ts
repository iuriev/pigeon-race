import {
  BadRequestException,
  Injectable,
  type PipeTransform,
} from '@nestjs/common';
import { parseEvent } from '../protocol/parse-event.js';
import type { NormalizedEvent } from '../protocol/normalize.js';

@Injectable()
export class EventValidationPipe implements PipeTransform<
  unknown,
  NormalizedEvent
> {
  transform(body: unknown): NormalizedEvent {
    const parsed = parseEvent(body);
    if (!parsed.ok) {
      throw new BadRequestException({
        message: 'invalid event',
        errors: parsed.errors,
      });
    }
    return parsed.event;
  }
}
