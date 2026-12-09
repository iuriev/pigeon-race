import 'reflect-metadata';
import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsString,
  Matches,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
  registerDecorator,
  type ValidationOptions,
} from 'class-validator';

/** finite number (decimal form, no exponent) -> string; anything else is left alone so @IsString rejects it. */
const toStringId = ({ value }: { value: unknown }): unknown =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  !/e/i.test(String(value))
    ? String(value)
    : value;

/** non-negative integer or numeric string -> number; anything else is left alone. */
const toSeq = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;

/** distances_m: numeric-string values -> numbers; other values are left for the validator. */
const toDistances = ({ value }: { value: unknown }): unknown => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [
      k,
      typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v,
    ]),
  );
};

/** t/z designators are case-insensitive: canonicalize before validation. */
const toUpperTimestamp = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.toUpperCase() : value;

// Date and time are both required, separated by `T` or one space (RFC 3339 allows the space);
// zone (Z or +hh[:]mm) is optional (no zone = UTC).
const TIMESTAMP_RE =
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}([.,]\d+)?)?(Z|[+-]\d{2}(:?\d{2})?)?$/;

function IsRecordOfNumbers(options?: ValidationOptions): PropertyDecorator {
  return (target, propertyKey) =>
    registerDecorator({
      name: 'isRecordOfNumbers',
      target: target.constructor,
      propertyName: propertyKey as string,
      options,
      validator: {
        validate: (v: unknown) =>
          typeof v === 'object' &&
          v !== null &&
          !Array.isArray(v) &&
          Object.values(v).every(
            (n) => typeof n === 'number' && Number.isFinite(n),
          ),
        defaultMessage: (args) =>
          `${args?.property} must be an object whose values are numbers`,
      },
    });
}

function Id(): PropertyDecorator {
  return (target, key) => {
    Transform(toStringId)(target, key);
    IsString()(target, key);
    IsNotEmpty()(target, key);
    Matches(/\S/, { message: (a) => `${a?.property} must not be blank` })(
      target,
      key,
    );
  };
}

function Timestamp(): PropertyDecorator {
  return (target, key) => {
    Transform(toUpperTimestamp)(target, key);
    IsISO8601()(target, key);
    Matches(TIMESTAMP_RE, {
      message: (args) =>
        `${args?.property} must be an ISO 8601 date-time (Z, offset, or none = UTC)`,
    })(target, key);
    registerDecorator({
      name: 'isRealCalendarDate',
      target: target.constructor,
      propertyName: key as string,
      validator: {
        validate: (v: unknown) => {
          if (typeof v !== 'string') return false;
          const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
          if (!m) return false;
          const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
          const dt = new Date(Date.UTC(y, mo - 1, d));
          dt.setUTCFullYear(y);
          return (
            dt.getUTCFullYear() === y &&
            dt.getUTCMonth() === mo - 1 &&
            dt.getUTCDate() === d
          );
        },
        defaultMessage: (a) => `${a?.property} must be a real calendar date`,
      },
    });
  };
}

function Seq(): PropertyDecorator {
  return (target, key) => {
    Transform(toSeq)(target, key);
    IsInt()(target, key);
    Min(0)(target, key);
    Max(Number.MAX_SAFE_INTEGER)(target, key);
  };
}

export class RaceEntryDto {
  @Id() ring!: string;
  @Id() loft_id!: string;
}

export class RaceEventDto {
  type!: 'race';
  @Id() race_id!: string;
  @Timestamp() release_at!: string;
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => RaceEntryDto)
  entries!: RaceEntryDto[];
  @Transform(toDistances)
  @IsRecordOfNumbers()
  distances_m!: Record<string, number>;
}

/** Spec 5.1: an arrival's race_id may be null, "" or missing (a bird not entered in any race). */
export const isNoRaceId = (v: unknown): v is null | undefined | '' =>
  v === null || v === undefined || v === '';

export class ArrivalEventDto {
  type!: 'arrival';
  @Id() timer_id!: string;
  @Seq() seq!: number;
  @ValidateIf((o: { race_id?: unknown }) => !isNoRaceId(o.race_id))
  @Id()
  race_id?: string | null;
  @Id() ring!: string;
  @Timestamp() clock!: string;
}

export class PowerOnEventDto {
  type!: 'power_on';
  @Id() timer_id!: string;
  @Seq() seq!: number;
  @Timestamp() clock!: string;
}

export class ClockCheckEventDto {
  type!: 'clock_check';
  @Id() timer_id!: string;
  @Seq() seq!: number;
  @Timestamp() clock!: string;
  @Timestamp() true_time!: string;
}

export class RingReplacedEventDto {
  type!: 'ring_replaced';
  @Id() old_ring!: string;
  @Id() new_ring!: string;
}

export type EventDto =
  | RaceEventDto
  | ArrivalEventDto
  | PowerOnEventDto
  | ClockCheckEventDto
  | RingReplacedEventDto;
