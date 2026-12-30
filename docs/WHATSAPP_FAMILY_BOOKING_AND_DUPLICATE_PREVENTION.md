# WhatsApp Family Member Booking, Patient Suggestions & Duplicate Prevention

Date: 2026-12-30  
Branch: `feature/docdin-frontend-transformation`

## 1. Root Cause & Previous Behavior

Before this change:
1. **One phone = one implicit patient**: `WhatsappBookingService` always called `PatientsService.findOrCreateFromWhatsapp()`, returning the most recent patient sharing `phone_index`. A single WhatsApp account holder (e.g., Shubham Verma) could not book separate appointments for Father, Mother, Spouse, or Child without attaching every appointment to one profile.
2. **No registered-patient selection**: Starting `"Book Appointment"` jumped straight to branch selection without asking who the booking was for.
3. **No duplicate active appointment guard per patient**: `appointments_no_overlap` prevented two bookings in the *same doctor slot*, but nothing stopped the same patient from booking multiple active upcoming appointments (`PENDING_APPROVAL`, `CONFIRMED`, `RESCHEDULE_REQUESTED`) across different times or dates (as seen for `SUNRISEFAM-20261230-000003` and `SUNRISEFAM-20261231-000003`).
4. **Cancel-and-rebook idempotency replay bug (caught by integration test)**: `wa-book` idempotency keys did not include a per-attempt nonce (`bookingAttemptId`), so cancelling an appointment and immediately rebooking the exact same slot replayed the old booking response instead of creating a new appointment.

### Screenshot 4 Note (`Approvals`: `SUNRISEFAM-20261230-000003`)
`SUNRISEFAM-20261230-000002` (`12:30–12:45 pm`, `COMPLETED`) and `SUNRISEFAM-20261230-000003` (`12:45–1:00 pm`, `PENDING_APPROVAL`) were adjacent bookings for the same patient while `SUNRISEFAM-20261231-000003` (`31 Dec, 10:15 am`, `CONFIRMED`) was also active. Approval conflict rejection came from DocDin's existing slot/buffer/hold overlap guard on `12:45–1:00 pm`.

## 2. Database & API Changes

### Additive Migration (`20270107000000_family_member_booking_and_relationship`)
Applied cleanly to live `clinic` DB (`FORCE ROW LEVEL SECURITY` preserved; zero destructive changes):
- `patients.family_relationship VARCHAR(24)` with CHECK (`SELF`, `FATHER`, `MOTHER`, `SPOUSE`, `CHILD`, `OTHER` or `NULL`).
- `patients.contact_owner_patient_id UUID` with self-exclusion CHECK and composite FK `(tenant_id, contact_owner_patient_id) REFERENCES patients(tenant_id, id) ON DELETE RESTRICT`.
- Indexes: `patients(tenant_id, contact_owner_patient_id)` and `appointments(tenant_id, patient_id, status, ends_at)`.

### API Additions & Updates
- **`CreatePatientDto` / `UpdatePatientDto`**: Accept optional `familyRelationship`.
- **`GET /api/v1/clinic/patients/:id`**: Returns `familyRelationship`, `contactOwnerPatientId`, and `sharedPhonePatients` (other active, non-erased, non-merged patients sharing `phone_index` — no plaintext phones).
- **`GET /api/v1/appointments` & `GET /api/v1/appointments/:id`**: Include `patient.familyRelationship`, `patient.isVerified`, and `activeDuplicateCount` (count of *other* active upcoming/in-progress appointments for the same patient).
- **`POST /api/v1/appointments/:id/reassign-patient`** (`appointment:manage`, branch-scoped): Safely reassigns an appointment to another active patient in the same tenant, checks duplicate active appointments unless `allowDuplicateActive: true`, writes `appointment_status_logs`, `audit_logs` (`appointment.patient_reassigned`), and `patient_access_logs` (IDs only, no PII).
- **`AppointmentsService.createExternalBooking()`**: Locks `clinic` (`FOR SHARE`) → `patient` (`lockTenantPatient`) → `doctor` (`lockDoctor`), verifies slot availability first (preserving `SLOT_TAKEN`), then atomically enforces per-patient duplicate blocking (`DUPLICATE_ACTIVE_APPOINTMENT` with `existingAppointment`).

## 3. Patient Matching, Privacy & Family-Member Flow

1. **Encrypted blind-index lookup only**: Uses existing `AES-256-GCM` `phone_encrypted` and HMAC-SHA256 `phone_index`. Plaintext phone numbers are never logged. WhatsApp `pushName` never overwrites registered patient names. Family members are never merged automatically.
2. **Existing patient name suggestions (strictly gated on verification)**:
   - **Brand-new phone (`0` records)**: Proceeds directly to branch → doctor → date → slot → name → confirm (creates `SELF` record).
   - **Verified phone (`≥1` record with `isVerified = true`)**: Displays `SELECT_PATIENT` with minimal `{ fullName — Relationship }` rows for verified records only + `Book for a new family member` (zero appointment details exposed).
   - **Unverified phone (`isVerified = false` only)**: Never discloses registered patient names; displays `SELECT_BOOKING_TARGET` (`अपने लिए` / `परिवार के सदस्य के लिए` or English equivalents).
