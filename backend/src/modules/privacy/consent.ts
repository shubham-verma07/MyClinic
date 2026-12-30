import type { Tx } from '../../database/db.service.js';
import type { ConsentPurpose, ConsentAction } from '../../generated/prisma/enums.js';

/** Target patient plus any duplicate records merged into it. */
export async function consentScopeIds(tx: Tx, tenantId: string, patientId: string): Promise<string[]> {
  const merged = await tx.patient.findMany({
    where: { tenantId, mergedIntoId: patientId },
    select: { id: true },
  });
  return [patientId, ...merged.map((m) => m.id)];
}

/** Newest first; on equal timestamps, WITHDRAWN wins over GRANTED so a merged withdrawal is never lost. */
export function compareConsentNewestFirst(
  a: { createdAt: Date; action: ConsentAction; id: string },
  b: { createdAt: Date; action: ConsentAction; id: string },
): number {
  const dt = b.createdAt.getTime() - a.createdAt.getTime();
  if (dt !== 0) return dt;
  if (a.action !== b.action) return a.action === 'WITHDRAWN' ? -1 : 1;
  return b.id.localeCompare(a.id);
}

/**
 * Current state per purpose across the patient and any merged duplicates.
 * A purpose without any record was never consented to.
 * Check `isConsented` before each reminder, not when it is scheduled, so that a
 * withdrawal takes effect at once.
 */
export async function currentConsents(tx: Tx, tenantId: string, patientId: string) {
  const patientIds = await consentScopeIds(tx, tenantId, patientId);
  const rows = await tx.consentRecord.findMany({
    where: { tenantId, patientId: { in: patientIds } },
    select: { id: true, purpose: true, action: true, noticeId: true, method: true, givenBy: true, createdAt: true },
  });
  const latest = new Map<ConsentPurpose, (typeof rows)[number]>();
  for (const row of rows) {
    const prev = latest.get(row.purpose);
    if (!prev || compareConsentNewestFirst(row, prev) < 0) latest.set(row.purpose, row);
  }
  return [...latest.values()]
    .sort((a, b) => a.purpose.localeCompare(b.purpose))
    .map((r) => ({
      purpose: r.purpose, action: r.action, noticeId: r.noticeId, method: r.method, givenBy: r.givenBy, createdAt: r.createdAt,
    }));
}

export type ConsentState =
  | 'GRANTED'
  | 'OPTED_OUT'
  | 'WITHDRAWN'
  | 'PRIVACY_NOTICE_MISSING'
  | 'NOT_GRANTED';

export interface ConsentStateResult {
  state: ConsentState;
  hasPublishedNotice: boolean;
  suppressedReason: string | null;
}

export async function isConsented(tx: Tx, tenantId: string, patientId: string, purpose: ConsentPurpose): Promise<boolean> {
  const active = await tx.patient.findFirst({
    where: { tenantId, id: patientId, erasedAt: null },
    select: { id: true },
  });
  if (!active) return false;
  const patientIds = await consentScopeIds(tx, tenantId, patientId);
  const rows = await tx.consentRecord.findMany({
    where: { tenantId, patientId: { in: patientIds }, purpose },
    select: { id: true, action: true, createdAt: true },
  });
  if (rows.length === 0) return false;
  rows.sort(compareConsentNewestFirst);
  return rows[0].action === ('GRANTED' satisfies ConsentAction);
}

/**
 * Distinguishes explicit opt-out/withdrawal from missing consent or missing clinic privacy notice,
 * without ever granting or bypassing consent.
 */
export async function getConsentState(
  tx: Tx,
  tenantId: string,
  patientId: string | null,
  purpose: ConsentPurpose,
  opts?: { phoneIndex?: string },
): Promise<ConsentStateResult> {
  const [notice, suppressed] = await Promise.all([
    tx.privacyNotice.findFirst({
      where: { tenantId },
      select: { id: true },
    }),
    opts?.phoneIndex
      ? tx.notificationSuppression.findUnique({
          where: { tenantId_channel_addressIndex: { tenantId, channel: 'WHATSAPP', addressIndex: opts.phoneIndex } },
          select: { reason: true },
        })
      : Promise.resolve(null),
  ]);
  const hasPublishedNotice = Boolean(notice);
  if (suppressed) {
    return { state: 'OPTED_OUT', hasPublishedNotice, suppressedReason: suppressed.reason };
  }
  if (!patientId) {
    return {
      state: hasPublishedNotice ? 'NOT_GRANTED' : 'PRIVACY_NOTICE_MISSING',
      hasPublishedNotice,
      suppressedReason: null,
    };
  }
  const active = await tx.patient.findFirst({
    where: { tenantId, id: patientId, erasedAt: null },
    select: { id: true },
  });
  if (!active) {
    return { state: 'WITHDRAWN', hasPublishedNotice, suppressedReason: null };
  }
  const patientIds = await consentScopeIds(tx, tenantId, patientId);
  const rows = await tx.consentRecord.findMany({
    where: { tenantId, patientId: { in: patientIds }, purpose },
    select: { id: true, action: true, createdAt: true },
  });
  if (rows.length === 0) {
    return {
      state: hasPublishedNotice ? 'NOT_GRANTED' : 'PRIVACY_NOTICE_MISSING',
      hasPublishedNotice,
      suppressedReason: null,
    };
  }
  rows.sort(compareConsentNewestFirst);
  return {
    state: rows[0].action === ('GRANTED' satisfies ConsentAction) ? 'GRANTED' : 'WITHDRAWN',
    hasPublishedNotice,
    suppressedReason: null,
  };
}
