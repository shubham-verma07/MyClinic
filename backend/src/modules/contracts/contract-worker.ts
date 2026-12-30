import type { DbService } from '../../database/db.service.js';

export interface ContractWorkerResult {
  markedExpiringSoon: number;
  markedExpired: number;
  remindersLogged: number;
  expiredQuotations: number;
  licensesMarkedExpiringSoon: number;
  licensesMarkedExpired: number;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const REMINDER_DAYS = [60, 30, 7] as const;

function utcDateOnly(now: Date): Date {
  return new Date(`${now.toISOString().slice(0, 10)}T00:00:00.000Z`);
}

function daysBetweenUtc(from: Date, to: Date): number {
  return Math.floor((to.getTime() - from.getTime()) / MS_PER_DAY);
}

/**
 * Periodic contract & license expiry monitoring worker.
 *
 * CRITICAL BUSINESS RULE:
 * This worker ONLY updates informational validity statuses (`EXPIRING_SOON`, `EXPIRED`)
 * and records deduplicated renewal reminder events (`60/30/7` days before expiry).
 * It NEVER automatically suspends or terminates a clinic or license, and NEVER
 * initiates automatic renewals or payment collections.
 */
export async function runContractWorkerTick(db: DbService, now = new Date()): Promise<ContractWorkerResult> {
  const today = utcDateOnly(now);
  const result: ContractWorkerResult = {
    markedExpiringSoon: 0,
    markedExpired: 0,
    remindersLogged: 0,
    expiredQuotations: 0,
    licensesMarkedExpiringSoon: 0,
    licensesMarkedExpired: 0,
  };

  await db.platform('00000000-0000-0000-0000-000000000000', async (tx) => {
    const activeContracts = await tx.clinicContract.findMany({
      where: { status: { in: ['ACTIVE', 'EXPIRING_SOON', 'RENEWAL_PENDING'] } },
      select: { id: true, tenantId: true, contractNumber: true, status: true, endDate: true },
    });

    for (const c of activeContracts) {
      const daysLeft = daysBetweenUtc(today, c.endDate);

      if (daysLeft < 0 && c.status !== 'EXPIRED') {
        await tx.clinicContract.update({ where: { id: c.id }, data: { status: 'EXPIRED' } });
        await tx.contractHistory.create({
          data: {
            tenantId: c.tenantId,
            contractId: c.id,
            fromStatus: c.status,
            toStatus: 'EXPIRED',
            action: 'EXPIRY_MONITOR_EXPIRED',
            actorName: 'contract-worker',
            reason: 'Contract end date passed. Clinic remains active until manual Super Admin suspension.',
          },
        });
        result.markedExpired += 1;
      } else if (daysLeft >= 0 && daysLeft <= 60 && c.status === 'ACTIVE') {
        await tx.clinicContract.update({ where: { id: c.id }, data: { status: 'EXPIRING_SOON' } });
        await tx.contractHistory.create({
          data: {
            tenantId: c.tenantId,
            contractId: c.id,
            fromStatus: 'ACTIVE',
            toStatus: 'EXPIRING_SOON',
            action: 'EXPIRY_MONITOR_EXPIRING_SOON',
            actorName: 'contract-worker',
            reason: `${daysLeft} day(s) remaining before contract end date.`,
          },
        });
        result.markedExpiringSoon += 1;
      }

      // Deduplicated renewal reminders at 60 / 30 / 7 days prior to expiry.
      for (const threshold of REMINDER_DAYS) {
        if (daysLeft >= 0 && daysLeft <= threshold) {
          const dedupeKey = `renewal-reminder:${c.id}:${threshold}d`;
          const inserted = await tx.contractHistory.createMany({
            data: [{
              tenantId: c.tenantId,
              contractId: c.id,
              fromStatus: c.status,
              toStatus: daysLeft < 0 ? 'EXPIRED' : (c.status === 'ACTIVE' && daysLeft <= 60 ? 'EXPIRING_SOON' : c.status),
              action: `RENEWAL_REMINDER_${threshold}D`,
              dedupeKey,
              actorName: 'contract-worker',
              reason: `Automated renewal reminder (${threshold}-day window, ${daysLeft} day(s) remaining).`,
            }],
            skipDuplicates: true,
          });
          result.remindersLogged += inserted.count;
        }
      }
    }

    // Expire overdue un-converted quotations.
    const overdueQuotes = await tx.contractQuotation.updateMany({
      where: {
        status: { in: ['DRAFT', 'SENT', 'ACCEPTED'] },
        validUntil: { lt: today },
      },
      data: { status: 'EXPIRED' },
    });
    result.expiredQuotations = overdueQuotes.count;

    // Informational license expiry status updates — NEVER sets SUSPENDED!
    const licenses = await tx.clinicLicense.findMany({
      where: { status: { in: ['ACTIVE', 'EXPIRING_SOON'] } },
      select: { id: true, tenantId: true, status: true, validUntil: true },
    });

    for (const lic of licenses) {
      const daysLeft = daysBetweenUtc(today, lic.validUntil);
      if (daysLeft < 0) {
        await tx.clinicLicense.update({ where: { id: lic.id }, data: { status: 'EXPIRED' } });
        await tx.licenseHistory.create({
          data: {
            tenantId: lic.tenantId,
            licenseId: lic.id,
            fromStatus: lic.status,
            toStatus: 'EXPIRED',
            action: 'EXPIRY_MONITOR_EXPIRED',
            actorName: 'contract-worker',
            reason: 'License validity date passed. Manual Super Admin action required for any suspension.',
          },
        });
        result.licensesMarkedExpired += 1;
      } else if (daysLeft <= 60 && lic.status === 'ACTIVE') {
        await tx.clinicLicense.update({ where: { id: lic.id }, data: { status: 'EXPIRING_SOON' } });
        await tx.licenseHistory.create({
          data: {
            tenantId: lic.tenantId,
            licenseId: lic.id,
            fromStatus: 'ACTIVE',
            toStatus: 'EXPIRING_SOON',
            action: 'EXPIRY_MONITOR_EXPIRING_SOON',
            actorName: 'contract-worker',
            reason: `${daysLeft} day(s) remaining before license validity date.`,
          },
        });
        result.licensesMarkedExpiringSoon += 1;
      }
    }
  });

  return result;
}
