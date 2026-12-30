# DocDin — Clinic Token & Live Queue Management Implementation Plan

Date: 2026-12-30  
Branch: `feature/docdin-frontend-transformation`  
Migration target: `20270111000000_clinic_token_live_queue_module`

## 1. Existing Architecture Findings (Zero Duplication)

Inspection of the existing DocDin codebase confirms a working Phase B foundation that this module **extends** rather than replaces:

| Layer | Existing Asset | How This Module Reuses It |
| --- | --- | --- |
| Database | `queue_sequences`, `queue_entries`, `patient_check_ins`, `appointments`, `branches`, `doctor_profiles`, `patients`, `clinics` | Add `SKIPPED` to `QueueStatus`, add additive token/tracking/recall/room columns on `queue_entries`, and add 4 focused RLS tables (`queue_configs`, `queue_doctor_rooms`, `queue_sessions`, `queue_token_history`, `queue_display_tokens` — 5 tables total) |
| Backend services | `CheckInQueueService`, `WalkInService`, `QueueEventsService`, `AvailabilityService`, `AppointmentsLifecycleService` | Extend `CheckInQueueService` with `tokenCode`, `SKIPPED`/`CANCELLED`/`NO_SHOW`, re-call, manual ordering, observed-duration wait estimates, history logging, daily summary, queue config, tracking links, and TV display endpoints |
| Real-time | `QueueEventsService` (`EventEmitter` SSE hub) + `GET /patient-queue/stream` | Extend with token/session/config events and add token-scoped public SSE endpoints (`/public/queue/track/:token/stream` and `/public/queue/display/:token/stream`) plus `proxy_buffering off` in `nginx/nginx.conf` |
| Auth & RLS | `AccessGuard`, `@RequirePermission`, `DbService.tenant`, `app.lookup_*` `SECURITY DEFINER` helpers | Reuse existing RBAC (`CLINIC_ADMIN`, `RECEPTIONIST`, `DOCTOR`) — **no weak standalone PIN**. Public Patient & TV views use CSPRNG opaque tokens stored as SHA-256 hashes resolved through narrow `SECURITY DEFINER` lookup functions (`REVOKE ALL FROM PUBLIC; GRANT EXECUTE TO clinic_app`) |
| Frontend | React 19, Tailwind v4, shadcn/ui, `motion/react-m`, `recharts`, `qrcode`, DocDin Clinical Editorial tokens (`#0B2538`, `#0F5C6E`, `#E1F1EC`, `#D97706`, `#B91C1C`) | Build all 5 views reusing `PageHeader`, `Panel`, `KpiCard`, `StatusBadge`, `Filter`, `Dialog`, `Tabs`, `Table`, `Chart`, `Skeleton`, and `motion` presets (`prefers-reduced-motion` honored globally) |

## 2. Database Design (`20270111000000_clinic_token_live_queue_module`)

All new tables carry `tenant_id`, composite `(tenant_id, ...)` foreign keys, `GRANT` to `clinic_app`, and `ENABLE` + `FORCE ROW LEVEL SECURITY` with `tenant_isolation` policies.

1. **`QueueStatus` enum extension**: add `SKIPPED`.
   - Transitions:
     - `SCHEDULED → CHECKED_IN | WAITING | CANCELLED | NO_SHOW`
     - `CHECKED_IN → WAITING | CALLED | SKIPPED | CANCELLED | NO_SHOW`
     - `WAITING → CALLED | SKIPPED | CANCELLED | NO_SHOW`
     - `CALLED → IN_CONSULTATION | WAITING | SKIPPED | CANCELLED | NO_SHOW`
     - `SKIPPED → WAITING | CALLED | CANCELLED | NO_SHOW`
     - `IN_CONSULTATION → COMPLETED | WAITING | CANCELLED`
     - `COMPLETED | CANCELLED | NO_SHOW → []` (terminal)
