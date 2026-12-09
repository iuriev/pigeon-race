import { cmp } from '../domain/compare.js';
import { prefixEvent, prefixExpected } from './prefix.js';

const P = 'c-run1-28-ids-verbatim-';

describe('conformance id prefixing', () => {
  it('prefixes every id of a race event, including entries and distances_m keys', () => {
    const race = {
      type: 'race',
      race_id: 'R1',
      release_at: '2026-06-01T06:00:00Z',
      entries: [{ ring: 'UA-26-0281', loft_id: 'loft-A' }],
      distances_m: { 'loft-A': 60000, 'loft-B': 0 },
    };
    expect(prefixEvent(race, P)).toEqual({
      type: 'race',
      race_id: `${P}R1`,
      release_at: '2026-06-01T06:00:00Z',
      entries: [{ ring: `${P}UA-26-0281`, loft_id: `${P}loft-A` }],
      distances_m: { [`${P}loft-A`]: 60000, [`${P}loft-B`]: 0 },
    });
    expect(race.race_id).toBe('R1'); // input untouched
  });

  it('prefixes timer, race and ring ids of timer events and ring_replaced, keeping seq and clocks', () => {
    expect(
      prefixEvent(
        {
          type: 'arrival',
          timer_id: 'loft-A',
          seq: 3,
          race_id: 'R1',
          ring: 'UA-26-0281 ',
          clock: '2026-06-01T07:00:00Z',
        },
        P,
      ),
    ).toEqual({
      type: 'arrival',
      timer_id: `${P}loft-A`,
      seq: 3,
      race_id: `${P}R1`,
      ring: `${P}UA-26-0281 `,
      clock: '2026-06-01T07:00:00Z',
    });
    expect(
      prefixEvent({ type: 'ring_replaced', old_ring: 'A', new_ring: 'B' }, P),
    ).toEqual({ type: 'ring_replaced', old_ring: `${P}A`, new_ring: `${P}B` });
  });

  it('keeps case and trailing-space variants distinct and the ring order unchanged', () => {
    const rings = [
      'UA-26-0281',
      'ua-26-0281',
      'UA-26-0281 ',
      'UA-26-0282',
      'B',
      'a',
    ];
    const prefixed = rings.map(
      (r) => prefixEvent({ ring: r }, P).ring as string,
    );
    expect(new Set(prefixed).size).toBe(rings.length);
    expect([...prefixed].sort(cmp)).toEqual(
      [...rings].sort(cmp).map((r) => P + r),
    );
  });

  it('prefixes race ids and rings in expected, keeping speeds and order', () => {
    expect(
      prefixExpected(
        {
          R1: [
            { ring: 'UA-26-0282', speed_m_per_min: 1200 },
            { ring: 'UA-26-0281', speed_m_per_min: 1000 },
          ],
        },
        P,
      ),
    ).toEqual({
      [`${P}R1`]: [
        { ring: `${P}UA-26-0282`, speed_m_per_min: 1200 },
        { ring: `${P}UA-26-0281`, speed_m_per_min: 1000 },
      ],
    });
  });

  it('leaves a null, empty or missing race_id of an arrival as it is (spec 5.1: no race)', () => {
    const base = {
      type: 'arrival',
      timer_id: 'T',
      seq: 1,
      ring: 'NE',
      clock: '2026-06-01T07:00:00Z',
    };
    expect(prefixEvent({ ...base, race_id: null }, P).race_id).toBeNull();
    expect(prefixEvent({ ...base, race_id: '' }, P).race_id).toBe('');
    expect('race_id' in prefixEvent(base, P)).toBe(false);
  });
});
