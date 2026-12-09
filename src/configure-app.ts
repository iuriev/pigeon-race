import type { NestExpressApplication } from '@nestjs/platform-express';
import { SwaggerModule } from '@nestjs/swagger';
import { openApiDocument } from './openapi.js';

/** Shared HTTP setup for main.ts and integration tests. */
export function configureApp(app: NestExpressApplication): void {
  // Default 100 kB would answer 413 (a 4xx) for a large but valid race (ADR-0006).
  // Parse every body as JSON whatever the Content-Type (curl -d sends form-urlencoded);
  // a non-JSON body is a 400 from the parser. Bodiless requests (GET) are skipped by the parser.
  app.useBodyParser('json', { limit: '10mb', type: () => true });
  // Swagger UI at /docs, raw document at /docs-json; adds only GET routes.
  SwaggerModule.setup('docs', app, openApiDocument);
}
