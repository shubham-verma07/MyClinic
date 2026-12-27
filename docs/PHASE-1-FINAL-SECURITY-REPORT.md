# Phase 1 final security report

27 December 2026. Everything below was run on a development machine, not on a production server.

**Result: the code is ready for Phase 2. The service is not production-ready yet**, because the certificate, KMS key,
off-server storage, e-mail provider and alert receiver have only been tested with local stand-ins. See
`PRODUCTION-READINESS.md`.

## Findings in this review

| # | Finding | Severity | State |
|---|---|---|---|
| 1 | Nginx wrote query strings to its log. A patient search would have logged names and phone numbers | High once patients exist | Fixed: paths only. Checked by `infra-check.sh` |
| 2 | A Super Admin account was protected by a password alone | High | Fixed: platform routes need two-step sign-in |
| 3 | Accepting an invitation opened a session with the password only, which would have skipped two-step sign-in | High, found while adding it | Fixed before release, with a test |
| 4 | Patient phone numbers were planned as readable text | Medium | Fixed: encrypted, per-clinic keys |
| 5 | In the database layer, a clinic could change its own status or short name. Only the API prevented it | Medium | Fixed: database trigger, with a test |
| 6 | The admin who invites someone saw the link and could have used it | Medium | Fixed when e-mail is configured: the link goes to the person only |
| 7 | With e-mail, a clinic could have sent unlimited invitations to any address | Medium | Fixed: 60 per hour and clinic |
| 8 | The backend had no controlled way out to the internet | Prerequisite | Fixed: allow-listing proxy |

The four findings of the earlier review (`PHASE-1-SIGN-OFF.md`) stay fixed.

## Row-Level Security

### The 28 failures

**They are not defects.** `rls-mutation-check.sh` switches RLS off on purpose, in a throwaway database, and expects the
isolation tests to fail. If they passed without RLS, they would prove nothing. With RLS on, there are no failures.

With the tests added now, the experiment gives **35 failures and 8 passes**:

| Failing tests without RLS | Number | Reason |
|---|---|---|
| RLS enabled, forced, policy on each table | 1 | It is switched off |
| Reading: own rows only; no scope; no clinic; unknown clinic or scope; malformed ID | 5 | All rows become visible |
| Writing: insert, update, delete in another clinic, for all tables and for single ones | 6 | The writes succeed or are no longer refused by a policy |
| Patients, doctors, appointments, clinics: read and change | 8 | Rows of the other clinic are reached |
| Appointment written into another clinic | 1 | The insert succeeds |
| Users, password hashes, sessions, clinical data in the wrong scope | 5 | Rows become visible |
| Making a Super Admin | 4 | The insert policy is off |
| Forged audit entry | 1 | The insert succeeds |
| Switching clinics; scope after commit or failure | 3 | Rows are visible without a scope |
| Consent and access log | 1 | The permitted erasure update reaches both clinics |

The 8 that pass rest on other mechanisms: role attributes, foreign keys, table privileges and the trigger from finding
5. All 11 HTTP isolation tests pass in the same experiment, so the application layer holds by itself.

### What is tested with RLS on

All statements run as `clinic_app`, the role of the API: not a superuser, no `BYPASSRLS`, owner of no table.

| Case | Result |
|---|---|
| SELECT in clinic A, all 19 tables with a `tenant_id` | Only rows of A |
| INSERT of a copy of a row of B, all 19 tables | Refused |
| UPDATE of rows of B, every table the API may update | 0 rows |
| DELETE of rows of B | 0 rows, or no permission |
| No scope, no clinic, unknown clinic, unknown scope | 0 rows |
| Malformed clinic ID, including an injection attempt | Error, no rows |
| One connection serving A, B, A in turn | Each sees its own rows |
| After commit, after a failed transaction | 0 rows |
| References to a branch, doctor or patient of B | Refused by foreign keys |

27 of 27 application tables have RLS enabled, forced and a policy. New tables without one fail the suite.

## Sign-in

| Control | State |
|---|---|
| Two-step sign-in | Required for Super Admins, optional for everyone. Codes work once, 10 attempts per 15 minutes, 10 recovery codes stored as hashes |
| Turning it on | Ends all sessions opened without it |
| Refresh tokens | Rotate; reuse ends the session and notifies the person |
| Sessions | Everyone sees their devices and can sign them out |
| Forgotten password | Same answer for known and unknown addresses, 3 requests per 15 minutes, never for Super Admins |
| Security messages | Password changed, two-step sign-in on or off, recovery code used, token reuse |
| Logs | A test runs the application at trace level and searches for links, passwords, tokens and addresses: none found |

## Test results

| Suite | Result |
|---|---|
| Backend unit | 41 of 41 |
| Backend integration, with real PostgreSQL, Redis and SMTP server, and a KMS emulator | 138 of 138 |
| of these: RLS | 43 of 43 |
| Frontend unit | 20 of 20 |
| Browser, on the Docker stack | 14 of 14 |
| Migrations: fresh, repeated, no drift, upgrade with data, refusal to drop readable phone numbers | Passed |
| RLS mutation check | Passed: 35 expected failures |
| Infrastructure rehearsal: networks, HTTPS, backup and restore, key rotation, alert | Passed |
| `npm audit`, both projects | No high or critical findings |
| Secret scan with gitleaks | No findings |

**Not run:** the GitHub Actions workflow itself (it was checked with actionlint, and its scripts ran here), anything against
real AWS, Let's Encrypt or a real e-mail provider, a load test, and an outside penetration test.

## Remaining risks

| Risk | Level |
|---|---|
| No outside penetration test and no load test | Unknown |
| Legal review of patient data handling is open (`PATIENT-PRIVACY.md`) | High until done |
| Losing the KMS key or the private backup key makes data unreadable for good | High, prevented by procedure |
| All on one server: its failure means downtime and up to one day of lost data | Medium |
| Clinic admins, who can export patient data, are not forced to use two-step sign-in | Medium |
| Patient names are readable in the database | Medium, needs disk encryption |
| Without e-mail, whoever creates a link can use it | Medium |
| The outbound proxy allows whole hosts: a compromised backend could send data to an attacker's own bucket or account there | Low |
| Common passwords of 12 or more characters are accepted | Low |
| Removed access can persist for up to 30 seconds if Redis fails at that moment | Low |
| RLS trusts the scope the API declares, so SQL injection could change it | Low, all raw SQL is parameterized |
