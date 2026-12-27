# Phase 1 production-readiness review

> Earlier review, kept for reference. `PHASE-1-FINAL-SECURITY-REPORT.md` replaces it.

Reviewed 27 December 2026 on the full Docker stack and a throwaway test database.

**Result: Phase 1 is signed off as a base for Phase 2.** Going live with real clinics also needs the
items under "Before going live".

## Test results

| Suite | Result |
|---|---|
| Backend unit | 24 of 24 |
| Backend integration (real PostgreSQL and Redis) | 88 of 88, 20 of them added in this review |
| Frontend unit | 17 of 17 |
| Browser tests on the Docker stack | 11 of 11 |
| `npm audit`, backend and frontend | 0 vulnerabilities |
| Migrations compared with `schema.prisma` | No difference |

## Resolved in this review

| # | Problem | Severity | Fix | Proof |
|---|---|---|---|---|
| 1 | The frontend and Nginx containers could reach Redis and PostgreSQL. Redis has no password and holds cached roles, so a compromised web container could have forged a Super Admin. | High if a web container is compromised | Separate `data` and `web` networks in `docker-compose.yml` | Connections from both containers are now blocked |
| 2 | A password reset link stayed valid after the owner changed the password, for up to one hour. | Medium | Any password change or reset cancels all open reset links | New test failed before the fix and passes now |
| 3 | A failed login took about 5 ms longer for existing accounts, which could reveal who has one. | Low | The audit entry is written after the response | Median 81.1 ms for existing accounts, 80.3 ms for unknown ones |
| 4 | 4 high-severity dependency warnings | Low here, see below | Patched versions through npm `overrides` | `npm audit` is clean; migrations, client generation and all tests pass |

## Row-Level Security

Checked in the catalog of the running stack:

- All 18 application tables have RLS enabled, forced and backed by at least one policy. The only table
  without it is `_prisma_migrations`, on which the API role has no rights.
- The API's connections use `clinic_app`: not a superuser, no `BYPASSRLS`, owner of no table.
- `clinic_app` can delete only from `membership_branches`, cannot change `audit_logs`, and cannot make
  anyone a Super Admin.
- `test/rls.spec.ts` lists tables from the catalog, so a new table without a policy fails the suite.

## Access across clinics

| Data | Database tests | HTTP tests |
|---|---|---|
| Patients, appointments | Read, count, join, update, lock, delete, insert; references to another clinic's branch, doctor or patient | None: no such API exists in Phase 1 |
| Doctors | The same | Read, edit, disable, invite, branch assignment |
| Clinic settings | The same | Read and edit with another clinic's ID |
| Branches, staff, audit log | Read, update, insert | Read and edit; lists and search show one clinic |

Every attempt was refused or found nothing.

## The 18 "expected" database test failures

**They are not failures of the product.** The normal suite has none. They came from a deliberate experiment:
RLS was switched off in a throwaway database to see whether the tests would notice. A security test that
still passes without the protection proves nothing.

| Failed tests | Why they fail without RLS |
|---|---|
| RLS is enabled, forced and has a policy (1) | It is switched off |
| Own rows only; nothing without a scope; nothing without a tenant (3) | Queries return the rows of every clinic |
| Insert, update and delete in another clinic (3) | The writes succeed |
| Users of other clinics; password hashes and sessions in 3 scopes; clinical data in platform scope (5) | The rows become visible |
| Making a Super Admin in 4 scopes (4) | The policy that refuses the insert is off. The update stays blocked by column privileges |
| Forging another clinic's audit entry (1) | The insert succeeds |
| A scope leaking through a pooled connection (1) | Rows are visible without any scope |

The other five tests in that file kept passing because different mechanisms enforce them: role attributes (1),
foreign keys (1) and table privileges for the append-only audit log (3). In the same experiment all 11 HTTP
isolation tests passed, so the application layer holds by itself.

With the tests added in this review the experiment gives 28 failures. Repeat it with
`./scripts/rls-mutation-check.sh`, which uses its own in-memory database and exits with 0 when the tests
fail as they should.

## Dependency warnings

