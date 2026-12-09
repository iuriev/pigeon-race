export interface AppConfig {
  port: number;
  databaseUrl: string;
  clockToleranceMs: number;
}

export const config: AppConfig = {
  port: Number(process.env.PORT ?? 8080),
  databaseUrl:
    process.env.DATABASE_URL ??
    'postgres://pigeon:pigeon@localhost:5432/pigeon',
  clockToleranceMs: Number(process.env.CLOCK_TOLERANCE_MS ?? 2000),
};
