export interface AppConfig {
  port: number;
  databaseUrl: string;
  clockToleranceMs: number;
}

/**
 * `CLOCK_TOLERANCE_MS` (spec §7): unset → 2000; otherwise a finite number ≥ 0. Anything else
 * (blank, non-numeric, negative, Infinity) fails at startup instead of silently changing verdicts.
 */
export function parseClockToleranceMs(raw: string | undefined): number {
  if (raw === undefined) return 2000;
  const value = raw.trim() === '' ? NaN : Number(raw);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(
      `CLOCK_TOLERANCE_MS must be a finite number >= 0 (milliseconds), got ${JSON.stringify(raw)}`,
    );
  }
  return value;
}

export const config: AppConfig = {
  port: Number(process.env.PORT ?? 8080),
  databaseUrl:
    process.env.DATABASE_URL ??
    'postgres://pigeon:pigeon@localhost:5432/pigeon',
  clockToleranceMs: parseClockToleranceMs(process.env.CLOCK_TOLERANCE_MS),
};
