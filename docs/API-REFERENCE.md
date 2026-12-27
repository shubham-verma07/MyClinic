# API reference: doctors and scheduling

Base path `/api/v1`. Send `Authorization: Bearer …` and `X-Clinic-Id`. The complete, generated reference with all fields is at
`/api/docs` when `SWAGGER_ENABLED=true`. Phase 1 routes are listed in the README.

Permissions: *read* means every clinic role, limited to the doctors that person may see. *own* means a doctor for themselves, as the
clinic rules allow. *manage* means Clinic Admin, or a receptionist who may change schedules.

| Method and path | Who | Purpose |
|---|---|---|
| `GET /doctors` | read | `search`, `specialization`, `branchId`, `status`, `page`, `pageSize` |
| `POST /doctors` | Admin | Add; returns `doctor` and `invitation` |
| `GET /doctors/me` | Doctor | Own profile |
| `GET /doctors/:id` | read | Profile |
| `PATCH /doctors/:id` | Admin | Change |
| `POST /doctors/:id/activate`, `/deactivate` | Admin | Take appointments or not |
| `GET /doctors/:id/photo` | read | Picture |
| `PUT`, `DELETE /doctors/:id/photo` | Admin | Raw image, up to 300 KB |
| `GET /doctors/:id/schedule` | read | Current week, planned weeks, single days, requests |
| `PUT /doctors/:id/schedule` | manage, own | New week from a date on |
| `DELETE /doctors/:id/schedule/:scheduleId` | manage, own requests | Withdraw or end |
| `POST /doctors/:id/schedule-overrides` | manage, own | One date |
| `GET /doctors/:id/schedule-history` | manage, own | All changes |
| `GET /doctors/:id/availability` | read | `from`, `to`, `branchId`, `duration` |
| `GET /doctors/:id/breaks` | read | Breaks of the current week |
| `POST /doctors/:id/breaks` | manage, own if `DIRECT` | Add |
| `PATCH`, `DELETE /doctors/:id/breaks/:breakId` | manage, own if `DIRECT` | Change, remove |
| `GET /doctors/:id/leaves` | read | `status`, `from`, `to` |
| `POST /doctors/:id/leaves` | manage, own | Add or request |
| `PATCH`, `DELETE /doctors/:id/leaves/:leaveId` | manage, own | Change, cancel |
| `GET /leaves` | read | Also `doctorId` |
| `POST /leaves/:leaveId/approve`, `/reject` | Admin | Decide, optional `note` |
| `GET /schedule-requests` | Admin | Hours that doctors asked for |
| `POST /schedule-requests/:scheduleId/approve`, `/reject` | Admin | Decide |
| `GET /schedule-conflicts` | Admin, Receptionist | Appointments that no longer fit |
| `GET /holidays` | read | `year`, `branchId` |
| `POST /holidays`, `PATCH`, `DELETE /holidays/:id` | Admin | Manage |
| `GET /calendar/day`, `/week`, `/month` | read | `date`, `doctorId`, `branchId`, paged by doctor |
| `GET /scheduling-settings` | read | Clinic rules |
| `PATCH /scheduling-settings` | Admin | Change them |

Lists answer `{ items, total, page, pageSize }`. The month view has the number of appointments per day and an empty `appointments` list.

## Errors

`{ "error": { "code", "message", "details", "requestId" } }`

| Status | Codes |
|---|---|
| 400 | `VALIDATION_FAILED`, `INVALID_SCHEDULE`, `INVALID_INTERVAL`, `INVALID_DATES`, `DATE_PASSED`, `BRANCH_NOT_ASSIGNED`, `UNKNOWN_BRANCH`, `RANGE_TOO_LONG`, `HALF_REQUIRED`, `TIMES_REQUIRED`, `NOT_AN_IMAGE` |
| 403 | No permission; `ASK_ADMIN` when the clinic rules do not allow it |
| 404 | Does not exist, or is not yours to see |
| 409 | `ALREADY_DOCTOR`, `REGISTRATION_TAKEN`, `BRANCH_IN_SCHEDULE`, `LEAVE_OVERLAP`, `LEAVE_CLOSED`, `ALREADY_DECIDED`, `HOLIDAY_EXISTS`, `NO_SCHEDULE`, `SLOT_TAKEN` |
| 413 | Picture too large |
| 429 | More than 300 scheduling requests per minute and person |
