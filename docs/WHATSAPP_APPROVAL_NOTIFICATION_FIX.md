# WhatsApp Approval Confirmation, Consent State & Inbox Sync — Root-Cause Analysis & Fix

Date: 2026-12-30  
Branch: `feature/docdin-frontend-transformation`  
Investigated booking: `SUNRISEFAM-20261230-000002` (`01a2c5a6-519c-74ac-8b90-aa52d22f075f`, patient `••••6018`, `Sunrise Family Clinic`)

## 1. Root Causes (Proven from Live Logs & Database)

Every issue visible in the 6 uploaded screenshots traced to concrete evidence in `clinic-postgres-1` and `clinic-backend-1` logs:

| Symptom in Screenshots | Verified Root Cause |
|---|---|
| Appointment `SUNRISEFAM-20261230-000002` shows `Confirmed` on Appointments, while WhatsApp still shows `awaiting clinic approval` and no confirmation arrived | Booking succeeded at `06:32:21.154Z` (`PENDING_APPROVAL`, in-band reply `READ`, provider ID `3EB0701E87E231DCE9DA78`). Approval succeeded at `06:32:45.607Z` (`POST /api/v1/appointments/01a2c5a6-519c-74ac-8b90-aa52d22f075f/approve` → `200`, `status = CONFIRMED`, status log written, `appointment.confirmed` outbox job `SENT` at `06:33:07.008Z`). However, `notification_deliveries` **SKIPPED** `appointment.confirmed` (`WHATSAPP`/`EMAIL`/`SMS`) with `NO_MESSAGE_CONSENT` because `Sunrise Family Clinic` has **`0` rows in `privacy_notices`**, and Postgres enforces `CHECK (action = 'WITHDRAWN' OR notice_id IS NOT NULL)` (`consent_granted_needs_notice`). |
| Patient `••••6018` typed `2` (`मेरी अपॉइंटमेंट` / My Appointments) and bot falsely replied *"अपॉइंटमेंट संदेश अभी बंद हैं। दोबारा शुरू करने के लिए START लिखें"* | Patient `••••6018` had **`0` rows in `notification_suppressions`** (never sent `STOP`) and **`0` rows in `consent_records`**. `handleMyAppointments()` previously gated an **inbound self-service request** on `isConsented('APPOINTMENT_MESSAGES')`, emitting misleading opt-out copy for a missing clinic privacy notice. |
| Patient sent `START` and got kicked back to the menu, then `2` failed again (infinite loop) | `START` deleted suppressions (none existed), found `0` published privacy notices, logged a warning, printed `optInPendingNotice`, and dumped the user back into `showMainMenu()` without fixing `handleMyAppointments()`. Typing `2` immediately repeated `"START लिखें"`. |
| WhatsApp Inbox showed `Unverified` | `patients.verified_at` is `NULL` (`isVerified = false`) for `••••6018` (unlike `••••4773`, which is staff-verified). That badge reflects clinic **staff identity verification**, not WhatsApp phone verification. |
| WhatsApp Inbox showed `Automated reminders paused (no active message consent)` and no live appointment status | `getConversationMessages()` only returned boolean `hasMessageConsent`, failing to distinguish `PRIVACY_NOTICE_MISSING` from `OPTED_OUT` (`STOP`), `WITHDRAWN`, or `NOT_GRANTED`, and returned no `latestAppointment` / last notification delivery status. |
| Backend log error: `OpenWA booking handler failed: Cannot read properties of undefined (reading 'toLowerCase')` | Legacy `whatsapp_conversations.data.options` rows (`••••1912`, `••••4773`) still contained `{ "id": "menu:book", "label": "Book Appointment" }` (old `label` field instead of `title`). `pickOption()` called `o.title.toLowerCase()` without guarding `undefined`. |
| Numeric out-of-range selection bug (caught during test verification) | In `pickOption()`, typing `2` when only 1 appointment existed fell through to `title.includes('2')`, matching digits inside dates/times (`2026`, `12:30 pm`) and silently opening appointment #1. |

## 2. Relevant Live Logs & Records

### Backend logs (`clinic-backend-1`, numbers redacted)
- `WhatsappBookingService`: `Tenant 01a2b5d4-00b8-768d-86c7-8f07c360d99d has no published privacy notice; booking created without GRANTED consent record.`
- `POST /api/v1/appointments/01a2c5a6-519c-74ac-8b90-aa52d22f075f/approve` → `200` (`97ms`)
- `OpenWA booking handler failed: Cannot read properties of undefined (reading 'toLowerCase')`

