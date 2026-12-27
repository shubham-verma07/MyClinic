# Scheduling engine

## Data

| Table | Contents |
|---|---|
| `doctor_schedules` | A week (`WEEKLY`) or one date (`OVERRIDE`), with status, date range and optional sizes of its own |
| `doctor_schedule_sessions`, `doctor_breaks` | Working hours per weekday and branch, and the breaks inside them |
| `doctor_leaves` | Leave with its approval |
| `clinic_holidays` | `branch_id` empty: the whole clinic |
| `schedule_changes` | Append-only history with the full result of each change |
| `appointment_holds` | Short reservations while a booking is completed |
| `scheduling_settings` | The clinic's rules; no row means the defaults |

Every table has `tenant_id`, composite foreign keys and a forced RLS policy. Times are minutes on the clinic's
wall clock (0 to 1440), dates have no time zone. Only appointments and holds are UTC instants.

## Versions

A new week does not overwrite the old one. For any date the engine picks:

1. an approved single-day change (no sessions means a day off), otherwise
2. the approved week that started last, and of two from the same day the one approved last.

So `effectiveTo` gives a temporary week, after which the earlier one applies again, and withdrawing a planned
week restores the previous one. Past days keep the hours they had. A session cannot cross midnight; use two.

Breaks edited through `/breaks` change the week in force in place. The web editor saves a new version instead.

## Who decides

`doctorSchedule` and `doctorLeave` in `/scheduling-settings`:

| Value | A doctor's own change |
|---|---|
| `APPROVAL` (default) | Becomes a request with status `PENDING` |
| `DIRECT` | Applies at once |
| `NONE` | Refused |

Pending requests never affect availability. A newer request for the week replaces the older one.

## Concurrency

Every write first locks the doctor's row (`SELECT … FOR UPDATE`), then reads. Changes to one doctor run one
after another; different doctors do not wait for each other. As a second line, exclusion constraints in
PostgreSQL refuse overlapping sessions, breaks, leave, holds and occupying appointments (`REQUESTED`,
`CONFIRMED`). They need the extension `btree_gist`.

## For Phase 3

In one transaction: `releaseHold` if there is one, `assertFree`, then insert the appointment. `assertFree` takes the
lock and recalculates the slot from committed data; the availability shown earlier is never trusted.
`AvailabilityService` is exported by `SchedulingModule` and needs no signed-in person, so a chatbot can use it.
Status changes follow `APPOINTMENT_TRANSITIONS`.
