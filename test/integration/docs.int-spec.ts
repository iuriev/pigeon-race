import { readFileSync } from 'node:fs';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, truncateAll } from './setup.js';

describe('docs and page', () => {
  let app: INestApplication;
  beforeAll(async () => {
    app = await createTestApp();
  });
  afterAll(async () => {
    await truncateAll(app);
    await app.close();
  });

  it('GET /docs serves Swagger UI HTML', async () => {
    const res = await request(app.getHttpServer()).get('/docs').redirects(1);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
  });

  it('GET /docs-json lists every endpoint and the five event shapes', async () => {
    const res = await request(app.getHttpServer()).get('/docs-json');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body.paths).sort()).toEqual([
      '/events',
      '/health',
      '/races',
      '/races/{raceId}/report',
      '/races/{raceId}/results',
      '/timers',
      '/timers/{timerId}/integrity',
    ]);
    const examples =
      res.body.paths['/events'].post.requestBody.content['application/json']
        .examples;
    expect(Object.keys(examples).sort()).toEqual([
      'arrival',
      'clock_check',
      'power_on',
      'race',
      'ring_replaced',
    ]);
  });

  it('GET / serves the results page', async () => {
    const res = await request(app.getHttpServer()).get('/');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.text).toContain('<title>Pigeon Race</title>');
  });

  it('every documented event example is accepted by POST /events (201 on a clean DB)', async () => {
    await truncateAll(app);
    const examples = (await request(app.getHttpServer()).get('/docs-json')).body
      .paths['/events'].post.requestBody.content['application/json']
      .examples as Record<string, { value: object }>;
    for (const [name, ex] of Object.entries(examples)) {
      const res = await request(app.getHttpServer())
        .post('/events')
        .send(ex.value);
      expect(res.status, name).toBe(201);
    }
  });

  it('index.html never writes server data as HTML and encodes ids in URLs', () => {
    const html = readFileSync(
      new URL('../../src/ui/index.html', import.meta.url),
      'utf8',
    );
    expect(html).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML/);
    expect(html).toContain('encodeURIComponent');
  });
});
