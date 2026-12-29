# Calendar Conflict Handling

## Core Invariant

**DocDin never automatically cancels, moves, or overwrites a confirmed MyClinic appointment when an external Google Calendar event overlaps it.**

Instead, incoming synchronization detects overlaps against upcoming occupying appointments (`PENDING_APPROVAL`, `CONFIRMED`, `RESCHEDULE_REQUESTED`) and records durable conflict records for human review.

## Conflict Lifecycle

| Status | Meaning |
|---|---|
| `OPEN` | Active overlap between a DocDin appointment and an external Google busy period |
| `RESOLVED` | Cleared either by an authorized user (after rescheduling/confirming coverage) or automatically when the overlapping external Google event is deleted or changed to free (`transparent`) |
| `DISMISSED` | Explicitly acknowledged and ignored by an authorized user with an optional audit note |

| Kind | Meaning |
|---|---|
| `EXTERNAL_EVENT_OVERLAP` | External busy event overlaps an existing appointment |
| `EXTERNAL_EVENT_MOVED` | Previously tracked overlapping external event shifted its start/end time |
| `SYNC_FAILURE` | Reserved for severe sync-induced conflicts |

A partial unique index `calendar_conflicts_one_open` on `(tenant_id, appointment_id, external_event_id) WHERE status = 'OPEN' AND external_event_id IS NOT NULL` guarantees repeated sync runs never create duplicate open conflicts.

## Privacy Protections

Conflict records (`calendar_conflicts`) store only:
- `appointment_id`, `appointment_starts_at`, `appointment_ends_at`
- `external_event_id` (nullable FK), `external_starts_at`, `external_ends_at`, `is_all_day`
- Resolution metadata (`resolution_note`, `resolved_by`, `resolved_at`)

Personal Google event titles, descriptions, attendees, and locations are **never** copied into `calendar_conflicts` or returned to Clinic Admins or receptionists.

## Visibility & Resolution Permissions

- **Doctor**: sees and resolves/dismisses conflicts for their own doctor profile (`GET /calendar/conflicts`, Doctor Calendar Integration page, Calendar Day dialog).
- **Clinic Admin (`doctor:manage`)**: sees and resolves/dismisses conflicts across the clinic on the Google Calendar dashboard and Calendar page.
- **Receptionist (`doctor:read-all`)**: sees conflicts for assigned branches on the Calendar page; can resolve/dismiss only if granted `approvesAppointments` (`appointment:approve`).

Every creation, resolution, and dismissal writes an entry to `audit_logs` (`google_calendar.conflict_detected`, `google_calendar.conflict_resolved`, `google_calendar.conflict_dismissed`).