2. **`queue_entries` additive columns** (preserving existing `queue_number` & unique constraints):
   - `token_code VARCHAR(24)` (e.g., `T-001`, formatted from prefix + padding at creation, backfilled cleanly for existing rows)
   - `public_token_hash CHAR(64) UNIQUE` (SHA-256 of CSPRNG patient tracking token; nullable for legacy rows until issued)
   - `recall_count INT DEFAULT 0`, `last_recalled_at TIMESTAMPTZ`
   - `skipped_at TIMESTAMPTZ`, `cancelled_at TIMESTAMPTZ`, `no_show_at TIMESTAMPTZ`
   - `status_note VARCHAR(240)`
   - `manual_order_offset INT DEFAULT 0` (authorized queue adjustments preserving original `arrival_at`)
   - `consultation_room VARCHAR(60)` (snapshot at token assignment/session)
3. **`queue_configs`** (clinic-wide default with `branch_id IS NULL` or optional per-branch override):
   - `token_prefix` (`'T'`), `number_padding` (`3`, 2–5), `reset_policy` (`'DAILY'` | `'NEVER'`, default `'DAILY'`)
   - `default_consultation_minutes` (`15`), `use_observed_duration` (`true`), `min_observed_samples` (`5`)
   - `operating_hours_start` (`'09:00'`), `operating_hours_end` (`'20:00'`)
   - `sync_appointment_on_complete` (`true` to preserve existing Phase B clinic rule & test contract; Clinics can set `false` in Queue Settings so queue completion leaves appointment status untouched)
   - `patient_access_enabled` (`true`)
   - `tv_show_next_count` (`5`, 1–12), `tv_show_doctor_names` (`true`), `tv_audio_enabled` (`false`), `tv_rotation_seconds` (`10`), `tv_theme` (`'CLINICAL_DARK'` | `'CLINICAL_LIGHT'`), `tv_announcement_text` (`VARCHAR(240)?`)
4. **`queue_doctor_rooms`** (per `(tenant_id, branch_id, doctor_profile_id)`):
   - `consultation_room VARCHAR(60)`, `token_prefix VARCHAR(12)?`, `is_active BOOLEAN DEFAULT true`
5. **`queue_sessions`** (daily clinic/branch/doctor session keyed by clinic-timezone `date_key`):
   - `status` (`'OPEN' | 'PAUSED' | 'CLOSED'`), `consultation_room`, `opened_at`, `closed_at`, `updated_by`
6. **`queue_token_history`** (immutable audit history for every token status/recall/priority/order change):
   - `queue_entry_id`, `from_status`, `to_status`, `action`, `actor_type`, `actor_id`, `actor_name`, `reason`, `metadata`, `created_at`
7. **`queue_display_tokens`** (revocable CSPRNG credentials for TV displays):
   - `branch_id?`, `doctor_profile_id?`, `label`, `token_hash CHAR(64) UNIQUE`, `is_active`, `expires_at?`, `last_used_at?`, `created_by`, `revoked_at?`
8. **Narrow `SECURITY DEFINER` lookup helpers**:
   - `app.lookup_queue_tracking_token(p_token_hash char(64))`
   - `app.lookup_queue_display_token(p_token_hash char(64))`
   - Explicit `REVOKE ALL ... FROM PUBLIC; GRANT EXECUTE ... TO clinic_app`.

## 3. Estimated Wait Time Algorithm

For every `WAITING` / `CHECKED_IN` token, wait time is computed dynamically and always labeled **Estimated** (never guaranteed):

