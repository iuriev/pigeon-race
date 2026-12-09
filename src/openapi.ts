import type { OpenAPIObject } from '@nestjs/swagger';

const str = { type: 'string' } as const;
const iso = {
  type: 'string',
  format: 'date-time',
  example: '2026-06-01T07:12:30Z',
} as const;
const seq = { type: 'integer', minimum: 0, example: 1 } as const;

const eventExamples = {
  race: {
    summary: 'race (club, before the start)',
    value: {
      type: 'race',
      race_id: 'race-1',
      release_at: '2026-06-01T07:00:00Z',
      entries: [{ ring: 'UA-26-0001', loft_id: 'loft-01' }],
      distances_m: { 'loft-01': 90000 },
    },
  },
  arrival: {
    summary: 'arrival (timer)',
    value: {
      type: 'arrival',
      timer_id: 'timer-01',
      seq: 1,
      race_id: 'race-1',
      ring: 'UA-26-0001',
      clock: '2026-06-01T07:12:30Z',
    },
  },
  power_on: {
    summary: 'power_on (timer, after a power outage)',
    value: {
      type: 'power_on',
      timer_id: 'timer-01',
      seq: 2,
      clock: '2000-01-01T00:00:00Z',
    },
  },
  clock_check: {
    summary: 'clock_check (timer, judge verifies the clock)',
    value: {
      type: 'clock_check',
      timer_id: 'timer-01',
      seq: 3,
      clock: '2000-01-01T00:05:00Z',
      true_time: '2026-06-01T07:30:00Z',
    },
  },
  ring_replaced: {
    summary: 'ring_replaced (bird owner)',
    value: {
      type: 'ring_replaced',
      old_ring: 'UA-26-0001',
      new_ring: 'UA-26-0002',
    },
  },
};

const ack = (status: string) => ({
  description: status,
  content: {
    'application/json': { schema: { $ref: '#/components/schemas/IngestAck' } },
  },
});

const notFound = (what: string) => ({
  description: `${what} not found`,
  content: {
    'application/json': {
      schema: {
        type: 'object',
        properties: { message: { ...str, example: `${what} not found` } },
      },
    },
  },
});

const ok = (schema: object, description = 'OK') => ({
  description,
  content: { 'application/json': { schema } },
});

const idParam = (name: string) => ({
  name,
  in: 'path' as const,
  required: true,
  schema: str,
});

