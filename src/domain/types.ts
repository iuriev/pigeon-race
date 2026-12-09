export interface RaceDef {
  raceId: string;
  releaseAt: number;
  entries: { ring: string; loftId: string }[];
  distancesM: Record<string, number>;
}

export type TimerEvent =
  | {
      type: 'arrival';
      timerId: string;
      seq: number;
      raceId: string | null;
      ring: string;
      clock: number;
    }
  | { type: 'power_on'; timerId: string; seq: number; clock: number }
  | {
      type: 'clock_check';
      timerId: string;
      seq: number;
      clock: number;
      trueTime: number;
    };

export interface RingReplacement {
  oldRing: string;
  newRing: string;
}
