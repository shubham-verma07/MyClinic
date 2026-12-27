# Phase 2 test report

Run on 27 December 2026 on the development machine, from the code of `feature/phase-2-doctor-scheduling`.

| Suite | Command | Result |
|---|---|---|
| Type check, lint, `npm audit` | `scripts/test.sh` | Passed, no known vulnerabilities |
| Backend unit | `scripts/test.sh` | 88 of 88 |
| Backend integration, PostgreSQL and Redis | `scripts/test.sh` | 193 of 193 |
| Frontend unit | `scripts/test.sh` | 32 of 32 |
| Migrations | `scripts/test.sh` | Fresh, repeated, no drift, upgrade with an existing doctor |
| RLS switched off on purpose | `scripts/test.sh` | Database tests fail as they must; the application layer still isolates clinics |
| Browser, full Docker stack | `scripts/e2e.sh` | 20 of 20, of which 14 from Phase 1 |
| HTTPS, outbound rules, backup, restore, alerts | `scripts/infra-check.sh` | Passed |

## What the new tests cover

- **Engine:** sessions, breaks, buffer, interval, custom length, versions, single days, leave, holidays, both clock changes.
- **Double booking:** 12 simultaneous requests for one slot give exactly one hold. The database refuses an overlap without the check too.
- **Leave and holidays:** all durations, approval, clinic rules, parallel entries, conflicts that leave appointments unchanged.
- **Access:** other clinics (reading and writing), other doctors, receptionists by branch, Super Admin, the schedule right for one receptionist.
- **Browser:** the whole path from adding a doctor to approved leave, for admin and doctor; receptionist without buttons; calendar
  navigation and filters; automatic accessibility checks (WCAG 2.1 A and AA rules) and page width at 360, 820 and 1280 pixels.

## Changes to Phase 1 tests

No test was removed or disabled, and no expectation was weakened.

- `rls.spec.ts`: rows for the nine new tables. One booking now starts an hour later, because the fixture's appointment occupies
  the original time and overlaps are refused since this phase. Its expectation is unchanged.
- `access-control.spec.ts`: covers every route outside sign-in and platform, not only `/clinic`; new routes are listed by role.

## Security review

Manual review of the diff plus the tests above. This is not a penetration test or a compliance statement.

| Finding | Result |
|---|---|
| Critical Phase 1 defects | None found |
| Leave reasons visible to all staff | Prevented: only the doctor and people who manage schedules see them |
| Uploaded file with a false image type | Prevented: type comes from the content; served with `nosniff` and a closed CSP |
| Doctor or receptionist reaching other doctors by ID | Prevented: 404 |
| Patient data in calendar or conflicts | Not included for anyone; tested |
| Costly schedule requests | Limited to 300 per minute and person |

## Performance

One clinic, 50 doctors, 181,000 appointments, 20 requests each, API and database on one laptop:

| Request | Median | 95th percentile |
|---|---|---|
| Free times, 1 day | 37 ms | 72 ms |
| Free times, 31 days | 130 ms | 183 ms |
| Calendar day, 50 doctors | 144 ms | 261 ms |
| Calendar week, 25 doctors | 178 ms | 285 ms |
| Calendar month, 25 doctors | 267 ms | 288 ms |
| Conflicts | 356 ms | 390 ms |
| Doctor list | 55 ms | 64 ms |

Found and fixed: the month view loaded every appointment and timed out the measurement; it now counts in the database. Time zone
calculations are cached. The week view for 25 fully booked doctors is 545 KB before compression.

## Not tested

- The GitHub Actions workflow for this branch: it runs once a pull request exists.
- Load from many users at once, screen readers, and browsers other than Chrome.
