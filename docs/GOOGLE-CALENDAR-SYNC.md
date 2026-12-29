# Google Calendar Two-Way Synchronization Engine

## Two Directions

### Direction A: MyClinic → Google Calendar (Outbound)

Triggered asynchronously via `calendar_sync_jobs` written inside the appointment transaction, then pushed to the BullMQ `google-calendar-outbound` queue (concurrency `5`, limiter `10/sec`, 5 retries with exponential backoff from 5s). Synchronous appointment HTTP requests never wait on Google API calls.

| Appointment Transition | Sync Action | Policy |
|---|---|---|
| Created as `PENDING_APPROVAL` | None | Pending requests never create confirmed Google events |
| Approved (or auto-confirmed on create) | `EVENT_CREATE` | Inserts event using deterministic ID `mc<appointmentUuidHex>` (`[a-v0-9]`, RFC 2938 base32hex) |
| Rescheduled (direct or approved) | `EVENT_UPDATE` | Updates existing Google event via `PATCH` (skips call if `payload_hash` unchanged) |
| Cancelled | `EVENT_CANCEL` | `DELETE` removes event (`404`/`410` ignored), `MARK_CANCELLED` prefixes `[Cancelled]` and sets `status: cancelled`, `transparency: transparent` |
| Completed / No-show | None | Preserves calendar event history |
| Rejected / Expired | None | Never creates confirmed event |

**Idempotency guarantees**:
- Deterministic `google_event_id` (`mc` + lowercase hex UUID) ensures retries never duplicate events.
- If `events.insert` returns `409 Conflict` (e.g., previous attempt succeeded at Google before DB commit), the engine transparently falls back to `events.patch`.
- `payload_hash` (SHA-256 of normalized event payload) skips unnecessary `PATCH` requests to protect Google API quotas.
- `appointments.google_event_id` is kept synchronized with `calendar_events.google_event_id`.

**Event Privacy Controls** (`event_privacy_mode` on `google_calendar_accounts`):
- `REFERENCE_ONLY` (default): Title `Clinic Appointment — Dr. <Name>`, Description contains only appointment reference, clinic, and branch. Zero patient name, phone number, email, or clinical notes.
- `INCLUDE_TYPE`: Adds appointment type label without patient identity.
- `INCLUDE_PATIENT_FIRST_NAME`: Includes patient's first name only in title (never surname, phone, email, or medical notes).

All outbound events set `visibility: 'private'` and `extendedProperties.private = { docdinAppointmentId, docdinManaged: 'true' }`.

### Direction B: Google Calendar → MyClinic Availability (Inbound)

Executed via the BullMQ `google-calendar-sync` queue (concurrency `3`, limiter `5/sec`, 5 retries with exponential backoff from 10s).

1. **Initial / Full Sync**: Calls `GET /calendar/v3/calendars/{id}/events?singleEvents=false&showDeleted=true&maxResults=250`, paginating via `nextPageToken` until `nextSyncToken` is returned. Persists `nextSyncToken` in `calendar_sync_states`. Any previously stored external event absent from a full sync is marked deleted.
2. **Incremental Sync**: Calls `events.list` with `syncToken` (without forbidden parameters such as `timeMin`, `timeMax`, `orderBy`, `q`, `iCalUID`). Processes only added, updated, and `status: cancelled` delta events and stores the new `nextSyncToken`.
3. **`410 Gone` Recovery**: When Google invalidates a `syncToken`, the engine clears `sync_token`/`page_token`, logs `sync.full_token_recovery`, and executes a safe full resynchronization automatically.
4. **Push Notifications (Watch Channels)**:
   - Registered via `POST /calendar/v3/calendars/{id}/events/watch` when `GOOGLE_WEBHOOK_BASE_URL` is configured (HTTPS required in production).
   - Stores only the SHA-256 hash (`channel_token_hash`) of the random `X-Goog-Channel-Token`.
   - Webhooks are treated strictly as untrusted *signals* (`exists` / `not_exists` queue an idempotent `EXTERNAL_SYNC` job; `sync` updates channel heartbeat). Event payloads are always fetched directly from Google via authenticated API calls.
   - Scheduler renews active watch channels proactively when within **24 hours** of expiry and stops replaced channels cleanly.
5. **Scheduled Reconciliation**: Because push notifications can be dropped or delayed (and are unavailable on plain `localhost`), `calendar-worker` enqueues periodic incremental syncs every `GOOGLE_SYNC_INTERVAL_SECONDS` (default `300s`), sweeps any Postgres `QUEUED` jobs whose Redis push failed during transient outages, and refreshes access tokens within 10 minutes of expiry.

## Event Normalization & Recurrence Expansion

`backend/src/modules/google-calendar/recurrence.ts` converts external Google events into normalized UTC half-open intervals `[starts_at, ends_at)` inside `external_calendar_busy_periods` over a rolling horizon (`[now - 1d, now + 90d]`):
- **DocDin-managed events** (`docdinManaged: 'true'` or matching `calendar_events.google_event_id`): flagged `is_docdin_managed = true`, producing **0** busy rows so DocDin never double-blocks or self-conflicts with its own bookings.
- **Busy (`opaque`, default)** → generates busy intervals blocking future appointment slots.
- **Free (`transparent`)**, **cancelled**, or **deleted** → generates **0** busy intervals.
- **All-day events** (`start.date` / exclusive `end.date`) → converted to DST-safe UTC bounds using the calendar/clinic timezone.
- **Recurring events** (`RRULE:FREQ=DAILY|WEEKLY|MONTHLY|YEARLY`, `INTERVAL`, `COUNT`, `UNTIL`, `BYDAY` including ordinals, `BYMONTHDAY`, `BYMONTH`, `EXDATE`, `RDATE`) → expanded safely (capped at 500 instances per master event), excluding both `EXDATE`s and overridden/cancelled exception start timestamps (`recurringEventId` + `originalStartAt`).

## Availability Engine Integration

- `backend/src/modules/scheduling/rules.ts` loads `external_calendar_busy_periods` alongside clinic appointments and holds into `DoctorRules.externalBusy`.
- External events **never alter** configured weekly working hours.
- `freeSlots` checks `overlaps(withBuffer(slot), ext)` so clinic post-consultation buffer prevents back-to-back crowding before an external event without inflating the end of personal events.
- **Stale/Unavailable Sync Policy** (`unavailable_policy` on `google_calendar_accounts`):
  - Every `GET /doctors/:id/availability` and `GET /appointments/availability` response includes `calendarSync: { status, lastSyncAt, isStale, unavailablePolicy, warning }`.
  - Under `WARN` (default, non-breaking for existing clinics), warnings are surfaced clearly when sync status is `ERROR`, `AUTH_EXPIRED`, `PERMISSION_REVOKED`, or older than `GOOGLE_STALE_SYNC_MINUTES` (default `30`).
  - Under `BLOCK`, stale or failed integrations fail closed: availability returns empty slots and `POST /appointments` returns `409 CALENDAR_UNAVAILABLE` rather than silently assuming the doctor is free.

## Dead-Letter Queue & Monitoring

Terminal job failures (after 5 retries or immediately on `UnrecoverableError` such as revoked OAuth permissions) are:
1. Marked `status = 'DEAD'` in `calendar_sync_jobs` with sanitized `last_error`.
2. Enqueued into the BullMQ `google-calendar-dlq` queue for inspection and replay.
3. Logged at `error` level as structured event `google_calendar.job_dead` (without tokens or PII).
4. Surfaced in Clinic Admin → Integrations → Google Calendar (`Failed / dead jobs` KPI and **Sync jobs** tab).
