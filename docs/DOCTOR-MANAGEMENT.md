# Doctor management

A doctor is a staff member with the `DOCTOR` role plus one row in `doctor_profiles`. There is no second
person record: name, phone, branches and access belong to the membership, so the Staff page and the
Doctors page change the same data through `StaffService`.

## Adding a doctor

`POST /doctors` takes one of two forms:

- `email` and `displayName`: invites the person. If the address already has an account, for example at
  another clinic, that account is linked.
- `membershipId`: somebody on the staff list also becomes a doctor and keeps the other roles.

At least one branch is required. Consultation length (5 to 240 minutes, default 15), the free time after each
appointment (`bufferMinutes`, 0 to 120) and the optional start interval (`slotIntervalMinutes`) are set per
doctor. An interval shorter than consultation plus buffer is refused, because slots would overlap.

## Active, access and availability

| Field | Meaning |
|---|---|
| `isActive` | Takes appointments. Changed with `/activate` and `/deactivate`. |
| `access` | Can sign in (`INVITED`, `ACTIVE`, `DISABLED`). Changed on the Staff page. |
| `availability` | Calculated for this moment: `AVAILABLE`, `BREAK`, `OFF`, `LEAVE`, `HOLIDAY`, `INACTIVE`. |

A deactivated doctor can still sign in. A doctor whose access was removed, or who lost the role, gets no
appointments either. Existing appointments stay and appear under schedule conflicts.

## Registration numbers

Unique within a clinic, ignoring case, unless the clinic allows duplicates in the scheduling rules. The check
runs under a lock, so two parallel requests cannot both win. Other clinics are never consulted or mentioned.

## Picture

The browser crops to a 256-pixel square and re-encodes it, which also drops location data. The server takes raw
JPEG, PNG or WebP up to 300 KB and decides the type from the content, not from the header. Pictures live in
`doctor_photos` in PostgreSQL, so they are covered by RLS and by the existing backup.

## Who sees whom

| Role | Doctors | Changes |
|---|---|---|
| Clinic Admin | All | Everything |
| Receptionist | Those at their own branches; all, if they have no branch | None, unless "May change doctors' hours" is set for that person |
| Doctor | Themselves | Hours and leave, as the clinic rules allow |
| Super Admin | None | None |

A doctor outside this range answers 404, as if they did not exist.
