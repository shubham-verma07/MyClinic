-- Safe additive migration: configurable cancellation reason policy and doctor-change tracking on reschedules.
-- Zero destructive changes; all tables already enforce FORCE ROW LEVEL SECURITY.

ALTER TABLE "scheduling_settings"
  ADD COLUMN "require_cancel_reason" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "appointment_reschedule_requests"
  ADD COLUMN "previous_doctor_profile_id" UUID,
  ADD COLUMN "proposed_doctor_profile_id" UUID;

ALTER TABLE "appointment_reschedule_requests"
  ADD CONSTRAINT "appointment_reschedule_requests_prev_doc_fkey"
    FOREIGN KEY ("tenant_id", "previous_doctor_profile_id")
    REFERENCES "doctor_profiles"("tenant_id", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "appointment_reschedule_requests_prop_doc_fkey"
    FOREIGN KEY ("tenant_id", "proposed_doctor_profile_id")
    REFERENCES "doctor_profiles"("tenant_id", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
