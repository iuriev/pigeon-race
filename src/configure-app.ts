import type { NestExpressApplication } from '@nestjs/platform-express';

/** Shared HTTP setup for main.ts and integration tests. */
export function configureApp(app: NestExpressApplication): void {
  // Default 100 kB would answer 413 (a 4xx) for a large but valid race (ADR-0006).
  app.useBodyParser('json', { limit: '10mb' });
}