export const openApiDocument: OpenAPIObject = {
  openapi: '3.0.3',
  info: {
    title: 'Pigeon Race API',
    version: '1.0.0',
    description:
      'Race results computed on read from raw timer events (ADR-0002). POST /events never answers 4xx for something that could become valid later (ADR-0006).',
  },
  paths: {
    '/events': {
      post: {
        summary: 'Ingest one event',
        description:
          'One JSON event per request, any Content-Type. Idempotent: resending is a duplicate, a different payload under the same key is conflict_ignored.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/Event' },
              examples: eventExamples,
            },
          },
        },
        responses: {
          '201': ack('accepted'),
          '200': ack('duplicate or conflict_ignored'),
          '400': {
            description:
              'Syntactically unusable event (malformed JSON, unknown type, missing field, bad timestamp)',
          },
        },
      },
    },
    '/races': {
      get: {
        summary: 'List known races',
        responses: {
          '200': ok({
            type: 'array',
            items: {
              type: 'object',
              properties: { raceId: str, releaseAt: iso },
              required: ['raceId', 'releaseAt'],
            },
          }),
        },
      },
    },
    '/races/{raceId}/results': {
      get: {
        summary: 'Results: finished birds, fastest first',
        parameters: [idParam('raceId')],
        responses: {
          '200': ok({
            type: 'array',
            items: {
              type: 'object',
              properties: {
                ring: { ...str, example: 'UA-26-0001' },
                speed_m_per_min: { type: 'number', example: 1234.56 },
              },
              required: ['ring', 'speed_m_per_min'],
            },
          }),
          '404': notFound('race'),
        },
      },
    },
    '/races/{raceId}/report': {
      get: {
        summary: 'Diagnostics: per-entry status, finish, applied clock offset',
        parameters: [idParam('raceId')],
        responses: {
          '200': ok({ $ref: '#/components/schemas/RaceReport' }),
          '404': notFound('race'),
        },
      },
    },
    '/timers': {
      get: {
        summary: 'Timers with their clock-integrity verdict',
        responses: {
          '200': ok({
            type: 'array',
            items: {
              type: 'object',
              properties: {
                timerId: str,
                verdict: { type: 'string', enum: ['ok', 'suspicious'] },
              },
              required: ['timerId', 'verdict'],
            },
          }),
        },
      },
    },
    '/timers/{timerId}/integrity': {
      get: {
        summary: 'Clock-integrity findings of one timer',
        parameters: [idParam('timerId')],
        responses: {
          '200': ok({ $ref: '#/components/schemas/IntegrityReport' }),
          '404': notFound('timer'),
        },
      },
    },
    '/health': {
      get: {
        summary: 'Liveness',
        responses: {
          '200': ok({
            type: 'object',
            properties: { status: { ...str, example: 'ok' } },
          }),
        },
      },
    },
  },
  components: {
    schemas: {
      IngestAck: {
        type: 'object',
        properties: {
          status: {
            type: 'string',
            enum: ['accepted', 'duplicate', 'conflict_ignored'],
          },
        },
        required: ['status'],
      },
      Event: {
        oneOf: [
          {
            type: 'object',
            title: 'race',
            required: [
              'type',
              'race_id',
              'release_at',
              'entries',
              'distances_m',
            ],
            properties: {
              type: { type: 'string', enum: ['race'] },
              race_id: str,
              release_at: iso,
              entries: {
                type: 'array',
                items: {
                  type: 'object',
                  required: ['ring', 'loft_id'],
                  properties: { ring: str, loft_id: str },
                },
              },
              distances_m: {
                type: 'object',
                additionalProperties: { type: 'number' },
              },
            },
          },
          {
            type: 'object',
            title: 'arrival',
            required: ['type', 'timer_id', 'seq', 'ring', 'clock'],
            properties: {
              type: { type: 'string', enum: ['arrival'] },
              timer_id: str,
              seq,
              race_id: {
                ...str,
                nullable: true,
                description:
                  'Optional: null, "" or missing = a bird not entered in any race (never a finish).',
              },
              ring: str,
              clock: iso,
            },
          },
          {
            type: 'object',
            title: 'power_on',
            required: ['type', 'timer_id', 'seq', 'clock'],
            properties: {
              type: { type: 'string', enum: ['power_on'] },
              timer_id: str,
              seq,
              clock: iso,
            },
          },
          {
            type: 'object',
            title: 'clock_check',
            required: ['type', 'timer_id', 'seq', 'clock', 'true_time'],
            properties: {
              type: { type: 'string', enum: ['clock_check'] },
              timer_id: str,
              seq,
              clock: iso,
              true_time: iso,
            },
          },
          {
            type: 'object',
            title: 'ring_replaced',
            required: ['type', 'old_ring', 'new_ring'],
            properties: {
              type: { type: 'string', enum: ['ring_replaced'] },
              old_ring: str,
              new_ring: str,
            },
          },
        ],
      },
      RaceReport: {
        type: 'object',
        properties: {
          raceId: str,
          releaseAt: iso,
          entries: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                ring: str,
                loftId: str,
                status: {
                  type: 'string',
                  enum: [
                    'finished',
                    'pending_clock_check',
                    'not_arrived',
                    'ambiguous',
                    'invalid_entry',
                  ],
                },
                distanceM: { type: 'number', nullable: true },
                speedMPerMin: { type: 'number', nullable: true },
                finish: {
                  type: 'object',
                  nullable: true,
                  properties: {
                    timerId: str,
                    seq,
                    ringRead: str,
                    rawClock: iso,
                    trueTime: iso,
                    offsetMs: { type: 'number' },
                    loftTier: {
                      type: 'string',
                      enum: ['explicit', 'inferred', 'unknown'],
                    },
                    timerSuspicious: { type: 'boolean' },
                  },
                },
              },
            },
          },
          timers: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                timerId: str,
                loftId: { ...str, nullable: true },
                tier: {
                  type: 'string',
                  enum: ['explicit', 'inferred', 'unknown'],
                },
              },
            },
          },
        },
      },
      IntegrityReport: {
        type: 'object',
        properties: {
          timerId: str,
          verdict: { type: 'string', enum: ['ok', 'suspicious'] },
          findings: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                code: {
                  type: 'string',
                  enum: [
                    'check_deviation_before_outage',
                    'inconsistent_checks',
                    'clock_went_backwards',
                  ],
                },
                seq,
                detail: str,
              },
            },
          },
        },
      },
    },
  },
};
