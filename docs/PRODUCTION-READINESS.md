# Production readiness

**Not production-ready yet.** The software side is done and tested. The items under "Missing" need accounts, a server or
decisions that only the owner can provide.

## Acceptance criteria

| Criterion | Implemented | Tested locally | Verified in production |
|---|---|---|---|
| Tenant isolation in application and database | Yes | Yes | Same code |
| Tests run automatically | Yes, GitHub Actions | Scripts yes, workflow result not checked here | Repository exists; confirm that the workflow is green |
| Encryption with a managed key | Yes, AWS KMS | With an emulator | No |
| HTTPS with a real certificate | Yes, Caddy and Let's Encrypt | Self-signed | No |
| Encrypted backups outside the server | Yes | With a local S3 server | No |
| Restore, including switching over | Yes | Yes | No |
| Alerts for API and database | Yes | Real outage, local receiver | No |
| E-mail | Yes, SMTP | With a test server | No |
| Outbound access to Meta and Google | Yes | Both reached | No |
| Super Admin two-step sign-in | Yes | Yes | Same code |
| Patient privacy | API only, no screens | Yes | Needs legal review |

## Missing

1. **GitHub.** `main` is pushed. Require the CI jobs for merging.
2. **Server and domain,** with ports 80 and 443 open and an encrypted disk.
3. **AWS KMS key** with the policy in `ENCRYPTION-ARCHITECTURE.md`.
4. **Storage for backups** in a separate account, and an age key pair made on another computer.
5. **E-mail provider,** with SPF, DKIM and DMARC for the sender domain.
6. **Address for alerts,** plus a check from outside the server.
7. **Legal review** of the questions in `PATIENT-PRIVACY.md`, and contracts with clinics.
8. **Outside penetration test** and a load test before a large rollout.

A small server with 2 CPUs and 4 GB of memory should be enough to start; this is an estimate, not a measurement.

## Go-live checklist

- [ ] CI is green on GitHub
- [ ] `https://<domain>` shows a valid certificate, and `http://` redirects
- [ ] A sign-in from another device shows its real address in `audit_logs`
- [ ] `.env` and `secrets/` are readable by their owner only (the alert file by its container too) and not in Git
- [ ] `KMS_PROVIDER=aws`, `SUPER_ADMIN_MFA=required`, `SWAGGER_ENABLED=false`, `ALLOW_DEMO_SEED=false`
- [ ] Two Super Admins exist, held by different people, with saved recovery codes
- [ ] An invitation e-mail arrives and is not marked as spam
- [ ] A backup in the real storage was restored on another machine
- [ ] Stopping PostgreSQL on the server raised an alert on a real phone
- [ ] The private age key is stored in two places away from the server
- [ ] The legal review is finished

## Before or during Phase 2

- Screens for recording consent, privacy notices, retention, export and erasure
- Database constraint against overlapping appointments of one doctor
- A narrow database scope for the notification worker
- Check of Meta's webhook signature before looking up the clinic
- `isConsented()` before every message, and deletion of calendar entries on erasure
- HTTP isolation tests for every new route
