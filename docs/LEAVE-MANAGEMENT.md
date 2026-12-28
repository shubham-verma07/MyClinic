# Leave management

| Duration | Fields |
|---|---|
| `FULL_DAY` | `startDate`, optional `endDate` (at most a year) |
| `HALF_DAY` | `startDate`, `half`: `FIRST` or `SECOND` |
| `CUSTOM` | `startDate`, `start`, `end` |

Categories: `EMERGENCY`, `PERSONAL`, `MEDICAL`, `OTHER`.

## Status

`PENDING` becomes `APPROVED` or `REJECTED`; `PENDING` and `APPROVED` can become `CANCELLED`. Entries are never deleted.

| Who enters it | Result |
|---|---|
| Clinic Admin | `APPROVED` |
| Doctor, for themselves | By the rule `doctorLeave`: `PENDING`, `APPROVED` or refused |
| Receptionist who may change schedules | `PENDING`; an admin approves it |

A doctor who needs approval cannot change approved leave, only cancel it and ask again. Two open entries of one
doctor cannot overlap. Only people who manage schedules can enter leave in the past.

## Appointments in the way

Adding, changing or approving leave returns `conflicts`: the affected appointments, without patient data. They keep
their status and stay on the list "Appointments to move" (Overview and Leave) until they are moved or cancelled.
The action to move an appointment belongs to booking in Phase 3.

## Privacy

Category and notes are visible to the doctor and to people who manage schedules. Others see only that the
doctor is away. The clinic's activity log names the action, never the reason.
