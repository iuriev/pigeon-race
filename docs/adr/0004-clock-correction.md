# ADR-0004: Clock correction and arrivals with unknown time

## Context
Facts from the brief: the timer clock runs at the correct rate and shows correct time until the
first power outage; on outage it resets and sends `power_on`; later a judge checks it and the timer
sends `clock_check {clock, true_time}`. `seq` increases within a timer. Events arrive in any order,
a timer may be silent for hours.

## Decision
- Order each timer's events by `seq`, never by delivery order.
- `power_on` events split history into segments. Segment 0 (before any `power_on`): offset 0.
  Segment k ≥ 1: offset = `true_time − clock` from a `clock_check` in that segment — nearest by seq,
  preceding preferred. A correct-rate clock makes all checks in a segment agree.
- Corrected time = `clock + offset`.
- **Unknown offset → unknown time.** We never guess. Since seq order equals real-time order within
  a timer, a bird's finish at a timer is the first post-release arrival by seq; if an *earlier-seq*
  candidate has unknown time, the true finish might be that one → the bird is
  `pending_clock_check` and excluded from results until the check arrives.
  Later-seq unknown candidates do not block an already known finish.
  Unknown times are bounded by neighbouring known times on the same timer (known arrivals and
  every `clock_check`'s `true_time`): an unknown candidate that provably happened before release, or
  after the best known finish, never blocks — so a bird cannot stay pending forever when its answer
  is already determined.

## What we know about this case and why we chose this
- After reset the clock value is arbitrary (we don't know what it resets to), so
  there is no sound way to estimate the time before the judge's check.
- The brief says the check comes "later", so in a complete scenario every segment with a raced
  arrival eventually gets its check; excluding until then gives the correct final answer.
- Publishing a guessed speed would put a possibly wrong bird on the podium; a club would rather
  wait for the judge.

## Alternatives
- Use the raw clock after `power_on` — wrong by the reset offset.
- Interpolate from neighbouring known events — needs seq contiguity and timing the protocol doesn't give.
- Drop such arrivals permanently — loses correct results once the check arrives.

## Known limitation
If a `power_on` has not been delivered yet, its later arrivals look like segment 0 (offset 0) until
it arrives; then results self-correct. We don't infer missing events from seq gaps — the protocol does
not promise contiguous seq. A `clock_check` before the first outage is not applied (brief: clock is
correct then); a deviation is reported by the integrity check (ADR-0007).