### Notification worker logs (`clinic-notification-worker-1`)
- `06:32:37 AM` — `{"event":"notifications.sweep","eventsProcessed":2,"remindersProcessed":0,"deliveriesAttempted":2}`
- `06:33:07 AM` — `{"event":"notifications.sweep","eventsProcessed":1,"remindersProcessed":0,"deliveriesAttempted":3}`

### Database state (`SUNRISEFAM-20261230-000002`)
- `appointments.status`: `CONFIRMED` (`updated_at: 2026-12-30 06:32:45.598+00`)
- `appointment_status_logs`: `NULL → PENDING_APPROVAL` (`SYSTEM`, `WhatsApp Bot`) and `PENDING_APPROVAL → CONFIRMED` (`USER`, `Dr. Asha Kulkarni`)
- `notification_jobs`: `appointment.requested` (`SENT`), `appointment.confirmed` (`SENT`)
- `notification_deliveries`:
  - `appointment.requested` / `WHATSAPP` (`hi`): `READ`, `provider_message_id: 3EB0701E87E231DCE9DA78`
  - `appointment.confirmed` / `WHATSAPP` (`hi`): `SKIPPED`, `NO_MESSAGE_CONSENT`
  - `appointment.confirmed` / `EMAIL` (`en`), `SMS` (`en`): `SKIPPED`, `NO_MESSAGE_CONSENT` (`EMAIL`/`SMS` only have `en` templates seeded; `WHATSAPP` resolved to `hi`)
- `privacy_notices` for `sunrise-family`: `0`
- `consent_records` for `••••6018`: `0`
- `notification_suppressions` for `••••6018`: `0`
- `whatsapp_conversations.data->'options'->0`: `••••1912` and `••••4773` held `{"id":"menu:book","label":"Book Appointment"}`; `••••6018` held `{"id":"menu:book","title":"अपॉइंटमेंट बुक करें"}`

## 3. Consent Policy & Notification Behavior (No Consent Fabricated or Bypassed)

We preserved PostgreSQL's `consent_granted_needs_notice` constraint and `isConsented()` invariant — **no privacy notice or consent record was fabricated or bypassed**.

- **Added `getConsentState()` (`backend/src/modules/privacy/consent.ts`)** returning one of 5 exact states: `GRANTED`, `OPTED_OUT`, `WITHDRAWN`, `PRIVACY_NOTICE_MISSING`, `NOT_GRANTED`.
- **Added `classifyNotificationCategory()` (`backend/src/modules/notifications/notification-events.ts`)** separating `BOOKING_TRANSACTIONAL`, `APPOINTMENT_UPDATE`, `REMINDER`, and `OTHER`.
- **Updated `AutomationService.deliverById()` (`backend/src/modules/notifications/automation.service.ts`)**:
  - `WITHDRAWN` → `SKIPPED` (`NO_MESSAGE_CONSENT`, *"Patient withdrew APPOINTMENT_MESSAGES consent."*) across all outbound categories.
  - `PRIVACY_NOTICE_MISSING` → `SKIPPED` (`NO_PRIVACY_NOTICE`) with category-specific explanations (reminders vs booking confirmations/updates).
  - `NOT_GRANTED` → `SKIPPED` (`NO_MESSAGE_CONSENT`) with category-specific explanations.
  - Never sends automated outbound notifications without valid consent + published privacy notice.
- **Inbound self-service (`handleMyAppointments`)**: Patient-initiated `My Appointments`, `Reschedule`, and `Cancel` are **never** blocked by missing `privacy_notices` or `NOT_GRANTED` consent. They only block on an explicit `STOP` suppression (`notification_suppressions`). Otherwise they immediately show live DB statuses (e.g., `कन्फर्म` / `Confirmed`) with a concise non-blocking privacy-notice note when applicable.
- **`START` & `STOP`**:
  - `STOP` (`openwa.webhook.service.ts`) now replies in the patient's saved language (`hi` or `en`), withdraws `APPOINTMENT_MESSAGES`, inserts `notification_suppressions` (`STOP`), and resets state to `IDLE`.
  - `START` (`whatsapp-booking.service.ts`) distinguishes: (a) privacy notice published → records `GRANTED` consent and resumes; (b) no notice + `STOP` cleared → confirms `STOP` was removed and explains automated alerts await privacy notice publication while `MENU`/`2` work now; (c) no notice + not opted out → truthfully explains the number is **not** opted out and points to `2`/`MENU` without restarting a confusing loop.
- **Booking confirmation prompt disclosure**: When no privacy notice is published, `confirmPrompt()` discloses *before* confirmation that automated approval updates and reminders are paused awaiting notice publication, instead of claiming consent will be recorded.

## 4. Files Changed

