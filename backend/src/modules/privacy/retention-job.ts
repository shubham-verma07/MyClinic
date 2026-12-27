import type { DbService } from '../../database/db.service.js';
import type { AuditService } from '../audit/audit.service.js';
import { eraseIdentity, expiredPatients, retentionOf } from './retention.js';

const BATCH = 100;
const SIGN_IN_DATA_DAYS = 90;

/** Erases patients of clinics that turned automatic erasure on, and removes old sign-in data. */
export async function runRetention(db: DbService, audit: AuditService): Promise<{ erased: number; sessions: number; tokens: number }> {
  let erased = 0;
  const clinics = await db.platform('', (tx) => tx.clinic.findMany({ select: { id: true } }));
  for (const { id: tenantId } of clinics) {
    for (;;) {
      const done = await db.tenant({ tenantId, userId: '' }, async (tx) => {
        const { patientDays, autoErase } = await retentionOf(tx, tenantId);
        if (!autoErase) return 0;
        const patients = await expiredPatients(tx, tenantId, patientDays, BATCH);
        for (const { id } of patients) {
          await eraseIdentity(tx, tenantId, id);
          await tx.patientAccessLog.createMany({ data: { tenantId, patientId: id, action: 'ERASE' } });
          await tx.erasureRequest.updateMany({
            where: { tenantId, patientId: id, status: 'REQUESTED' },
            data: { status: 'COMPLETED', reason: 'Retention period ended', decidedAt: new Date() },
          });
          await audit.record(tx, null, { action: 'patient.erased', entityType: 'patient', entityId: id, tenantId, metadata: { automatic: true } });
        }
        return patients.length;
      });
      erased += done;
      if (done < BATCH) break;
    }
  }
  const before = new Date(Date.now() - SIGN_IN_DATA_DAYS * 86_400_000);
  return db.auth(async (tx) => ({
    erased,
    sessions: (await tx.session.deleteMany({ where: { OR: [{ expiresAt: { lt: before } }, { revokedAt: { lt: before } }] } })).count,
    tokens: (await tx.actionToken.deleteMany({ where: { expiresAt: { lt: before } } })).count,
  }));
}
