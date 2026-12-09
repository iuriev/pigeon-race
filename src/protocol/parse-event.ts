import 'reflect-metadata';
import { plainToInstance, type ClassConstructor } from 'class-transformer';
import { validateSync, type ValidationError } from 'class-validator';
import {
  ArrivalEventDto,
  ClockCheckEventDto,
  PowerOnEventDto,
  RaceEventDto,
  RingReplacedEventDto,
  type EventDto,
} from './event.dto.js';
import { normalizeEvent, type NormalizedEvent } from './normalize.js';

export type ParseResult =
  { ok: true; event: NormalizedEvent } | { ok: false; errors: string[] };

const DTO_BY_TYPE = {
  race: RaceEventDto,
  arrival: ArrivalEventDto,
  power_on: PowerOnEventDto,
  clock_check: ClockCheckEventDto,
  ring_replaced: RingReplacedEventDto,
} as const;

function flatten(errs: ValidationError[], prefix = ''): string[] {
  return errs.flatMap((e) => {
    const path = prefix ? `${prefix}.${e.property}` : e.property;
    const own = Object.values(e.constraints ?? {}).map((m) =>
      prefix ? `${prefix}.${m}` : m,
    );
    return [...own, ...flatten(e.children ?? [], path)];
  });
}

/** Structural validation + normalization. Nest-free and synchronous. */
export function parseEvent(body: unknown): ParseResult {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { ok: false, errors: ['body must be a JSON object'] };
  }
  const type = (body as Record<string, unknown>).type;
  if (typeof type !== 'string' || !Object.hasOwn(DTO_BY_TYPE, type)) {
    return {
      ok: false,
      errors: ['type must be one of: ' + Object.keys(DTO_BY_TYPE).join(', ')],
    };
  }
  const cls = DTO_BY_TYPE[
    type as keyof typeof DTO_BY_TYPE
  ] as ClassConstructor<EventDto>;
  const dto = plainToInstance(cls, body);
  const errors = validateSync(dto);
  if (errors.length > 0) return { ok: false, errors: flatten(errors) };
  return { ok: true, event: normalizeEvent(dto) };
}
