import type { Tx } from '../../database/db.service.js';
import type { ConsentPurpose, ConsentAction } from '../../generated/prisma/enums.js';

/**
 * Current state per purpose. A purpose without any record was never consented to.
 * Phase 2: check `isConsented` before each reminder, not when it is scheduled, so that a
 * withdrawal takes effect at once.
 */
export async function currentConsents(tx: Tx, tenantId: string, patientId: string) {
  return tx.consentRecord.findMany({
    where: { tenantId, patientId },
    distinct: ['purpose'], orderBy: [{ purpose: 'asc' }, { createdAt: 'desc' }, { id: 'desc' }],
    select: { purpose: true, action: true, noticeId: true, method: true, givenBy: true, createdAt: true },
  });
}

export async function isConsented(tx: Tx, tenantId: string, patientId: string, purpose: ConsentPurpose): Promise<boolean> {
  const last = await tx.consentRecord.findFirst({
    where: { tenantId, patientId, purpose, patient: { erasedAt: null } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { action: true },
  });
  return last?.action === ('GRANTED' satisfies ConsentAction);
}
