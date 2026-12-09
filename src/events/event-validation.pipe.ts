/* eslint-disable no-control-regex */
import {
  BadRequestException,
  Injectable,
  type PipeTransform,
} from '@nestjs/common';
import { parseEvent } from '../protocol/parse-event.js';
import type { NormalizedEvent } from '../protocol/normalize.js';

// NUL and unpaired surrogates cannot be stored in Postgres text/jsonb (would be a permanent 500).
const UNSTORABLE =
  /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

function findUnstorable(v: unknown, path: string, out: string[]): void {
  if (typeof v === 'string') {
    if (UNSTORABLE.test(v))
      out.push(`${path}: contains NUL or unpaired surrogate`);
  } else if (Array.isArray(v)) {
    v.forEach((x, i) => findUnstorable(x, `${path}[${i}]`, out));
  } else if (v !== null && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      if (UNSTORABLE.test(k))
        out.push(`${path}: key contains NUL or unpaired surrogate`);
      findUnstorable(x, `${path}.${k}`, out);
    }
  }
}

@Injectable()
export class EventValidationPipe implements PipeTransform<
  unknown,
  NormalizedEvent
> {
  transform(body: unknown): NormalizedEvent {
    const bad: string[] = [];
    findUnstorable(body, '$', bad);
    if (bad.length > 0) {
      throw new BadRequestException({
        message: 'invalid event',
        errors: bad.slice(0, 20),
      });
    }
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
