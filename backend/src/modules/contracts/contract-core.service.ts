import { createHash, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Actor, ClinicContext } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import { DbService, type Tx } from '../../database/db.service.js';
import type { ContractDocKind, ContractStatus, QuotationStatus } from '../../generated/prisma/enums.js';
import {
  CONTRACT_TRANSITIONS,
  QUOTATION_TRANSITIONS,
  calculateContractBalance,
  calculateGstPaise,
  computeEndDateIso,
  formatDocNumber,
  paiseToJson,
  sumLineItemsPaise,
} from './contract-math.js';
import { ContractPdfService } from './contract-pdf.service.js';

export const CONTRACT_DOC_MAX_BYTES = 5 * 1024 * 1024;
export function detectAllowedMime(buf: Buffer, _declaredMime?: string): string | null {
  if (buf.length < 4 || buf.length > CONTRACT_DOC_MAX_BYTES) return null;
  if (buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46) return 'application/pdf';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (
    buf.length >= 12
    && buf.subarray(0, 4).toString('ascii') === 'RIFF'
    && buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

export async function nextContractDocNumber(tx: Tx, prefix: 'MC-CON' | 'MC-QTN' | 'MC-INV' | 'MC-RCP' | 'MC-CRN' | 'MC-LIC', year: number): Promise<string> {
  const seqKey = `${prefix}-${year}`;
  const [row] = await tx.$queryRaw<{ last_value: number }[]>`
    INSERT INTO contract_sequences (seq_key, last_value)
    VALUES (${seqKey}, 1)
    ON CONFLICT (seq_key)
    DO UPDATE SET last_value = contract_sequences.last_value + 1
    RETURNING last_value
  `;
  return formatDocNumber(prefix, year, row.last_value);
}

export async function computeBalanceTx(tx: Tx, tenantId: string, contractId: string, finalPayablePaise: bigint) {
  const [verifiedPayments, refunds, creditNotes] = await Promise.all([
    tx.payment.aggregate({
      where: { tenantId, contractId, status: { in: ['VERIFIED', 'PARTIALLY_REFUNDED', 'REFUNDED'] } },
      _sum: { amountPaise: true },
    }),
    tx.refund.aggregate({
      where: { tenantId, contractId, status: 'PROCESSED' },
      _sum: { amountPaise: true },
    }),
    tx.creditNote.aggregate({
      where: { tenantId, contractId },
      _sum: { amountPaise: true },
    }),
  ]);
  return calculateContractBalance({
    finalPayablePaise,
    verifiedPaidPaise: verifiedPayments._sum.amountPaise ?? 0n,
    refundedPaise: refunds._sum.amountPaise ?? 0n,
    creditNotesPaise: creditNotes._sum.amountPaise ?? 0n,
  });
}

export function serializeContract<T extends {
  subtotalPaise: bigint; discountPaise: bigint; taxablePaise: bigint;
  cgstPaise: bigint; sgstPaise: bigint; igstPaise: bigint;
  taxAmountPaise: bigint; finalPayablePaise: bigint;
  startDate: Date; endDate: Date;
}>(row: T) {
  return {
    ...row,
    startDate: row.startDate.toISOString().slice(0, 10),
    endDate: row.endDate.toISOString().slice(0, 10),
    subtotalPaise: paiseToJson(row.subtotalPaise),
    discountPaise: paiseToJson(row.discountPaise),
    taxablePaise: paiseToJson(row.taxablePaise),
    cgstPaise: paiseToJson(row.cgstPaise),
    sgstPaise: paiseToJson(row.sgstPaise),
    igstPaise: paiseToJson(row.igstPaise),
    taxAmountPaise: paiseToJson(row.taxAmountPaise),
    finalPayablePaise: paiseToJson(row.finalPayablePaise),
  };
}

@Injectable()
export class ContractCoreService {
  constructor(
    private readonly db: DbService,
    private readonly pdf: ContractPdfService,
  ) {}

  private async getSellerTaxDefaultsTx(tx: Tx) {
    const [tax, seller] = await Promise.all([
      tx.taxConfiguration.findFirst({ where: { isDefault: true, isActive: true } }),
      tx.billingProfile.findFirst({ where: { ownerClinicId: null } }),
    ]);
    return {
      gstEnabled: tax?.gstEnabled ?? false,
      rateBps: tax?.rateBps ?? 0,
      sellerStateCode: seller?.stateCode ?? tax?.sellerStateCode ?? '27',
      sellerName: seller?.legalBusinessName ?? 'MyClinic / DocDin Platform',
      sellerGstin: seller?.gstin ?? null,
      hsnSacCode: tax?.hsnSacCode ?? null,
    };
  }

  async logContractAuditTx(
    tx: Tx,
    tenantId: string,
    contractId: string | null,
    action: string,
    actor: Actor | null,
    actorRole: 'SUPER_ADMIN' | 'CLINIC_ADMIN' | 'SYSTEM',
    metadata: Record<string, string | number | boolean | null> = {},
  ) {
    await tx.contractAuditLog.create({
      data: {
        tenantId,
        contractId,
        action,
        actorId: actor?.userId ?? null,
        actorName: actor?.name ?? null,
        actorRole,
        metadata,
      },
    });
  }

  // --- Service Packages & Dynamic Pricing ---
  async listPackages(userId: string) {
    const rows = await this.db.platform(userId, (tx) =>
      tx.servicePackage.findMany({
        include: { features: true },
        orderBy: [{ isActive: 'desc' }, { baseAnnualFeePaise: 'asc' }],
      }),
    );
    return rows.map((p) => ({
      ...p,
      baseAnnualFeePaise: paiseToJson(p.baseAnnualFeePaise),
      whatsappAddonFeePaise: paiseToJson(p.whatsappAddonFeePaise),
      calendarAddonFeePaise: paiseToJson(p.calendarAddonFeePaise),
      features: p.features.map((f) => ({ ...f, addonPaise: paiseToJson(f.addonPaise) })),
    }));
  }

  async createPackage(actor: Actor, input: {
    code: string;
    name: string;
    description?: string;
    pricingTier?: string;
    baseAnnualFeePaise: number;
    includedDoctors?: number | null;
    includedBranches?: number | null;
    includedStaff?: number | null;
    includedAppointments?: number | null;
    includedMessages?: number | null;
    includedStorageMb?: number | null;
    whatsappAddonFeePaise?: number;
    calendarAddonFeePaise?: number;
    features?: { featureKey: string; featureLabel: string; isEnabled?: boolean; limitValue?: number | null; addonPaise?: number }[];
  }) {
    const created = await this.db.platform(actor.userId, (tx) =>
      tx.servicePackage.create({
        data: {
          code: input.code.trim().toUpperCase(),
          name: input.name.trim(),
          description: input.description?.trim() || null,
          pricingTier: input.pricingTier ?? 'STANDARD',
          baseAnnualFeePaise: BigInt(input.baseAnnualFeePaise),
          includedDoctors: input.includedDoctors ?? null,
          includedBranches: input.includedBranches ?? null,
          includedStaff: input.includedStaff ?? null,
          includedAppointments: input.includedAppointments ?? null,
          includedMessages: input.includedMessages ?? null,
          includedStorageMb: input.includedStorageMb ?? null,
          whatsappAddonFeePaise: BigInt(input.whatsappAddonFeePaise ?? 0),
          calendarAddonFeePaise: BigInt(input.calendarAddonFeePaise ?? 0),
          ...(input.features?.length
            ? {
                features: {
                  create: input.features.map((f) => ({
                    featureKey: f.featureKey.trim(),
                    featureLabel: f.featureLabel.trim(),
                    isEnabled: f.isEnabled ?? true,
                    limitValue: f.limitValue ?? null,
                    addonPaise: BigInt(f.addonPaise ?? 0),
                  })),
                },
              }
            : {}),
        },
        include: { features: true },
      }),
    );
    return {
      ...created,
      baseAnnualFeePaise: paiseToJson(created.baseAnnualFeePaise),
      whatsappAddonFeePaise: paiseToJson(created.whatsappAddonFeePaise),
      calendarAddonFeePaise: paiseToJson(created.calendarAddonFeePaise),
      features: created.features.map((f) => ({ ...f, addonPaise: paiseToJson(f.addonPaise) })),
    };
  }

  // --- Tax & Billing Profile Config ---
  async getTaxAndBilling(userId: string) {
    return this.db.platform(userId, async (tx) => {
      const [taxes, seller] = await Promise.all([
        tx.taxConfiguration.findMany({ orderBy: [{ isDefault: 'desc' }, { code: 'asc' }] }),
        tx.billingProfile.findFirst({ where: { ownerClinicId: null } }),
      ]);
      return { taxes, sellerProfile: seller };
    });
  }

  async upsertTaxConfig(actor: Actor, input: {
    code: string;
    name: string;
    gstEnabled: boolean;
    rateBps: number;
    sellerState: string;
    sellerStateCode: string;
    hsnSacCode?: string | null;
    isDefault?: boolean;
  }) {
    return this.db.platform(actor.userId, async (tx) => {
      if (input.isDefault) {
        await tx.taxConfiguration.updateMany({ where: { isDefault: true }, data: { isDefault: false } });
      }
      return tx.taxConfiguration.upsert({
        where: { code: input.code.trim().toUpperCase() },
        create: {
          code: input.code.trim().toUpperCase(),
          name: input.name.trim(),
          gstEnabled: input.gstEnabled,
          rateBps: input.rateBps,
          sellerState: input.sellerState.trim(),
          sellerStateCode: input.sellerStateCode.trim(),
          hsnSacCode: input.hsnSacCode?.trim() || null,
          isDefault: Boolean(input.isDefault),
        },
        update: {
          name: input.name.trim(),
          gstEnabled: input.gstEnabled,
          rateBps: input.rateBps,
          sellerState: input.sellerState.trim(),
          sellerStateCode: input.sellerStateCode.trim(),
          hsnSacCode: input.hsnSacCode?.trim() || null,
          ...(input.isDefault !== undefined ? { isDefault: input.isDefault } : {}),
        },
      });
    });
  }

  async upsertSellerProfile(actor: Actor, input: {
    legalBusinessName: string;
    gstin?: string | null;
    billingAddress: string;
    state: string;
    stateCode: string;
    email?: string | null;
    phone?: string | null;
    bankDetails?: string | null;
    invoicePrefix?: string;
  }) {
    return this.db.platform(actor.userId, async (tx) => {
      const existing = await tx.billingProfile.findFirst({ where: { ownerClinicId: null }, select: { id: true } });
      const data = {
        legalBusinessName: input.legalBusinessName.trim(),
        gstin: input.gstin?.trim() || null,
        billingAddress: input.billingAddress.trim(),
        state: input.state.trim(),
        stateCode: input.stateCode.trim(),
        email: input.email?.trim() || null,
        phone: input.phone?.trim() || null,
        bankDetails: input.bankDetails?.trim() || null,
        invoicePrefix: input.invoicePrefix?.trim().toUpperCase() || 'MC-INV',
      };
      return existing
        ? tx.billingProfile.update({ where: { id: existing.id }, data })
        : tx.billingProfile.create({ data: { ownerClinicId: null, ...data } });
    });
  }

  // --- Contracts CRUD & Lifecycle ---
  async createContract(actor: Actor, input: {
    tenantId: string;
    packageId?: string | null;
    quotationId?: string | null;
    previousContractId?: string | null;
    clinicLegalName: string;
    clinicAddress: string;
    clinicGstin?: string | null;
    placeOfSupplyState?: string;
    placeOfSupplyStateCode?: string;
    authorizedRepresentative: string;
    contactEmail: string;
    contactPhone: string;
    startDate: string;
    endDate?: string;
    durationMonths?: number;
    discountPaise?: number;
    taxRateBpsOverride?: number;
    gstEnabledOverride?: boolean;
    pricingType?: string;
    paymentTerms?: string | null;
    internalNotes?: string | null;
    items: { description: string; itemKind?: string; quantity: number; unitPricePaise: number }[];
  }) {
    return this.db.platform(actor.userId, async (tx) => {
      const clinic = await tx.clinic.findUnique({ where: { id: input.tenantId }, select: { id: true } });
      if (!clinic) throw AppError.notFound('Clinic');
      const pkg = input.packageId
        ? await tx.servicePackage.findUnique({ where: { id: input.packageId }, include: { features: true } })
        : null;
      if (input.packageId && !pkg) throw AppError.notFound('Service package');

      const durationMonths = input.durationMonths ?? 12;
      const endDateIso = input.endDate ?? computeEndDateIso(input.startDate, durationMonths);
      if (endDateIso < input.startDate) {
        throw AppError.badRequest('INVALID_CONTRACT_DATES', 'End date must be on or after start date.');
      }

      const defaults = await this.getSellerTaxDefaultsTx(tx);
      const lineItems = input.items.map((i) => ({
        description: i.description.trim(),
        itemKind: i.itemKind ?? 'BASE_SERVICE',
        quantity: i.quantity,
        unitPricePaise: BigInt(i.unitPricePaise),
        totalPaise: BigInt(i.quantity) * BigInt(i.unitPricePaise),
      }));
      const subtotalPaise = sumLineItemsPaise(lineItems);
      const discountPaise = BigInt(input.discountPaise ?? 0);
      const posCode = input.placeOfSupplyStateCode?.trim() || defaults.sellerStateCode;
      const gst = calculateGstPaise({
        subtotalPaise,
        discountPaise,
        gstEnabled: input.gstEnabledOverride ?? defaults.gstEnabled,
        rateBps: input.taxRateBpsOverride ?? defaults.rateBps,
        sellerStateCode: defaults.sellerStateCode,
        placeOfSupplyStateCode: posCode,
      });

      const year = Number(input.startDate.slice(0, 4));
      const contractNumber = await nextContractDocNumber(tx, 'MC-CON', year);
      const contract = await tx.clinicContract.create({
        data: {
          tenantId: input.tenantId,
          contractNumber,
          packageId: input.packageId ?? null,
          quotationId: input.quotationId ?? null,
          previousContractId: input.previousContractId ?? null,
          clinicLegalName: input.clinicLegalName.trim(),
          clinicAddress: input.clinicAddress.trim(),
          clinicGstin: input.clinicGstin?.trim() || null,
          placeOfSupplyState: input.placeOfSupplyState?.trim() || 'Maharashtra',
          placeOfSupplyStateCode: posCode,
          authorizedRepresentative: input.authorizedRepresentative.trim(),
          contactEmail: input.contactEmail.trim(),
          contactPhone: input.contactPhone.trim(),
          startDate: new Date(`${input.startDate}T00:00:00.000Z`),
          endDate: new Date(`${endDateIso}T00:00:00.000Z`),
          durationMonths,
          subtotalPaise,
          discountPaise,
          taxablePaise: gst.taxablePaise,
          taxRateBps: gst.rateBps,
          cgstPaise: gst.cgstPaise,
          sgstPaise: gst.sgstPaise,
          igstPaise: gst.igstPaise,
          taxAmountPaise: gst.taxAmountPaise,
          finalPayablePaise: gst.finalPayablePaise,
          paymentTerms: input.paymentTerms?.trim() || null,
          pricingType: input.pricingType ?? (pkg?.pricingTier ?? 'STANDARD'),
          internalNotes: input.internalNotes?.trim() || null,
          status: 'DRAFT',
          createdBy: actor.userId,
          items: {
            create: lineItems.map(({ description, itemKind, quantity, unitPricePaise, totalPaise }) => ({
              description,
              itemKind,
              quantity,
              unitPricePaise,
              totalPaise,
            })),
          },
        },
        include: { items: true },
      });

      await tx.contractHistory.create({
        data: {
          tenantId: input.tenantId,
          contractId: contract.id,
          toStatus: 'DRAFT',
          action: 'contract.created',
          actorId: actor.userId,
          actorName: actor.name,
          metadata: { contractNumber, finalPayablePaise: Number(gst.finalPayablePaise) },
        },
      });
      await this.logContractAuditTx(tx, input.tenantId, contract.id, 'contract.created', actor, 'SUPER_ADMIN', {
        contractNumber,
      });

      const balance = await computeBalanceTx(tx, input.tenantId, contract.id, contract.finalPayablePaise);
      return {
        ...serializeContract(contract),
        items: contract.items.map((i) => ({ ...i, unitPricePaise: paiseToJson(i.unitPricePaise), totalPaise: paiseToJson(i.totalPaise) })),
        balance: {
          outstandingPaise: paiseToJson(balance.outstandingPaise),
          verifiedPaidPaise: paiseToJson(balance.verifiedPaidPaise),
          paymentStatus: balance.paymentStatus,
        },
      };
    });
  }

  async listPlatformContracts(userId: string, filters: { tenantId?: string; status?: ContractStatus; search?: string }) {
    return this.db.platform(userId, async (tx) => {
      const rows = await tx.clinicContract.findMany({
        where: {
          ...(filters.tenantId ? { tenantId: filters.tenantId } : {}),
          ...(filters.status ? { status: filters.status } : {}),
          ...(filters.search
            ? {
                OR: [
                  { contractNumber: { contains: filters.search, mode: 'insensitive' } },
                  { clinicLegalName: { contains: filters.search, mode: 'insensitive' } },
                ],
              }
            : {}),
        },
        include: {
          clinic: { select: { name: true, slug: true } },
          license: { select: { id: true, licenseReference: true, status: true, validUntil: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: 200,
      });
      return Promise.all(
        rows.map(async (r) => {
          const bal = await computeBalanceTx(tx, r.tenantId, r.id, r.finalPayablePaise);
          return {
            ...serializeContract(r),
            clinicName: r.clinic.name,
            license: r.license ? { ...r.license, validUntil: r.license.validUntil.toISOString().slice(0, 10) } : null,
            balance: {
              outstandingPaise: paiseToJson(bal.outstandingPaise),
              verifiedPaidPaise: paiseToJson(bal.verifiedPaidPaise),
              refundedPaise: paiseToJson(bal.refundedPaise),
              overpaymentPaise: paiseToJson(bal.overpaymentPaise),
              paymentStatus: bal.paymentStatus,
            },
          };
        }),
      );
    });
  }

  async getPlatformContract(userId: string, id: string) {
    return this.db.platform(userId, async (tx) => {
      const r = await tx.clinicContract.findUnique({
        where: { id },
        include: {
          clinic: { select: { name: true, slug: true, timezone: true } },
          items: true,
          history: { orderBy: { createdAt: 'desc' } },
          documents: { select: { id: true, kind: true, fileName: true, mimeType: true, sizeBytes: true, uploadedRole: true, createdAt: true } },
          license: { include: { entitlements: true } },
          renewalRequests: { orderBy: { createdAt: 'desc' } },
        },
      });
      if (!r) throw AppError.notFound('Contract');
      const bal = await computeBalanceTx(tx, r.tenantId, r.id, r.finalPayablePaise);
      return {
        ...serializeContract(r),
        items: r.items.map((i) => ({ ...i, unitPricePaise: paiseToJson(i.unitPricePaise), totalPaise: paiseToJson(i.totalPaise) })),
        balance: {
          finalPayablePaise: paiseToJson(bal.finalPayablePaise),
          creditNotesPaise: paiseToJson(bal.creditNotesPaise),
          netPayablePaise: paiseToJson(bal.netPayablePaise),
          verifiedPaidPaise: paiseToJson(bal.verifiedPaidPaise),
          refundedPaise: paiseToJson(bal.refundedPaise),
          netCollectedPaise: paiseToJson(bal.netCollectedPaise),
          outstandingPaise: paiseToJson(bal.outstandingPaise),
          overpaymentPaise: paiseToJson(bal.overpaymentPaise),
          paymentStatus: bal.paymentStatus,
        },
      };
    });
  }

  async updateDraftContract(actor: Actor, id: string, input: {
    clinicLegalName?: string;
    clinicAddress?: string;
    clinicGstin?: string | null;
    authorizedRepresentative?: string;
    contactEmail?: string;
    contactPhone?: string;
    startDate?: string;
    endDate?: string;
    durationMonths?: number;
    discountPaise?: number;
    paymentTerms?: string | null;
    internalNotes?: string | null;
  }) {
    return this.db.platform(actor.userId, async (tx) => {
      const existing = await tx.clinicContract.findUnique({ where: { id }, include: { items: true } });
      if (!existing) throw AppError.notFound('Contract');
      if (existing.status !== 'DRAFT') {
        throw AppError.conflict('CONTRACT_NOT_EDITABLE', 'Only DRAFT contracts can be edited.');
      }
      const startIso = input.startDate ?? existing.startDate.toISOString().slice(0, 10);
      const durationMonths = input.durationMonths ?? existing.durationMonths;
      const endIso = input.endDate ?? (input.startDate || input.durationMonths ? computeEndDateIso(startIso, durationMonths) : existing.endDate.toISOString().slice(0, 10));
      const discountPaise = input.discountPaise !== undefined ? BigInt(input.discountPaise) : existing.discountPaise;
      const defaults = await this.getSellerTaxDefaultsTx(tx);
      const gst = calculateGstPaise({
        subtotalPaise: existing.subtotalPaise,
        discountPaise,
        gstEnabled: existing.taxRateBps > 0,
        rateBps: existing.taxRateBps,
        sellerStateCode: defaults.sellerStateCode,
        placeOfSupplyStateCode: existing.placeOfSupplyStateCode,
      });
      const updated = await tx.clinicContract.update({
        where: { id },
        data: {
          ...(input.clinicLegalName !== undefined ? { clinicLegalName: input.clinicLegalName.trim() } : {}),
          ...(input.clinicAddress !== undefined ? { clinicAddress: input.clinicAddress.trim() } : {}),
          ...(input.clinicGstin !== undefined ? { clinicGstin: input.clinicGstin?.trim() || null } : {}),
          ...(input.authorizedRepresentative !== undefined ? { authorizedRepresentative: input.authorizedRepresentative.trim() } : {}),
          ...(input.contactEmail !== undefined ? { contactEmail: input.contactEmail.trim() } : {}),
          ...(input.contactPhone !== undefined ? { contactPhone: input.contactPhone.trim() } : {}),
          ...(input.paymentTerms !== undefined ? { paymentTerms: input.paymentTerms?.trim() || null } : {}),
          ...(input.internalNotes !== undefined ? { internalNotes: input.internalNotes?.trim() || null } : {}),
          startDate: new Date(`${startIso}T00:00:00.000Z`),
          endDate: new Date(`${endIso}T00:00:00.000Z`),
          durationMonths,
          discountPaise,
          taxablePaise: gst.taxablePaise,
          cgstPaise: gst.cgstPaise,
          sgstPaise: gst.sgstPaise,
          igstPaise: gst.igstPaise,
          taxAmountPaise: gst.taxAmountPaise,
          finalPayablePaise: gst.finalPayablePaise,
        },
      });
      await this.logContractAuditTx(tx, existing.tenantId, id, 'contract.draft_updated', actor, 'SUPER_ADMIN');
      return serializeContract(updated);
    });
  }

  async transitionContract(
    actor: Actor,
    id: string,
    target: 'APPROVED' | 'ACTIVE' | 'SUSPENDED' | 'TERMINATED',
    reason?: string,
  ) {
    const now = new Date();
    return this.db.platform(actor.userId, async (tx) => {
      const existing = await tx.clinicContract.findUnique({ where: { id }, include: { servicePackage: { include: { features: true } }, license: true } });
      if (!existing) throw AppError.notFound('Contract');
      if (!CONTRACT_TRANSITIONS[existing.status].includes(target)) {
        throw AppError.conflict('INVALID_CONTRACT_TRANSITION', `Cannot move contract from ${existing.status} to ${target}.`);
      }
      if ((target === 'SUSPENDED' || target === 'TERMINATED') && (!reason || reason.trim().length < 3)) {
        throw AppError.badRequest('REASON_REQUIRED', 'Provide a reason for suspending or terminating a contract.');
      }

      let licenseReference = existing.licenseReference;
      if (target === 'ACTIVE' && !existing.license) {
        const year = existing.startDate.getUTCFullYear();
        licenseReference = await nextContractDocNumber(tx, 'MC-LIC', year);
        const pkg = existing.servicePackage;
        const createdLic = await tx.clinicLicense.create({
          data: {
            tenantId: existing.tenantId,
            contractId: existing.id,
            licenseReference,
            licenseType: existing.pricingType,
            activationDate: now,
            validFrom: existing.startDate,
            validUntil: existing.endDate,
            doctorLimit: pkg?.includedDoctors ?? null,
            branchLimit: pkg?.includedBranches ?? null,
            staffLimit: pkg?.includedStaff ?? null,
            storageLimitMb: pkg?.includedStorageMb ?? null,
            messageAllowance: pkg?.includedMessages ?? null,
            appointmentLimit: pkg?.includedAppointments ?? null,
            status: 'ACTIVE',
            ...(pkg?.features.length
              ? {
                  entitlements: {
                    create: pkg.features.map((f) => ({
                      featureKey: f.featureKey,
                      isEnabled: f.isEnabled,
                      limitValue: f.limitValue,
                    })),
                  },
                }
              : {}),
          },
        });
        await tx.licenseHistory.create({
          data: {
            tenantId: existing.tenantId,
            licenseId: createdLic.id,
            toStatus: 'ACTIVE',
            action: 'license.activated_with_contract',
            actorId: actor.userId,
            actorName: actor.name,
            reason: reason ?? 'Contract activated by Super Admin',
          },
        });
      }

      const updated = await tx.clinicContract.update({
        where: { id },
        data: {
          status: target,
          licenseReference,
          ...(target === 'APPROVED' ? { approvedBy: actor.userId, approvedAt: now } : {}),
          ...(target === 'ACTIVE' ? { activatedBy: actor.userId, activatedAt: now, suspendedAt: null, suspensionReason: null } : {}),
          ...(target === 'SUSPENDED' ? { suspendedBy: actor.userId, suspendedAt: now, suspensionReason: reason!.trim() } : {}),
          ...(target === 'TERMINATED' ? { terminatedBy: actor.userId, terminatedAt: now, terminationReason: reason!.trim() } : {}),
        },
      });
      await tx.contractHistory.create({
        data: {
          tenantId: existing.tenantId,
          contractId: id,
          fromStatus: existing.status,
          toStatus: target,
          action: `contract.${target.toLowerCase()}`,
          actorId: actor.userId,
          actorName: actor.name,
          reason: reason?.trim() || null,
        },
      });
      await this.logContractAuditTx(tx, existing.tenantId, id, `contract.${target.toLowerCase()}`, actor, 'SUPER_ADMIN', {
        fromStatus: existing.status,
        toStatus: target,
      });
      return serializeContract(updated);
    });
  }

  async renewContract(actor: Actor, id: string, input: {
    startDate: string;
    durationMonths?: number;
    endDate?: string;
    discountPaise?: number;
    packageId?: string | null;
    items?: { description: string; itemKind?: string; quantity: number; unitPricePaise: number }[];
    reason?: string;
  }) {
    const oldContract = await this.db.platform(actor.userId, (tx) =>
      tx.clinicContract.findUnique({ where: { id }, include: { items: true } }),
    );
    if (!oldContract) throw AppError.notFound('Contract');
    if (!CONTRACT_TRANSITIONS[oldContract.status].includes('RENEWED')) {
      throw AppError.conflict('INVALID_CONTRACT_TRANSITION', `Cannot renew contract in status ${oldContract.status}.`);
    }

    const created = await this.createContract(actor, {
      tenantId: oldContract.tenantId,
      packageId: input.packageId !== undefined ? input.packageId : oldContract.packageId,
      previousContractId: oldContract.id,
      clinicLegalName: oldContract.clinicLegalName,
      clinicAddress: oldContract.clinicAddress,
      clinicGstin: oldContract.clinicGstin,
      placeOfSupplyState: oldContract.placeOfSupplyState,
      placeOfSupplyStateCode: oldContract.placeOfSupplyStateCode,
      authorizedRepresentative: oldContract.authorizedRepresentative,
      contactEmail: oldContract.contactEmail,
      contactPhone: oldContract.contactPhone,
      startDate: input.startDate,
      durationMonths: input.durationMonths ?? 12,
      endDate: input.endDate,
      discountPaise: input.discountPaise ?? 0,
      paymentTerms: oldContract.paymentTerms,
      items: input.items ?? oldContract.items.map((i) => ({
        description: i.description,
        itemKind: i.itemKind,
        quantity: i.quantity,
        unitPricePaise: Number(i.unitPricePaise),
      })),
    });

    await this.db.platform(actor.userId, async (tx) => {
      await tx.clinicContract.update({ where: { id: oldContract.id }, data: { status: 'RENEWED' } });
      await tx.contractHistory.create({
        data: {
          tenantId: oldContract.tenantId,
          contractId: oldContract.id,
          fromStatus: oldContract.status,
          toStatus: 'RENEWED',
          action: 'contract.renewed',
          actorId: actor.userId,
          actorName: actor.name,
          reason: input.reason?.trim() || `Renewed into ${created.contractNumber}`,
          metadata: { renewedContractId: created.id, renewedContractNumber: created.contractNumber },
        },
      });
      await tx.contractRenewalRequest.updateMany({
        where: { tenantId: oldContract.tenantId, contractId: oldContract.id, status: { in: ['PENDING', 'QUOTED', 'APPROVED'] } },
        data: { status: 'COMPLETED', renewedContractId: created.id, reviewedBy: actor.userId, reviewedAt: new Date() },
      });
    });

    return created;
  }

  async renderContractPdf(userId: string, id: string, tenantIdScope?: string) {
    const fn = async (tx: Tx) => {
      const r = await tx.clinicContract.findFirst({
        where: { id, ...(tenantIdScope ? { tenantId: tenantIdScope } : {}) },
        include: { items: true },
      });
      if (!r) throw AppError.notFound('Contract');
      const seller = await this.getSellerTaxDefaultsTx(tx);
      return { r, sellerName: seller.sellerName };
    };
    const { r, sellerName } = tenantIdScope
      ? await this.db.tenant({ tenantId: tenantIdScope, userId }, fn)
      : await this.db.platform(userId, fn);
    const buffer = await this.pdf.contractPdf({
      contractNumber: r.contractNumber,
      status: r.status,
      sellerName,
      clinicLegalName: r.clinicLegalName,
      clinicAddress: r.clinicAddress,
      clinicGstin: r.clinicGstin,
      authorizedRepresentative: r.authorizedRepresentative,
      contactEmail: r.contactEmail,
      contactPhone: r.contactPhone,
      startDate: r.startDate.toISOString().slice(0, 10),
      endDate: r.endDate.toISOString().slice(0, 10),
      durationMonths: r.durationMonths,
      paymentTerms: r.paymentTerms,
      items: r.items,
      subtotalPaise: r.subtotalPaise,
      discountPaise: r.discountPaise,
      taxablePaise: r.taxablePaise,
      taxRateBps: r.taxRateBps,
      cgstPaise: r.cgstPaise,
      sgstPaise: r.sgstPaise,
      igstPaise: r.igstPaise,
      taxAmountPaise: r.taxAmountPaise,
      finalPayablePaise: r.finalPayablePaise,
    });
    return { buffer, fileName: `${r.contractNumber}.pdf` };
  }

  // --- Quotations ---
  async createQuotation(actor: Actor, input: {
    tenantId: string;
    packageId?: string | null;
    durationMonths?: number;
    placeOfSupplyStateCode?: string;
    validUntil: string;
    discountPaise?: number;
    terms?: string | null;
    items: { description: string; itemKind?: string; quantity: number; unitPricePaise: number }[];
  }) {
    return this.db.platform(actor.userId, async (tx) => {
      const clinic = await tx.clinic.findUnique({ where: { id: input.tenantId }, select: { id: true, name: true } });
      if (!clinic) throw AppError.notFound('Clinic');
      const defaults = await this.getSellerTaxDefaultsTx(tx);
      const lineItems = input.items.map((i) => ({
        description: i.description.trim(),
        itemKind: i.itemKind ?? 'BASE_SERVICE',
        quantity: i.quantity,
        unitPricePaise: BigInt(i.unitPricePaise),
        totalPaise: BigInt(i.quantity) * BigInt(i.unitPricePaise),
      }));
      const basePricePaise = lineItems.filter((i) => i.itemKind === 'BASE_SERVICE').reduce((s, i) => s + i.totalPaise, 0n);
      const addonTotalPaise = lineItems.filter((i) => i.itemKind !== 'BASE_SERVICE').reduce((s, i) => s + i.totalPaise, 0n);
      const subtotalPaise = basePricePaise + addonTotalPaise;
      const discountPaise = BigInt(input.discountPaise ?? 0);
      const posCode = input.placeOfSupplyStateCode?.trim() || defaults.sellerStateCode;
      const gst = calculateGstPaise({
        subtotalPaise,
        discountPaise,
        gstEnabled: defaults.gstEnabled,
        rateBps: defaults.rateBps,
        sellerStateCode: defaults.sellerStateCode,
        placeOfSupplyStateCode: posCode,
      });
      const year = new Date().getUTCFullYear();
      const quotationNumber = await nextContractDocNumber(tx, 'MC-QTN', year);
      const q = await tx.contractQuotation.create({
        data: {
          tenantId: input.tenantId,
          quotationNumber,
          packageId: input.packageId ?? null,
          clinicLegalName: clinic.name,
          placeOfSupplyStateCode: posCode,
          durationMonths: input.durationMonths ?? 12,
          basePricePaise,
          addonTotalPaise,
          discountPaise,
          taxablePaise: gst.taxablePaise,
          taxRateBps: gst.rateBps,
          taxAmountPaise: gst.taxAmountPaise,
          totalPaise: gst.finalPayablePaise,
          validUntil: new Date(`${input.validUntil}T00:00:00.000Z`),
          terms: input.terms?.trim() || null,
          status: 'DRAFT',
          snapshot: {
            items: lineItems.map((i) => ({ description: i.description, itemKind: i.itemKind, quantity: i.quantity, unitPricePaise: Number(i.unitPricePaise), totalPaise: Number(i.totalPaise) })),
          },
          createdBy: actor.userId,
          items: {
            create: lineItems.map(({ description, itemKind, quantity, unitPricePaise, totalPaise }) => ({
              description,
              itemKind,
              quantity,
              unitPricePaise,
              totalPaise,
            })),
          },
        },
        include: { items: true },
      });
      return {
        ...q,
        validUntil: q.validUntil.toISOString().slice(0, 10),
        basePricePaise: paiseToJson(q.basePricePaise),
        addonTotalPaise: paiseToJson(q.addonTotalPaise),
        discountPaise: paiseToJson(q.discountPaise),
        taxablePaise: paiseToJson(q.taxablePaise),
        taxAmountPaise: paiseToJson(q.taxAmountPaise),
        totalPaise: paiseToJson(q.totalPaise),
        items: q.items.map((i) => ({
          ...i,
          unitPricePaise: paiseToJson(i.unitPricePaise),
          totalPaise: paiseToJson(i.totalPaise),
        })),
      };
    });
  }

  async listQuotations(userId: string) {
    const rows = await this.db.platform(userId, (tx) =>
      tx.contractQuotation.findMany({ orderBy: { createdAt: 'desc' }, take: 200 }),
    );
    return rows.map((q) => ({
      ...q,
      validUntil: q.validUntil.toISOString().slice(0, 10),
      basePricePaise: paiseToJson(q.basePricePaise),
      addonTotalPaise: paiseToJson(q.addonTotalPaise),
      discountPaise: paiseToJson(q.discountPaise),
      taxablePaise: paiseToJson(q.taxablePaise),
      taxAmountPaise: paiseToJson(q.taxAmountPaise),
      totalPaise: paiseToJson(q.totalPaise),
    }));
  }

  async getQuotation(userId: string, id: string) {
    const q = await this.db.platform(userId, (tx) =>
      tx.contractQuotation.findUnique({ where: { id }, include: { items: true } }),
    );
    if (!q) throw AppError.notFound('Quotation');
    return {
      ...q,
      validUntil: q.validUntil.toISOString().slice(0, 10),
      basePricePaise: paiseToJson(q.basePricePaise),
      addonTotalPaise: paiseToJson(q.addonTotalPaise),
      discountPaise: paiseToJson(q.discountPaise),
      taxablePaise: paiseToJson(q.taxablePaise),
      taxAmountPaise: paiseToJson(q.taxAmountPaise),
      totalPaise: paiseToJson(q.totalPaise),
      items: q.items.map((i) => ({
        ...i,
        unitPricePaise: paiseToJson(i.unitPricePaise),
        totalPaise: paiseToJson(i.totalPaise),
      })),
    };
  }

  async updateQuotationStatus(actor: Actor, id: string, status: QuotationStatus) {
    const now = new Date();
    return this.db.platform(actor.userId, async (tx) => {
      const q = await tx.contractQuotation.findUnique({ where: { id } });
      if (!q) throw AppError.notFound('Quotation');
      if (!QUOTATION_TRANSITIONS[q.status].includes(status)) {
        throw AppError.conflict('INVALID_QUOTATION_TRANSITION', `Cannot transition quotation from ${q.status} to ${status}.`);
      }
      return tx.contractQuotation.update({
        where: { id },
        data: {
          status,
          ...(status === 'SENT' ? { sentAt: now } : {}),
          ...(status === 'ACCEPTED' ? { acceptedAt: now } : {}),
          ...(status === 'REJECTED' ? { rejectedAt: now } : {}),
        },
        select: { id: true, quotationNumber: true, status: true },
      });
    });
  }

  async convertQuotationToContract(actor: Actor, id: string, input: {
    clinicAddress: string;
    authorizedRepresentative: string;
    contactEmail: string;
    contactPhone: string;
    startDate: string;
  }) {
    const q = await this.db.platform(actor.userId, (tx) =>
      tx.contractQuotation.findUnique({ where: { id }, include: { items: true } }),
    );
    if (!q) throw AppError.notFound('Quotation');
    if (q.status !== 'ACCEPTED') {
      throw AppError.conflict('INVALID_QUOTATION_TRANSITION', 'Only ACCEPTED quotations can be converted to a draft contract.');
    }
    const contract = await this.createContract(actor, {
      tenantId: q.tenantId,
      packageId: q.packageId,
      quotationId: q.id,
      clinicLegalName: q.clinicLegalName,
      clinicAddress: input.clinicAddress,
      placeOfSupplyStateCode: q.placeOfSupplyStateCode,
      authorizedRepresentative: input.authorizedRepresentative,
      contactEmail: input.contactEmail,
      contactPhone: input.contactPhone,
      startDate: input.startDate,
      durationMonths: q.durationMonths,
      discountPaise: Number(q.discountPaise),
      items: q.items.map((i) => ({
        description: i.description,
        itemKind: i.itemKind,
        quantity: i.quantity,
        unitPricePaise: Number(i.unitPricePaise),
      })),
    });
    await this.db.platform(actor.userId, (tx) =>
      tx.contractQuotation.update({
        where: { id },
        data: { status: 'CONVERTED_TO_CONTRACT', contractId: contract.id, convertedAt: new Date() },
      }),
    );
    return contract;
  }

  // --- Clinic Admin views ---
  async getClinicContract(ctx: ClinicContext) {
    return this.db.tenant(ctx, async (tx) => {
      const r = await tx.clinicContract.findFirst({
        where: { tenantId: ctx.tenantId },
        orderBy: [{ createdAt: 'desc' }],
        include: {
          items: true,
          documents: { select: { id: true, kind: true, fileName: true, mimeType: true, sizeBytes: true, createdAt: true } },
          renewalRequests: { orderBy: { createdAt: 'desc' } },
        },
      });
      if (!r) return null;
      const bal = await computeBalanceTx(tx, ctx.tenantId, r.id, r.finalPayablePaise);
      return {
        ...serializeContract(r),
        items: r.items.map((i) => ({ ...i, unitPricePaise: paiseToJson(i.unitPricePaise), totalPaise: paiseToJson(i.totalPaise) })),
        balance: {
          finalPayablePaise: paiseToJson(bal.finalPayablePaise),
          verifiedPaidPaise: paiseToJson(bal.verifiedPaidPaise),
          refundedPaise: paiseToJson(bal.refundedPaise),
          outstandingPaise: paiseToJson(bal.outstandingPaise),
          overpaymentPaise: paiseToJson(bal.overpaymentPaise),
          paymentStatus: bal.paymentStatus,
        },
      };
    });
  }

  async getClinicContractHistory(ctx: ClinicContext) {
    return this.db.tenant(ctx, (tx) =>
      tx.contractHistory.findMany({
        where: { tenantId: ctx.tenantId },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
    );
  }

  async submitRenewalRequest(ctx: ClinicContext, input: { requestedDurationM?: number; notes?: string; documentId?: string | null }) {
    return this.db.tenant(ctx, async (tx) => {
      const contract = await tx.clinicContract.findFirst({
        where: { tenantId: ctx.tenantId },
        orderBy: { createdAt: 'desc' },
        select: { id: true, status: true },
      });
      if (!contract) throw AppError.notFound('Contract');
      return tx.contractRenewalRequest.create({
        data: {
          id: randomUUID(),
          tenantId: ctx.tenantId,
          contractId: contract.id,
          requestedBy: ctx.userId,
          requestedDurationM: input.requestedDurationM ?? 12,
          notes: input.notes?.trim() || null,
          documentId: input.documentId ?? null,
          status: 'PENDING',
        },
      });
    });
  }

  async uploadDocument(params: {
    tenantId: string;
    contractId: string | null;
    kind: ContractDocKind;
    fileName: string;
    declaredMime: string;
    content: Buffer;
    actor: Actor;
    role: 'SUPER_ADMIN' | 'CLINIC_ADMIN';
  }) {
    const safeMime = detectAllowedMime(params.content, params.declaredMime);
    if (!safeMime) {
      throw AppError.badRequest('INVALID_DOCUMENT', 'Only PDF, PNG, JPEG, or WebP files up to 5 MB are accepted.');
    }
    if (params.role === 'CLINIC_ADMIN' && params.kind !== 'PAYMENT_PROOF' && params.kind !== 'RENEWAL_DOC') {
      throw AppError.forbidden('DOC_KIND_FORBIDDEN', 'Clinic admins may only upload payment proof or renewal documents.');
    }
    const sha256 = createHash('sha256').update(params.content).digest('hex');
    const cleanName = params.fileName.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'document';
    const save = async (tx: Tx) => {
      if (params.contractId) {
        const c = await tx.clinicContract.findFirst({ where: { id: params.contractId, tenantId: params.tenantId }, select: { id: true } });
        if (!c) throw AppError.notFound('Contract');
      }
      const doc = await tx.contractDocument.create({
        data: {
          tenantId: params.tenantId,
          contractId: params.contractId,
          kind: params.kind,
          fileName: cleanName,
          mimeType: safeMime,
          sizeBytes: params.content.length,
          sha256,
          content: new Uint8Array(params.content),
          uploadedBy: params.actor.userId,
          uploadedRole: params.role,
        },
        select: { id: true, kind: true, fileName: true, mimeType: true, sizeBytes: true, sha256: true, createdAt: true },
      });
      if (params.kind === 'SIGNED_CONTRACT' && params.contractId && params.role === 'SUPER_ADMIN') {
        await tx.clinicContract.update({ where: { id: params.contractId }, data: { signedDocumentId: doc.id } });
      }
      return doc;
    };
    return params.role === 'SUPER_ADMIN'
      ? this.db.platform(params.actor.userId, save)
      : this.db.tenant({ tenantId: params.tenantId, userId: params.actor.userId }, save);
  }

  async downloadDocument(id: string, actor: Actor, tenantIdScope?: string) {
    const fn = async (tx: Tx) => {
      const doc = await tx.contractDocument.findFirst({
        where: { id, ...(tenantIdScope ? { tenantId: tenantIdScope } : {}) },
      });
      if (!doc) throw AppError.notFound('Document');
      return doc;
    };
    return tenantIdScope
      ? this.db.tenant({ tenantId: tenantIdScope, userId: actor.userId }, fn)
      : this.db.platform(actor.userId, fn);
  }
}