3. **Family member creation & same-name disambiguation**:
   - Collects full name (`FAMILY_NAME`) and relationship (`FAMILY_RELATIONSHIP`: `Father`, `Mother`, `Spouse`, `Child`, `Other`).
   - Exact normalized-name collisions (`findMatchingPatientsByPhoneAndName`):
     - `0` matches → creates a separate patient record linked to the shared blind-indexed phone.
     - `1` verified match with compatible relationship → reuses that exact `patient_id`.
     - `≥2` matches or unverified/conflicting relationship → enters `FAMILY_DISAMBIGUATE` asking for `YYYY-MM-DD` (or `DD-MM-YYYY`) DOB. Distinct DOB registers a separate record; ambiguous/non-DOB input hands over to reception.
4. **Per-patient duplicate prevention (`DUPLICATE_WARNING`)**:
   - Checked both immediately after patient selection/match and atomically inside `createExternalBooking()` under `pg_advisory_xact_lock`.
   - Active statuses: `PENDING_APPROVAL`, `CONFIRMED`, `RESCHEDULE_REQUESTED` with `endsAt > now`.
   - Blocked for the **same patient** on both same date and different date.
   - Allowed for a **different family member** on the same WhatsApp number (same date or different date, if a slot is open).
   - Terminal statuses (`COMPLETED`, `CANCELLED`, `REJECTED`, `NO_SHOW`, `EXPIRED`) allow rebooking; rescheduling updates the existing appointment in place.
   - Privacy guard: appointment details (`Doctor`, `Date`, `Time`, `Status`) are shown only when the patient is verified (or solo on an unverified phone). Shared unverified phones hide appointment details and route to reception verification.
   - Reception contact uses only real configured `clinic.phone` / active `branch.phone` values; adds `https://wa.me/<digits>` only when phone matches `/^\+[1-9]\d{7,14}$/`.
   - Fresh `bookingAttemptId` nonce generated in `startBooking()` prevents stale idempotency replay when rebooking the exact same slot after cancellation while keeping double-taps on the same confirmation prompt idempotent.

## 4. Dashboard Integration

- **Patient form ([patient-form.tsx](file:///home/essence/Documents/clinic_automation/frontend/src/components/patient-form.tsx))**: Optional `Relationship to contact owner` selector.
- **Patient 360 ([patient.tsx](file:///home/essence/Documents/clinic_automation/frontend/src/pages/clinic/patient.tsx))**: Shows `Relationship` and **Family members sharing this contact number** panel linking to separate profiles (with explicit guidance not to merge family members).
- **Appointments list & detail ([appointments.tsx](file:///home/essence/Documents/clinic_automation/frontend/src/pages/clinic/appointments.tsx), [appointment.tsx](file:///home/essence/Documents/clinic_automation/frontend/src/pages/clinic/appointment.tsx))**: Shows relationship badges, `Possible duplicate` warning chips/banners when `activeDuplicateCount > 0`, and a **Change patient** dialog (`POST /appointments/:id/reassign-patient`) for authorized `appointment:manage` staff.

## 5. Verification Results

- **Migration**: `20270107000000_family_member_booking_and_relationship` applied cleanly (`migrate-1` exited 0).
- **Frontend**: `tsc -b` 0 errors, `oxlint` 0 errors (32 pre-existing warnings), **9/9 unit files (55/55 tests)** passed, Vite production build clean (`1.11s`).
- **Backend**: `tsc --noEmit` 0 errors, `oxlint src test` 0 warnings/0 errors (193 files), **14/14 unit files (149/149 tests)** passed, `nest build` clean.
- **Backend integration**:
  - First 10-file batch passed 7/10 files (`access-control.spec.ts`, `openwa.spec.ts`, `whatsapp.spec.ts`, `patients-phase3.spec.ts`, `appointments-booking.spec.ts`, `appointments-workflow.spec.ts`, `rls.spec.ts` — 113/116 tests passed) and caught the cancel-and-rebook idempotency replay bug (`bookingAttemptId` fix), one stale copy expectation (`patient-whatsapp-crm.spec.ts`), and the new patient-selection prompt (`whatsapp-automation-bilingual.spec.ts`).
  - Re-run after fixes: `test/whatsapp-family-booking.spec.ts` (1/1), `test/patient-whatsapp-crm.spec.ts` (2/2), `test/whatsapp-automation-bilingual.spec.ts` (3/3) — **3/3 files, 6/6 tests passed**.
- **Local Docker stack (`http://127.0.0.1:8080`)**: Rebuilt `clinic-backend` (via `migrate`) and `clinic-frontend`, redeployed `backend`, workers, and `frontend`; 12/12 containers healthy; verified `DUPLICATE_ACTIVE_APPOINTMENT` (`2`) and `bookingAttemptId` (`3`) inside `clinic-backend-1:/app/dist`; `/api/v1/health/ready` returned `{"status":"ok","database":"up","redis":"up"}`.
- **Live WhatsApp delivery**: Not executed by the agent (verified against in-process/mocked services with synthetic patient data so no unsolicited messages were sent to real phones).
