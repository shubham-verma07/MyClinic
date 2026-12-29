import type { Tx } from '../../database/db.service.js';

/** 3 years, used until a clinic chooses its own period. Have it confirmed by a lawyer (docs/PATIENT-PRIVACY.md). */
export const DEFAULT_RETENTION_DAYS = 1095;

export async function retentionOf(tx: Tx, tenantId: string): Promise<{ patientDays: number; autoErase: boolean }> {
  const policy = await tx.retentionPolicy.findUnique({ where: { tenantId }, select: { patientDays: true, autoErase: true } });
  return policy ?? { patientDays: DEFAULT_RETENTION_DAYS, autoErase: false };
}

/** Counts from the last appointment, or from registration if there was none. */
export async function lastActivity(tx: Tx, tenantId: string, patientId: string): Promise<Date> {
  const [row] = await tx.$queryRaw<{ at: Date }[]>`
    SELECT greatest(p.created_at, (SELECT max(a.ends_at) FROM appointments a WHERE a.tenant_id = p.tenant_id AND a.patient_id = p.id)) AS at
    FROM patients p WHERE p.tenant_id = ${tenantId}::uuid AND p.id = ${patientId}::uuid`;
  return row.at;
}

/** Patients whose retention period has ended. Merged source rows are skipped so their consent proofs remain tied to the target. */
export function expiredPatients(tx: Tx, tenantId: string, patientDays: number, limit: number): Promise<{ id: string }[]> {
  return tx.$queryRaw`
    SELECT p.id FROM patients p
    WHERE p.tenant_id = ${tenantId}::uuid AND p.erased_at IS NULL AND p.merged_into_id IS NULL
      AND p.created_at < now() - make_interval(days => ${patientDays}::int)
      AND NOT EXISTS (SELECT 1 FROM appointments a WHERE a.tenant_id = p.tenant_id AND a.patient_id = p.id
        AND a.ends_at >= now() - make_interval(days => ${patientDays}::int))
    ORDER BY p.id LIMIT ${limit} FOR UPDATE OF p SKIP LOCKED`;
}

/**
 * Removes what identifies the person. The row stays without identity, because appointments
 * and the proof of consent refer to it.
 */
export async function eraseIdentity(tx: Tx, tenantId: string, patientId: string): Promise<void> {
  await tx.patient.update({
    where: { id: patientId, tenantId },
    data: {
      fullName: 'Erased patient',
      phoneEncrypted: null,
      phoneIndex: null,
      phoneLast4: null,
      email: null,
      dateOfBirth: null,
      gender: null,
      addressLine: null,
      city: null,
      state: null,
      postalCode: null,
      isVerified: false,
      verifiedAt: null,
      verifiedBy: null,
      internalNotes: null,
      erasedAt: new Date(),
    },
  });
  await tx.consentRecord.updateMany({ where: { tenantId, patientId, guardianName: { not: null } }, data: { guardianName: null } });
  await tx.whatsappMessage.updateMany({
    where: { tenantId, patientId, bodyEncrypted: { not: null } },
    data: { bodyEncrypted: null },
  });
  await tx.whatsappConversation.updateMany({
    where: { tenantId, patientId },
    data: { phoneEncrypted: null, phoneLast4: null, data: {}, lastMessagePreview: null },
  });
}