- **Backend**:
  - `backend/src/modules/privacy/consent.ts` (`ConsentState`, `ConsentStateResult`, `getConsentState`)
  - `backend/src/modules/notifications/notification-events.ts` (`NotificationCategory`, `classifyNotificationCategory`)
  - `backend/src/modules/notifications/automation.service.ts` (category-aware `NO_PRIVACY_NOTICE` vs `NO_MESSAGE_CONSENT` handling)
  - `backend/src/modules/whatsapp/whatsapp-copy.ts` (`noAppointmentsSuppressed`, `optInClearedPendingNotice`, `optInNotSuppressedPendingNotice`, updated `privacyNoticePending` & `optInPendingNotice`)
  - `backend/src/modules/whatsapp/whatsapp-booking.service.ts` (`normalizeStoredOptions`, strict numeric `pickOption`, `hasPublishedNotice`/`suppressedReason` context, honest `START`, non-blocking `handleMyAppointments`, truthful `confirmPrompt`)
  - `backend/src/modules/whatsapp/providers/openwa/openwa.webhook.service.ts` (bilingual `STOP` reply using saved language)
  - `backend/src/modules/whatsapp/whatsapp.service.ts` (`getConversationMessages` returns `consentState`, `hasPublishedPrivacyNotice`, `latestAppointment` with latest patient `WHATSAPP` delivery status)
- **Frontend**:
  - `frontend/src/lib/types.ts` (`PatientConsentState`, `WhatsappConversationLatestAppointment`)
  - `frontend/src/lib/appointments.ts` (`invalidateAppointments` now also invalidates `['clinic', clinicId, 'whatsapp']`)
  - `frontend/src/pages/clinic/whatsapp-inbox.tsx` (`ID unverified` label with tooltip, exact consent state messaging + admin **Publish privacy notice** link, **Latest appointment** status & notification delivery strip)
  - `frontend/src/pages/clinic/appointment.tsx` (admin **Publish privacy notice** link on `NO_PRIVACY_NOTICE` skipped deliveries)
- **Tests**:
  - `backend/test/openwa.spec.ts` (updated missing-notice wording assertion)
  - `backend/test/whatsapp-automation-bilingual.spec.ts` (new end-to-end test covering missing privacy notice, legacy `{ id, label }` options, approval `NO_PRIVACY_NOTICE` skip, inbox API sync, non-blocking `2` showing live `Confirmed` status, non-suppressed `START`, and `STOP` → `START` cycle)

## 5. Database Changes

None. No new migration was required; existing schema, RLS policies, and `consent_granted_needs_notice` CHECK constraint remain intact.

## 6. Test & Build Results

- **Backend**:
  - `tsc --noEmit`: 0 errors
  - `oxlint src test`: 0 warnings, 0 errors (192 files)
  - `nest build`: clean
  - Unit tests (`vitest run --project unit`): **14/14 files, 149/149 tests passed**
  - Integration tests:
    - `test/notifications.spec.ts` (3/3), `test/whatsapp.spec.ts` (4/4), `test/openwa.spec.ts` (4/4), `test/whatsapp-automation-bilingual.spec.ts` (3/3) — **4/4 files, 14/14 tests passed**
    - Prior batch also passed `test/privacy.spec.ts`, `test/patients-phase3.spec.ts`, `test/access-control.spec.ts` (11/11)
- **Frontend**:
  - `tsc -b`: 0 errors
  - `oxlint`: 0 errors (32 pre-existing warnings)
  - Unit tests (`vitest run`): **9/9 files, 55/55 tests passed**
  - Production build (`vite build`): clean (`1.57s`)
- **Docker local stack (`http://127.0.0.1:8080`)**: Rebuilt and deployed `backend`, workers, and `frontend`; `/api/v1/health/ready` verified healthy.

## 7. Action Required for Live Approval Confirmations & Remaining Limitations

- **Live approval WhatsApp messages will remain `SKIPPED (NO_PRIVACY_NOTICE)` until `Sunrise Family Clinic` publishes its real Privacy Notice** under **Settings → Privacy** (we intentionally did not invent legal notice text or fabricate consent). Once published:
  - New WhatsApp bookings and `START` replies record genuine `GRANTED` `APPOINTMENT_MESSAGES` consent rows.
  - Existing patients without a consent row (such as `••••6018`) can reply `START` (or staff can record consent in Patient 360) so future approvals, updates, and 2-hour reminders deliver automatically.
- **Live WhatsApp handset delivery was not executed by the agent** — no unsolicited messages were sent to any real patient number. End-to-end approval, consent, `START`/`STOP`, legacy option handling, and inbox synchronization were verified against mocked OpenWA/Meta servers in automated integration tests.
