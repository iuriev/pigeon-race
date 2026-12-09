import { describe, expect, it } from 'vitest';
import {
  loadScenarios,
  toRaceInput as harnessInput,
} from '../../test/scenarios/load.js';
import {
  idempotencyKey,
  type NormalizedEvent,
  type RawEvent,
} from '../protocol/normalize.js';
import { parseEvent } from '../protocol/parse-event.js';
import { toRaceInput, toTimerEvents } from './event-mapper.js';

/** What the event store keeps: first payload per idempotency key, as it comes back from jsonb. */
function storedPayloads(events: RawEvent[]): NormalizedEvent[] {
  const byKey = new Map<string, NormalizedEvent>();
  for (const raw of events) {
    const parsed = parseEvent(raw);
    if (!parsed.ok) throw new Error(parsed.errors.join('; '));
    const key = idempotencyKey(parsed.event);
    if (!byKey.has(key)) byKey.set(key, parsed.event);
  }
  return JSON.parse(JSON.stringify([...byKey.values()])) as NormalizedEvent[];
}

describe('toRaceInput (stored payloads -> domain input)', () => {
  const scenarios = loadScenarios();

  describe.each(scenarios)('$file', ({ events, expected }) => {
    it.each(Object.keys(expected))(
      '%s: equals the scenario harness input',
      (raceId) => {
        expect(toRaceInput(storedPayloads(events), raceId)).toEqual(
          harnessInput(events, raceId),
        );
      },
    );
  });

  it('maps epoch-ms instants and strips the type tag from races', () => {
    const input = toRaceInput(
      [
        {
          type: 'race',
          raceId: 'R1',
          releaseAt: 1780293600000,
          entries: [{ ring: 'UA-1', loftId: 'L1' }],
          distancesM: { L1: 60000 },
        },
        { type: 'power_on', timerId: 'T1', seq: 1, clock: 946684800000 },
        {
          type: 'clock_check',
          timerId: 'T1',
          seq: 2,
          clock: 946685400000,
          trueTime: 1780297800000,
        },
        {
          type: 'arrival',
          timerId: 'T1',
          seq: 3,
          raceId: 'R1',
          ring: 'UA-1',
          clock: 946686000000,
        },
        { type: 'ring_replaced', oldRing: 'UA-0', newRing: 'UA-1' },
      ],
      'R1',
    );
    const race = {
      raceId: 'R1',
      releaseAt: 1780293600000,
      entries: [{ ring: 'UA-1', loftId: 'L1' }],
      distancesM: { L1: 60000 },
    };
    expect(input).toEqual({
      race,
      allRaces: [race],
      timerEvents: [
        { type: 'power_on', timerId: 'T1', seq: 1, clock: 946684800000 },
        {
          type: 'clock_check',
          timerId: 'T1',
          seq: 2,
          clock: 946685400000,
          trueTime: 1780297800000,
        },
        {
          type: 'arrival',
          timerId: 'T1',
          seq: 3,
          raceId: 'R1',
          ring: 'UA-1',
          clock: 946686000000,
        },
      ],
      ringReplacements: [{ oldRing: 'UA-0', newRing: 'UA-1' }],
    });
    expect(input?.race).not.toHaveProperty('type');
  });

  it('returns null when the race id appears only in arrivals', () => {
    expect(
      toRaceInput(
        [
          {
            type: 'arrival',
            timerId: 'T1',
            seq: 1,
            raceId: 'R9',
            ring: 'UA-1',
            clock: 1780297800000,
          },
        ],
        'R9',
      ),
    ).toBeNull();
  });

  it('matches race ids verbatim (no trimming)', () => {
    const race: NormalizedEvent = {
      type: 'race',
      raceId: 'R 1/x ',
      releaseAt: 0,
      entries: [],
      distancesM: {},
    };
    expect(toRaceInput([race], 'R 1/x ')?.race.raceId).toBe('R 1/x ');
    expect(toRaceInput([race], 'R 1/x')).toBeNull();
  });

  it('throws on a stored payload of an unknown type instead of dropping it', () => {
    const bogus = {
      type: 'teleport',
      raceId: 'R1',
    } as unknown as NormalizedEvent;
    expect(() => toRaceInput([bogus], 'R1')).toThrow(
      'unexpected stored event type: "teleport"',
    );
  });

  describe.each(scenarios)('$file timer events', ({ events, expected }) => {
    it('toTimerEvents equals the timer events of the race input', () => {
      const raceId = Object.keys(expected)[0];
      expect(toTimerEvents(storedPayloads(events))).toEqual(
        harnessInput(events, raceId).timerEvents,
      );
    });
  });
});
