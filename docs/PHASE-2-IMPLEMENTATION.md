# Phase 2: doctors and scheduling

Branch `feature/phase-2-doctor-scheduling`, created from `main` at `70366ac`.

## Status

| Sprint | Contents | Status |
|---|---|---|
| 1 | Doctor management | Done |
| 2 | Weekly hours, breaks, single days | Done |
| 3 | Leave, holidays, conflicts | Done |
| 4 | Availability engine, holds, double-booking protection | Done |
| 5 | Calendar and screens | Done |
| 6 | Tests, security and performance checks | Done, see PHASE-2-TEST-REPORT.md |
| 7 | Documentation | Done |

Not part of Phase 2, by the specification: booking, moving appointments, WhatsApp, Google Calendar.

## Where things are

| Path | Contents |
|---|---|
| `backend/src/modules/doctors` | Profiles, activation, pictures |
| `backend/src/modules/scheduling` | Engine, schedules, leave, holidays, calendar, availability |
| `backend/src/modules/staff/member-details.ts` | Branch and profile rules shared by staff and doctors |
| `backend/prisma/migrations/20261228000000_doctors_and_scheduling` | The only migration |
| `frontend/src/pages/clinic` | `doctors`, `doctor`, `hours`, `leave`, `holidays`, `calendar` |
| `frontend/src/lib/schedule.ts` | Labels, dates and times |

## Decisions

- **A doctor is a staff member.** A second person table would have drifted from the first.
- **One table for weeks and single days.** Both are "hours for a date range"; a single day has equal ends.
- **New versions instead of edits.** The hours that applied on a past date stay known.
- **Free times are calculated, never stored.** Nothing has to be regenerated after a change.
- **The calendar never contains patients.** Reading patient data must be logged, and nobody needs names to see occupied time.
- **Doctors ask, admins decide** is the default, because the specification leaves it to each clinic.
- **Conflicts are calculated on read.** A stored list would need upkeep whenever an appointment or rule changes.
- **Pictures in PostgreSQL.** At most 300 KB each, and it avoids a file store with its own access rules and backup.

## Deviations from the specification

- Tests use Vitest, the runner chosen in Phase 1, not Jest. Supertest and Playwright are used as specified.
- BullMQ is not used: nothing in this phase runs in the background. Expired holds are removed at the next hold.
- No new dependency was added.
- Extra routes beyond the list: `/doctors/me`, `/doctors/:id/photo`, `DELETE /doctors/:id/schedule/:scheduleId`,
  `/schedule-requests`, `/schedule-conflicts`, `/scheduling-settings`.

## Known limits

- Moving an affected appointment is not possible yet; it is only listed.
- The conflict list checks the next 500 appointments of a clinic.
- Doctor choices in filters and forms show the first 100 doctors, the staff choice the first 100 staff members.
- The availability filter of the calendar works on the loaded page (25 doctors in the week view, 50 otherwise).
- A receptionist who may change schedules can change the whole week of a visible doctor, including sessions at other branches.
- No session across midnight.
