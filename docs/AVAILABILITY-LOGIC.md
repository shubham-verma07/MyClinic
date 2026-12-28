# Availability logic

`backend/src/modules/scheduling/engine.ts` holds the rules as pure functions. `rules.ts` loads their input in a fixed
number of queries, whatever the number of doctors or days.

## One day, step by step

1. Doctor inactive, without access or without the role: nothing (`INACTIVE`).
2. Pick the schedule of the date (see SCHEDULING-ENGINE.md). Sessions at closed branches do not count.
3. Convert each session to instants in the clinic's time zone and cut out its breaks.
4. Close sessions on a clinic holiday, or on a holiday of their own branch. Other branches stay open.
5. In each remaining piece, start at its beginning and step by `max(interval, duration + buffer)`.
6. Drop slots that lie in the past, touch approved leave, or come closer than the buffer to an appointment or an unexpired hold.

Ranges are half-open: an appointment that ends at 10:30 does not touch one that starts at 10:30.

## Details that matter

- Leave and holidays win over a single-day change.
- The grid restarts after each break. Leave and appointments remove slots but do not move the others.
- The buffer lies between appointments. It is not needed before a break or the end of a session.
- `duration` in the request replaces the usual length, for example for a longer treatment.
- A half day of leave ends or starts at `halfDayTime` (default 13:00). Later changes to that setting do not move existing leave.
- An annual holiday applies from its first year on. 29 February occurs only in leap years.

## Clock changes

Hours follow the wall clock: 09:00 stays 09:00 after the change, while its UTC time moves. A time that the
change skips becomes the moment of the change. Where an hour occurs twice, working hours take its first
occurrence, and leave and breaks last until the second.

## Conflicts

`/schedule-conflicts` compares upcoming appointments with the current rules on every read. Reasons: `INACTIVE`,
`LEAVE`, `HOLIDAY`, `OUTSIDE_HOURS`. Nothing is cancelled. Only the next 500 appointments of the clinic are checked.

## Limits

At most 31 days per request. The answer is a snapshot; booking must call `assertFree`.