1. Base consultation duration: doctor's `consultationMinutes` (fallback `queue_configs.default_consultation_minutes`, fallback `15`).
2. Observed duration adjustment: when `use_observed_duration = true` and the doctor has `>= min_observed_samples` completed consultations (clamped to `[5, 90]` min, today or trailing 14 days), use the trimmed mean / average observed duration from `consultation_started_at → completed_at`.
3. Queue ahead calculation: count active patients ahead in that doctor's branch queue (`IN_CONSULTATION` counts as remaining minutes from `consultation_started_at` or half duration; `CALLED` / `WAITING` / `CHECKED_IN` ahead count as full duration).
4. Schedule & break awareness: inspect the doctor's active `DoctorScheduleSession` and `DoctorBreak` windows for the clinic day in clinic timezone. If the projected consultation overlaps a configured break or falls after shift end, add the break duration and flag `outsideHours: true` / `includesBreak: true`.
5. Return `{ estimatedWaitMinutes, estimateRange: [min, max], perPatientMinutes, basis: 'OBSERVED' | 'CONFIGURED', includesBreak, outsideHours, isEstimate: true }`.

## 4. API Endpoints & RBAC

### Authenticated Clinic Endpoints (`/api/v1`)
- `GET /patient-queue` (`appointment:read`) — enriched with `tokenCode`, `consultationRoom`, `recallCount`, `estimatedWait` breakdown, `eligibleSession`, search (`q`), `status`, `branchId`, `doctorId`, `date`.
- `GET /patient-queue/stream` (`appointment:read`) — tenant-scoped SSE stream.
- `GET /patient-queue/eligible-appointments` (`appointment:read`) — confirmed appointments on `date` without an active `queue_entries` row (so reception can assign tokens with one click).
- `GET /patient-queue/summary` (`appointment:read`) — **Aaj Ka Hisaab** real DB aggregation (status counts, avg wait, avg consult duration, doctor-wise, branch-wise, hourly token counts).
- `GET /patient-queue/:id/history` (`appointment:read`) — immutable token audit history.
- `POST /patient-queue/call-next` (`appointment:manage` or `appointment:approve`) — atomic `FOR UPDATE SKIP LOCKED` honoring priority + manual order offset + arrival time.
- `POST /patient-queue/:id/{call,recall,start-consultation,complete,skip,cancel,no-show,return-to-waiting}` (`appointment:manage` or `appointment:approve`).
- `POST /patient-queue/:id/priority` (`appointment:manage`).
- `POST /patient-queue/:id/reorder` (`appointment:manage`) — adjust `manualOrderOffset` with required audit reason (preserving `arrivalAt`).
- `POST /patient-queue/:id/tracking-link` (`appointment:manage`) — issues/rotates CSPRNG patient tracking token, returns `{ token, path }` (only SHA-256 hash stored).
- `GET /queue/settings` (`clinic:read`) — returns clinic config (with defaults), branch overrides, doctor room assignments, clinic timezone, and active display tokens (never raw hashes).
- `PUT /queue/settings` (`clinic:update`) — upserts clinic config / optional branch override and doctor room assignments.
- `POST /queue/sessions/status` (`appointment:manage`) — `OPEN | PAUSED | CLOSED` for branch + doctor + day.
- `POST /queue/display-tokens` (`clinic:update`) — creates revocable TV display token, returns raw token **once**.
- `DELETE /queue/display-tokens/:id` (`clinic:update`) — revokes TV display token immediately.

### Public Purpose-Specific Endpoints (No Patient PII, Zero Medical Data)
- `GET /public/queue/track/:token` (`@Public()`) — Patient **Mera Number** snapshot.
- `GET /public/queue/track/:token/stream` (`@Public()`, SSE) — token-scoped real-time push filtered to matching `(tenantId, branchId, doctorProfileId)`.
- `GET /public/queue/display/:token` (`@Public()`) — TV Display snapshot (zero patient names, zero phones, zero visit reasons).
- `GET /public/queue/display/:token/stream` (`@Public()`, SSE) — display-scoped real-time push.

## 5. Five Frontend Views