| Warning | Origin | Exposure in this product |
|---|---|---|
| `mysql2`, SQL injection in one MySQL mode (GHSA-f763-mv98-7rv9) | Bundled with the `prisma` command | None: the database is PostgreSQL |
| `effect`, slow regular expression (GHSA-7589-6fvf-x4pw) | `@prisma/config` | Reads our own config file, no outside input |
| `@prisma/config`, `prisma` | Listed because they contain the two above | Same |

All four belong to the `prisma` command, which runs migrations. The API does not import it. Prisma stays on
7.10.1: `overrides` in `backend/package.json` raises `mysql2` from 3.24.4 to 3.27.0 and `effect` from 3.20.0 to
3.22.6, within the same major versions. Remove the overrides when Prisma ships these versions itself.

## Sign-in, reset and invitation flows

Confirmed by tests:

- Passwords use Argon2id. Access tokens last 15 minutes and are tied to a session that is checked on requests.
- Refresh tokens rotate; replaying an old one ends the session. The cookie is HttpOnly, Secure and SameSite=Strict.
- Login attempts are limited per account and address, also while Redis is down.
- Reset and invitation links are random 256-bit values stored as hashes. They work once, also under parallel
  use, expire, are replaced by newer ones, and cannot stand in for each other.
- A reset ends all sessions. It is refused for Super Admins and deactivated accounts.
- An invitation to someone with an account needs their existing password, so an invitation cannot take over
  an account. Suspended clinics and removed staff cannot be joined.

## Deployment

Verified: image builds, startup order, migrations (first and repeated), both seeds (first and repeated), backup
and restore, change of `APP_DB_PASSWORD`, Redis outage, development stack. The stack refuses missing secrets,
a short JWT secret, a short Super Admin password, and the demo seed without its switch. The API container does
not receive the database owner's credentials. The HTTPS setup in `DEPLOYMENT.md` was rehearsed with a
self-signed certificate, not on a public server.

## Remaining risks

| Risk | Level | Plan |
|---|---|---|
| No two-factor sign-in, not even for Super Admins | Medium | Add before many clinics depend on the platform |
| No e-mail. People pass links on by hand, and whoever holds a link can use it. For a new account, the inviting admin could use it themselves | Medium | E-mail delivery |
| Doctors and receptionists cannot recover a forgotten password | Medium, operational | Comes with e-mail |
| A Super Admin can take over a clinic admin's account with a reset link | Accepted | It is in the audit log and signs the owner out |
| Common passwords of 12 or more characters are accepted | Low | Check against a list of leaked passwords |
| Removed access can persist up to 30 seconds if a request races the change, or if Redis is down at that moment | Low | Bounded by the cache lifetime |
| A refresh token replayed within 10 seconds is treated as two open tabs | Low | Accepted |
| Someone with many addresses can block sign-in to one account for 15 minutes, or avoid per-address limits | Low | Limit at the TLS proxy |
| RLS trusts the scope that the API declares. SQL injection in the API could change it | Low | All raw SQL is parameterized; keep it so |
| The bundled PostgreSQL owner is a superuser | Low | Used by migrations and the admin seed only |
| No load test and no external penetration test | Unknown | Before a large rollout |

## Before going live

1. TLS proxy with a real certificate, and the client address passed on (`DEPLOYMENT.md`, HTTPS).
2. Daily backups stored off the server, with one restore rehearsed there.
3. An alert on `/api/v1/health/ready`.

## Phase 2 prerequisites

1. Put the project under version control and run all suites in CI on every change. Neither exists yet.
2. For each patient and appointment route, add HTTP isolation tests like those in `test/tenant-isolation.spec.ts`.
3. Add a database exclusion constraint against overlapping appointments of one doctor.
4. Choose how to encrypt WhatsApp and Google tokens and where the key lives. The columns exist, the encryption does not.
5. Give the notification worker its own narrow database scope; do not reuse `platform`.
6. Verify the signature of incoming WhatsApp webhooks before looking up the clinic.
7. Decide on consent, retention and logging of access to patient data, with legal advice on India's data
   protection law (DPDP Act).
8. Allow outbound access for the backend: today it is only on networks without a route to the internet, so
   calls to WhatsApp or Google would fail.
