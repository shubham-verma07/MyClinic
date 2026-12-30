-- Safe additive migration: family member relationship metadata and active-appointment duplicate index.
-- Zero destructive changes; all tables enforce FORCE ROW LEVEL SECURITY.

ALTER TABLE "patients"
  ADD COLUMN "family_relationship" VARCHAR(24),
  ADD COLUMN "contact_owner_patient_id" UUID;

ALTER TABLE "patients"
  ADD CONSTRAINT "patients_family_relationship_check"
    CHECK (
      "family_relationship" IS NULL
      OR "family_relationship" IN ('SELF', 'FATHER', 'MOTHER', 'SPOUSE', 'CHILD', 'OTHER')
    ),
  ADD CONSTRAINT "patients_no_self_contact_owner"
    CHECK ("contact_owner_patient_id" IS NULL OR "contact_owner_patient_id" <> "id"),
  ADD CONSTRAINT "patients_tenant_id_contact_owner_patient_id_fkey"
    FOREIGN KEY ("tenant_id", "contact_owner_patient_id")
    REFERENCES "patients"("tenant_id", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "patients_tenant_id_contact_owner_patient_id_idx"
  ON "patients"("tenant_id", "contact_owner_patient_id");

CREATE INDEX "appointments_tenant_id_patient_id_status_ends_at_idx"
  ON "appointments"("tenant_id", "patient_id", "status", "ends_at");