| View | Route | Access | Purpose |
| --- | --- | --- | --- |
| A. Patient — Mera Number | `/q/:token` | Public (opaque CSPRNG token) | Mobile-first live token tracker with EN/HI toggle, animated position/status, labeled wait estimate, clinic/doctor/room info, last updated indicator |
| B. Reception — Token Management | `/c/:clinicId/queue` | `appointment:read` (mutations gated by permissions) | Upgraded live desk console: walk-in token dialog, assign token to booked appointment dialog, search/branch/doctor/date/status filters, lifecycle controls including Skip/Cancel/No-Show/Re-call/Reorder, QR + tracking link modal, TV display shortcut, SSE + 5s polling fallback |
| C. TV — Full-Screen Queue Display | `/tv/:token` | Public (revocable CSPRNG display token) | High-contrast large-display board with oversized current token, upcoming tokens, doctor + room cards, clinic branding, live clock, connection pill, Fullscreen toggle, optional gated audio chime/announcement |
| D. Aaj Ka Hisaab — Daily Summary | `/c/:clinicId/queue/summary` | `appointment:read` | Real-data KPIs, Recharts status & doctor charts, doctor-wise & branch-wise summary tables, date/branch/doctor filters |
| E. Queue Settings | `/c/:clinicId/settings/queue` | `clinic:read` (edits `clinic:update`) | Prefix/padding/reset policy, clinic timezone, observed duration settings, operating hours, `syncAppointmentOnComplete`, doctor room assignments, TV preferences & audio toggle, revocable TV display token manager |

## 6. Appointment Integration & Safety

- Walk-in token generation reuses `WalkInService.create()` (canonical `AvailabilityService` + `PatientCheckIn` + `QueueEntry` + `appointmentNumber`), automatically issuing a `tokenCode` and `publicTokenHash`.
- Appointment-to-token assignment reuses `CheckInQueueService.checkIn()`.
- Appointment cancellation (`appointments-lifecycle.service.ts`), rescheduling, and confirmed no-show (`no-show.service.ts`) already mark active `queue_entries` as `CANCELLED` / `NO_SHOW`; we emit `QueueEventsService` events after commit so TV/Patient/Reception views update instantly!
- Queue completion only transitions the linked `Appointment` to `COMPLETED` when `queue_configs.sync_appointment_on_complete = true` (default preserves existing Phase B behavior; admins can disable it per clinic).

## 7. Real-Time & Nginx Updates

- Update `nginx/nginx.conf` to add a dedicated `location ~ ^/api/v1/(patient-queue/stream|public/queue/(track|display)/[^/]+/stream)$` block with `proxy_buffering off; proxy_cache off; proxy_read_timeout 3600s;`.
- Frontend uses `EventSource` with automatic reconnect backoff and controlled 5s polling fallback (handles multi-replica deployments and offline states gracefully with explicit Live / Reconnecting / Polling status indicators).

## 8. Verification Plan

- Unit tests: wait-time estimator (configured vs observed, breaks, outside hours), token formatting/padding, state transition matrix.
- Integration tests (`backend/test/token-queue.spec.ts`): concurrent token generation, daily numbering & clinic timezone reset boundary, duplicate active token guard, full state transitions (incl. `SKIPPED`, `CANCELLED`, `NO_SHOW`, `recall`, `reorder`), `syncAppointmentOnComplete` on vs off, appointment cancel/reschedule event sync, tenant isolation, RBAC (reception/doctor/branch scope), invalid/revoked/cross-tenant public patient & TV tokens, zero PII in TV payload, daily summary accuracy, queue settings persistence.
- Update `test/rls.spec.ts` and `test/access-control.spec.ts` for all 5 new tables and all new routes.
- Frontend `typecheck`, `lint`, unit tests, production build.
- Docker rebuild, migrate, deploy locally (keeping `openwa-gateway` & staging untouched).
- Live browser verification (via browser subagent / Playwright across Reception, Patient Mera Number, TV Display, Aaj Ka Hisaab, Queue Settings, and unauthorized access).
- Final report at `docs/TOKEN_QUEUE_IMPLEMENTATION_REPORT.md`.
