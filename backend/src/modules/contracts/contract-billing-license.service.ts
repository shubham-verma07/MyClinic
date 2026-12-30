import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Actor, ClinicContext } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import { DbService, type Tx } from '../../database/db.service.js';
import type { InvoiceKind, LicenseStatus } from '../../generated/prisma/enums.js';
import type { Prisma } from '../../generated/prisma/client.js';
import {
  LICENSE_TRANSITIONS,
  calculateGstPaise,
  paiseToJson,
  sumLineItemsPaise,
} from './contract-math.js';
import { computeBalanceTx, nextContractDocNumber } from './contract-core.service.js';
import { ContractPdfService } from './contract-pdf.service.js';

function csvCell(value: unknown): string {
  const s = value === null || value === undefined ? '' : String(value);
  // Mitigate CSV formula injection in spreadsheet tools.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replaceAll('"', '""')}"`;
}

function toCsv(headers: string[], rows: unknown[][]): string {
  return [headers.map(csvCell).join(','), ...rows.map((r) => r.map(csvCell).join(','))].join('\n');
}

function serializeInvoice<T extends {
  invoiceDate: Date;
  servicePeriodStart: Date;
  servicePeriodEnd: Date;
  subtotalPaise: bigint;
  discountPaise: bigint;
  taxablePaise: bigint;
  cgstPaise: bigint;
  sgstPaise: bigint;
  igstPaise: bigint;
  taxAmountPaise: bigint;
  totalPayablePaise: bigint;
}>(inv: T) {
  return {
    ...inv,
    invoiceDate: inv.invoiceDate.toISOString().slice(0, 10),
    servicePeriodStart: inv.servicePeriodStart.toISOString().slice(0, 10),
    servicePeriodEnd: inv.servicePeriodEnd.toISOString().slice(0, 10),
    subtotalPaise: paiseToJson(inv.subtotalPaise),
    discountPaise: paiseToJson(inv.discountPaise),
    taxablePaise: paiseToJson(inv.taxablePaise),
    cgstPaise: paiseToJson(inv.cgstPaise),
    sgstPaise: paiseToJson(inv.sgstPaise),
    igstPaise: paiseToJson(inv.igstPaise),
    taxAmountPaise: paiseToJson(inv.taxAmountPaise),
    totalPayablePaise: paiseToJson(inv.totalPayablePaise),
  };
}

function serializeReceipt<T extends {
  paymentDate: Date;
  amountReceivedPaise: bigint;
  remainingBalancePaise: bigint;
}>(r: T) {
  return {
    ...r,
    paymentDate: r.paymentDate.toISOString().slice(0, 10),
    amountReceivedPaise: paiseToJson(r.amountReceivedPaise),
    remainingBalancePaise: paiseToJson(r.remainingBalancePaise),
  };
}

function serializeCreditNote<T extends { amountPaise: bigint; taxAmountPaise: bigint }>(c: T) {
  return {
    ...c,
    amountPaise: paiseToJson(c.amountPaise),
    taxAmountPaise: paiseToJson(c.taxAmountPaise),
  };
}

function serializeLicense<T extends { validFrom: Date; validUntil: Date }>(l: T) {
  return {
    ...l,
    validFrom: l.validFrom.toISOString().slice(0, 10),
    validUntil: l.validUntil.toISOString().slice(0, 10),
  };
}

@Injectable()
export class ContractBillingLicenseService {
  constructor(
    private readonly db: DbService,
    private readonly pdf: ContractPdfService,
  ) {}

  private async sellerDefaultsTx(tx: Tx) {
    const [tax, seller] = await Promise.all([
      tx.taxConfiguration.findFirst({ where: { isDefault: true, isActive: true } }),
      tx.billingProfile.findFirst({ where: { ownerClinicId: null } }),
    ]);
    return {
      gstEnabled: tax?.gstEnabled ?? false,
      rateBps: tax?.rateBps ?? 0,
      sellerName: seller?.legalBusinessName ?? 'MyClinic / DocDin Platform',
      sellerGstin: seller?.gstin ?? null,
      sellerStateCode: seller?.stateCode ?? tax?.sellerStateCode ?? '27',
      hsnSacCode: tax?.hsnSacCode ?? null,
    };
  }

  // ---------------------------------------------------------------------------
  // Invoices & Credit Notes
  // ---------------------------------------------------------------------------

  async createInvoice(actor: Actor, input: {
    contractId: string;
    kind?: InvoiceKind;
    invoiceDate?: string;
    servicePeriodStart?: string;
    servicePeriodEnd?: string;
    discountPaise?: number;
    gstEnabled?: boolean;
    taxRateBps?: number;
    items?: { description: string; hsnSacCode?: string | null; quantity: number; unitPricePaise: number }[];
  }) {
    return this.db.platform(actor.userId, async (tx) => {
      const contract = await tx.clinicContract.findUnique({
        where: { id: input.contractId },
        include: { items: true },
      });
      if (!contract) throw AppError.notFound('Contract');

      const defaults = await this.sellerDefaultsTx(tx);
      const sourceItems = input.items?.length
        ? input.items.map((it) => ({
            description: it.description,
            hsnSacCode: it.hsnSacCode ?? defaults.hsnSacCode,
            quantity: it.quantity,
            unitPricePaise: BigInt(it.unitPricePaise),
          }))
        : contract.items.map((it) => ({
            description: it.description,
            hsnSacCode: defaults.hsnSacCode,
            quantity: it.quantity,
            unitPricePaise: it.unitPricePaise,
          }));

      if (!sourceItems.length) {
        throw AppError.badRequest('EMPTY_INVOICE', 'Invoice requires at least one line item.');
      }

      const subtotalPaise = sumLineItemsPaise(sourceItems);
      const discountPaise = input.discountPaise !== undefined
        ? BigInt(input.discountPaise)
        : input.items?.length ? 0n : contract.discountPaise;
      const gstEnabled = input.gstEnabled ?? (contract.taxRateBps > 0 ? true : defaults.gstEnabled);
      const rateBps = input.taxRateBps ?? (contract.taxRateBps > 0 ? contract.taxRateBps : defaults.rateBps);
      const gst = calculateGstPaise({
        subtotalPaise,
        discountPaise,
        gstEnabled,
        rateBps,
        sellerStateCode: defaults.sellerStateCode,
        placeOfSupplyStateCode: contract.placeOfSupplyStateCode,
      });

      const invDateStr = input.invoiceDate ?? new Date().toISOString().slice(0, 10);
      const year = Number(invDateStr.slice(0, 4));
      const invoiceNumber = await nextContractDocNumber(tx, 'MC-INV', year);
      const invId = randomUUID();

      const invoice = await tx.invoice.create({
        data: {
          id: invId,
          tenantId: contract.tenantId,
          contractId: contract.id,
          invoiceNumber,
          kind: input.kind ?? 'ANNUAL_SERVICE',
          status: 'ISSUED',
          invoiceDate: new Date(`${invDateStr}T00:00:00.000Z`),
          servicePeriodStart: input.servicePeriodStart ? new Date(`${input.servicePeriodStart}T00:00:00.000Z`) : contract.startDate,
          servicePeriodEnd: input.servicePeriodEnd ? new Date(`${input.servicePeriodEnd}T00:00:00.000Z`) : contract.endDate,
          clinicLegalName: contract.clinicLegalName,
          billingAddress: contract.clinicAddress,
          gstin: contract.clinicGstin,
          sellerName: defaults.sellerName,
          sellerGstin: defaults.sellerGstin,
          sellerStateCode: defaults.sellerStateCode,
          placeOfSupplyStateCode: contract.placeOfSupplyStateCode,
          currency: contract.currency,
          subtotalPaise,
          discountPaise,
          taxablePaise: gst.taxablePaise,
          taxRateBps: gst.rateBps,
          cgstPaise: gst.cgstPaise,
          sgstPaise: gst.sgstPaise,
          igstPaise: gst.igstPaise,
          taxAmountPaise: gst.taxAmountPaise,
          totalPayablePaise: gst.finalPayablePaise,
          snapshot: {
            contractNumber: contract.contractNumber,
            caDisclaimer: 'Tax configuration must be reviewed by a qualified Chartered Accountant prior to statutory filing.',
          } as Prisma.InputJsonValue,
          createdBy: actor.userId,
          items: {
            create: sourceItems.map((it) => ({
              id: randomUUID(),
              description: it.description,
              hsnSacCode: it.hsnSacCode,
              quantity: it.quantity,
              unitPricePaise: it.unitPricePaise,
              totalPaise: BigInt(it.quantity) * it.unitPricePaise,
            })),
          },
        },
        include: { items: true },
      });

      await tx.financialAuditLog.create({
        data: {
          tenantId: contract.tenantId,
          entityType: 'invoice',
          entityId: invoice.id,
          action: 'INVOICE_ISSUED',
          amountPaise: invoice.totalPayablePaise,
          actorId: actor.userId,
          actorName: actor.name,
          metadata: { invoiceNumber, contractNumber: contract.contractNumber },
        },
      });

      return {
        ...serializeInvoice(invoice),
        items: invoice.items.map((it) => ({
          ...it,
          unitPricePaise: paiseToJson(it.unitPricePaise),
          totalPaise: paiseToJson(it.totalPaise),
        })),
      };
    });
  }

  async listPlatformInvoices(userId: string, filters: { tenantId?: string; contractId?: string } = {}) {
    return this.db.platform(userId, async (tx) => {
      const rows = await tx.invoice.findMany({
        where: {
          ...(filters.tenantId ? { tenantId: filters.tenantId } : {}),
          ...(filters.contractId ? { contractId: filters.contractId } : {}),
        },
        orderBy: [{ issuedAt: 'desc' }],
        include: {
          contract: { select: { contractNumber: true, finalPayablePaise: true } },
          clinic: { select: { name: true, slug: true } },
          creditNotes: { select: { id: true, creditNoteNumber: true, amountPaise: true } },
        },
      });
      return rows.map(({ contract, clinic, ...r }) => ({
        ...serializeInvoice(r),
        contractNumber: contract.contractNumber,
        clinicName: clinic.name,
        creditNotes: r.creditNotes.map((c) => ({ ...c, amountPaise: paiseToJson(c.amountPaise) })),
      }));
    });
  }

  async getInvoice(actor: Actor, id: string, tenantIdScope?: string) {
    const loader = async (tx: Tx) => {
      const inv = await tx.invoice.findFirst({
        where: { id, ...(tenantIdScope ? { tenantId: tenantIdScope } : {}) },
        include: {
          items: true,
          contract: { select: { contractNumber: true, finalPayablePaise: true } },
          creditNotes: true,
        },
      });
      if (!inv) throw AppError.notFound('Invoice');
      const balance = await computeBalanceTx(tx, inv.tenantId, inv.contractId, inv.contract.finalPayablePaise);
      const { contract, ...restInv } = inv;
      return {
        ...serializeInvoice(restInv),
        contractNumber: contract.contractNumber,
        items: inv.items.map((it) => ({
          ...it,
          unitPricePaise: paiseToJson(it.unitPricePaise),
          totalPaise: paiseToJson(it.totalPaise),
        })),
        creditNotes: inv.creditNotes.map(serializeCreditNote),
        contractBalance: {
          netCollectedPaise: paiseToJson(balance.netCollectedPaise),
          outstandingPaise: paiseToJson(balance.outstandingPaise),
          paymentStatus: balance.paymentStatus,
        },
      };
    };
    return tenantIdScope
      ? this.db.tenant({ tenantId: tenantIdScope, userId: actor.userId }, loader)
      : this.db.platform(actor.userId, loader);
  }

  async renderInvoicePdf(actor: Actor, id: string, tenantIdScope?: string): Promise<{ fileName: string; buffer: Buffer }> {
    const loader = async (tx: Tx) => {
      const inv = await tx.invoice.findFirst({
        where: { id, ...(tenantIdScope ? { tenantId: tenantIdScope } : {}) },
        include: { items: true, contract: { select: { finalPayablePaise: true } } },
      });
      if (!inv) throw AppError.notFound('Invoice');
      const balance = await computeBalanceTx(tx, inv.tenantId, inv.contractId, inv.contract.finalPayablePaise);
      const buffer = await this.pdf.invoicePdf({
        invoiceNumber: inv.invoiceNumber,
        invoiceDate: inv.invoiceDate.toISOString().slice(0, 10),
        kind: inv.kind,
        status: inv.status,
        sellerName: inv.sellerName,
        sellerGstin: inv.sellerGstin,
        sellerStateCode: inv.sellerStateCode,
        clinicLegalName: inv.clinicLegalName,
        billingAddress: inv.billingAddress,
        gstin: inv.gstin,
        placeOfSupplyStateCode: inv.placeOfSupplyStateCode,
        servicePeriodStart: inv.servicePeriodStart.toISOString().slice(0, 10),
        servicePeriodEnd: inv.servicePeriodEnd.toISOString().slice(0, 10),
        items: inv.items,
        subtotalPaise: inv.subtotalPaise,
        discountPaise: inv.discountPaise,
        taxablePaise: inv.taxablePaise,
        taxRateBps: inv.taxRateBps,
        cgstPaise: inv.cgstPaise,
        sgstPaise: inv.sgstPaise,
        igstPaise: inv.igstPaise,
        taxAmountPaise: inv.taxAmountPaise,
        totalPayablePaise: inv.totalPayablePaise,
        amountPaidPaise: balance.netCollectedPaise,
        outstandingPaise: balance.outstandingPaise,
      });
      return { fileName: `${inv.invoiceNumber}.pdf`, buffer };
    };
    return tenantIdScope
      ? this.db.tenant({ tenantId: tenantIdScope, userId: actor.userId }, loader)
      : this.db.platform(actor.userId, loader);
  }

  async listClinicInvoices(ctx: ClinicContext) {
    return this.db.tenant(ctx, async (tx) => {
      const rows = await tx.invoice.findMany({
        where: { tenantId: ctx.tenantId },
        orderBy: [{ issuedAt: 'desc' }],
        include: { contract: { select: { contractNumber: true } }, creditNotes: true },
      });
      return rows.map((r) => ({
        ...serializeInvoice(r),
        contractNumber: r.contract.contractNumber,
        creditNotes: r.creditNotes.map(serializeCreditNote),
      }));
    });
  }

  async createCreditNote(actor: Actor, input: {
    contractId: string;
    invoiceId?: string | null;
    amountPaise: number;
    taxAmountPaise?: number;
    reason: string;
  }) {
    if (!Number.isInteger(input.amountPaise) || input.amountPaise <= 0) {
      throw AppError.badRequest('INVALID_AMOUNT', 'Credit note amount must be a positive integer in paise.');
    }
    return this.db.platform(actor.userId, async (tx) => {
      const contract = await tx.clinicContract.findUnique({
        where: { id: input.contractId },
        select: { id: true, tenantId: true, contractNumber: true, finalPayablePaise: true },
      });
      if (!contract) throw AppError.notFound('Contract');

      if (input.invoiceId) {
        const inv = await tx.invoice.findFirst({
          where: { id: input.invoiceId, tenantId: contract.tenantId, contractId: contract.id },
          select: { id: true, totalPayablePaise: true },
        });
        if (!inv) throw AppError.notFound('Invoice');
        const existingCredits = await tx.creditNote.aggregate({
          where: { tenantId: contract.tenantId, invoiceId: inv.id },
          _sum: { amountPaise: true },
        });
        if ((existingCredits._sum.amountPaise ?? 0n) + BigInt(input.amountPaise) > inv.totalPayablePaise) {
          throw AppError.conflict('CREDIT_EXCEEDS_INVOICE', 'Credit notes cannot exceed the invoice total.');
        }
      }

      const creditNoteNumber = await nextContractDocNumber(tx, 'MC-CRN', new Date().getUTCFullYear());
      const note = await tx.creditNote.create({
        data: {
          id: randomUUID(),
          tenantId: contract.tenantId,
          contractId: contract.id,
          invoiceId: input.invoiceId ?? null,
          creditNoteNumber,
          amountPaise: BigInt(input.amountPaise),
          taxAmountPaise: BigInt(input.taxAmountPaise ?? 0),
          reason: input.reason.trim(),
          issuedBy: actor.userId,
        },
      });
      await tx.financialAuditLog.create({
        data: {
          tenantId: contract.tenantId,
          entityType: 'credit_note',
          entityId: note.id,
          action: 'CREDIT_NOTE_ISSUED',
          amountPaise: note.amountPaise,
          actorId: actor.userId,
          actorName: actor.name,
          metadata: { creditNoteNumber, contractNumber: contract.contractNumber, reason: input.reason.trim() },
        },
      });
      return serializeCreditNote(note);
    });
  }

  async renderCreditNotePdf(actor: Actor, id: string, tenantIdScope?: string): Promise<{ fileName: string; buffer: Buffer }> {
    const loader = async (tx: Tx) => {
      const note = await tx.creditNote.findFirst({
        where: { id, ...(tenantIdScope ? { tenantId: tenantIdScope } : {}) },
        include: { contract: { select: { clinicLegalName: true, contractNumber: true } } },
      });
      if (!note) throw AppError.notFound('Credit note');
      const defaults = await this.sellerDefaultsTx(tx);
      const buffer = await this.pdf.creditNotePdf({
        creditNoteNumber: note.creditNoteNumber,
        sellerName: defaults.sellerName,
        clinicLegalName: note.contract.clinicLegalName,
        contractNumber: note.contract.contractNumber,
        issuedAt: note.issuedAt.toISOString().slice(0, 10),
        amountPaise: note.amountPaise,
        taxAmountPaise: note.taxAmountPaise,
        reason: note.reason,
      });
      return { fileName: `${note.creditNoteNumber}.pdf`, buffer };
    };
    return tenantIdScope
      ? this.db.tenant({ tenantId: tenantIdScope, userId: actor.userId }, loader)
      : this.db.platform(actor.userId, loader);
  }

  // ---------------------------------------------------------------------------
  // Receipts
  // ---------------------------------------------------------------------------

  async listPlatformReceipts(userId: string, filters: { tenantId?: string; contractId?: string } = {}) {
    return this.db.platform(userId, async (tx) => {
      const rows = await tx.paymentReceipt.findMany({
        where: {
          ...(filters.tenantId ? { tenantId: filters.tenantId } : {}),
          ...(filters.contractId ? { contractId: filters.contractId } : {}),
        },
        orderBy: [{ issuedAt: 'desc' }],
        include: { clinic: { select: { name: true } } },
      });
      return rows.map((r) => ({ ...serializeReceipt(r), clinicName: r.clinic.name }));
    });
  }

  async listClinicReceipts(ctx: ClinicContext) {
    return this.db.tenant(ctx, async (tx) => {
      const rows = await tx.paymentReceipt.findMany({
        where: { tenantId: ctx.tenantId },
        orderBy: [{ issuedAt: 'desc' }],
      });
      return rows.map(serializeReceipt);
    });
  }

  async renderReceiptPdf(actor: Actor, id: string, tenantIdScope?: string): Promise<{ fileName: string; buffer: Buffer }> {
    const loader = async (tx: Tx) => {
      const r = await tx.paymentReceipt.findFirst({
        where: { id, ...(tenantIdScope ? { tenantId: tenantIdScope } : {}) },
      });
      if (!r) throw AppError.notFound('Payment receipt');
      const defaults = await this.sellerDefaultsTx(tx);
      const buffer = await this.pdf.receiptPdf({
        receiptNumber: r.receiptNumber,
        sellerName: defaults.sellerName,
        clinicLegalName: r.clinicLegalName,
        contractNumber: r.contractNumber,
        paymentDate: r.paymentDate.toISOString().slice(0, 10),
        paymentMethod: r.paymentMethod,
        transactionReference: r.transactionReference,
        amountReceivedPaise: r.amountReceivedPaise,
        remainingBalancePaise: r.remainingBalancePaise,
        receivedBy: r.receivedBy,
      });
      return { fileName: `${r.receiptNumber}.pdf`, buffer };
    };
    return tenantIdScope
      ? this.db.tenant({ tenantId: tenantIdScope, userId: actor.userId }, loader)
      : this.db.platform(actor.userId, loader);
  }

  // ---------------------------------------------------------------------------
  // Licenses (NO automatic suspension — manual Super Admin action ONLY!)
  // ---------------------------------------------------------------------------

  async listPlatformLicenses(userId: string, filters: { tenantId?: string; status?: LicenseStatus } = {}) {
    return this.db.platform(userId, async (tx) => {
      const rows = await tx.clinicLicense.findMany({
        where: {
          ...(filters.tenantId ? { tenantId: filters.tenantId } : {}),
          ...(filters.status ? { status: filters.status } : {}),
        },
        orderBy: [{ validUntil: 'asc' }],
        include: {
          clinic: { select: { name: true, slug: true } },
          contract: { select: { contractNumber: true, status: true } },
          entitlements: true,
        },
      });
      return rows.map((l) => ({
        ...serializeLicense(l),
        clinicName: l.clinic.name,
        contractNumber: l.contract.contractNumber,
        contractStatus: l.contract.status,
      }));
    });
  }

  async getLicenseUsageSummary(tx: Tx, tenantId: string) {
    const [doctors, branches, staff, appointments, patients] = await Promise.all([
      tx.doctorProfile.count({ where: { tenantId, isActive: true } }),
      tx.branch.count({ where: { tenantId, isActive: true } }),
      tx.membership.count({ where: { tenantId, status: { in: ['ACTIVE', 'INVITED'] } } }),
      tx.appointment.count({ where: { tenantId } }),
      tx.patient.count({ where: { tenantId, erasedAt: null, mergedIntoId: null } }),
    ]);
    return { doctors, branches, staff, appointments, patients };
  }

  async getPlatformLicense(userId: string, id: string) {
    return this.db.platform(userId, async (tx) => {
      const lic = await tx.clinicLicense.findUnique({
        where: { id },
        include: {
          clinic: { select: { name: true, slug: true } },
          contract: { select: { id: true, contractNumber: true, status: true, finalPayablePaise: true } },
          entitlements: true,
          history: { orderBy: [{ createdAt: 'desc' }], take: 50 },
        },
      });
      if (!lic) throw AppError.notFound('Clinic license');
      const [usage, balance] = await Promise.all([
        this.getLicenseUsageSummary(tx, lic.tenantId),
        computeBalanceTx(tx, lic.tenantId, lic.contract.id, lic.contract.finalPayablePaise),
      ]);
      const { contract, clinic, ...restLic } = lic;
      return {
        ...serializeLicense(restLic),
        clinicName: clinic.name,
        contractNumber: contract.contractNumber,
        contractStatus: contract.status,
        usage,
        preSuspensionSummary: {
          contractStatus: contract.status,
          outstandingPaise: paiseToJson(balance.outstandingPaise),
          paymentStatus: balance.paymentStatus,
          activeCounts: usage,
          notice: 'Suspension is manual only. Expired licenses remain accessible until a Super Admin explicitly suspends them.',
        },
      };
    });
  }

  async transitionLicense(actor: Actor, id: string, toStatus: LicenseStatus, input: {
    reason?: string;
    validUntil?: string;
    doctorLimit?: number | null;
    branchLimit?: number | null;
    staffLimit?: number | null;
    storageLimitMb?: number | null;
    messageAllowance?: number | null;
    appointmentLimit?: number | null;
  }) {
    return this.db.platform(actor.userId, async (tx) => {
      const lic = await tx.clinicLicense.findUnique({ where: { id } });
      if (!lic) throw AppError.notFound('Clinic license');

      const allowed = LICENSE_TRANSITIONS[lic.status];
      if (!allowed.includes(toStatus) && !(toStatus === lic.status && input.validUntil)) {
        throw AppError.conflict('INVALID_LICENSE_TRANSITION', `Cannot transition license from ${lic.status} to ${toStatus}.`);
      }
      if ((toStatus === 'SUSPENDED' || toStatus === 'REVOKED') && !input.reason?.trim()) {
        throw AppError.badRequest('REASON_REQUIRED', 'A written reason is required to suspend or revoke a license.');
      }

      const now = new Date();
      const updated = await tx.clinicLicense.update({
        where: { id },
        data: {
          status: toStatus,
          ...(toStatus === 'ACTIVE' && !lic.activationDate ? { activationDate: now } : {}),
          ...(toStatus === 'ACTIVE' && lic.status === 'SUSPENDED' ? {
            reactivatedBy: actor.userId,
            reactivatedAt: now,
            reactivationReason: input.reason?.trim() ?? 'Manually reactivated by Super Admin',
          } : {}),
          ...(toStatus === 'SUSPENDED' ? {
            suspendedBy: actor.userId,
            suspendedAt: now,
            suspensionReason: input.reason?.trim() ?? null,
          } : {}),
          ...(input.validUntil ? { validUntil: new Date(`${input.validUntil}T00:00:00.000Z`) } : {}),
          ...(input.doctorLimit !== undefined ? { doctorLimit: input.doctorLimit } : {}),
          ...(input.branchLimit !== undefined ? { branchLimit: input.branchLimit } : {}),
          ...(input.staffLimit !== undefined ? { staffLimit: input.staffLimit } : {}),
          ...(input.storageLimitMb !== undefined ? { storageLimitMb: input.storageLimitMb } : {}),
          ...(input.messageAllowance !== undefined ? { messageAllowance: input.messageAllowance } : {}),
          ...(input.appointmentLimit !== undefined ? { appointmentLimit: input.appointmentLimit } : {}),
        },
      });

      const action = toStatus === 'SUSPENDED'
        ? 'MANUAL_SUSPEND'
        : toStatus === 'ACTIVE' && lic.status === 'SUSPENDED'
          ? 'MANUAL_REACTIVATE'
          : toStatus === 'ACTIVE'
            ? 'ACTIVATED'
            : toStatus === 'REVOKED'
              ? 'REVOKED'
              : 'EXTENDED';

      await tx.licenseHistory.create({
        data: {
          tenantId: lic.tenantId,
          licenseId: lic.id,
          fromStatus: lic.status,
          toStatus,
          action,
          actorId: actor.userId,
          actorName: actor.name,
          reason: input.reason?.trim() ?? null,
        },
      });
      await tx.contractAuditLog.create({
        data: {
          tenantId: lic.tenantId,
          contractId: lic.contractId,
          action: `LICENSE_${action}`,
          actorId: actor.userId,
          actorName: actor.name,
          actorRole: 'SUPER_ADMIN',
          metadata: { licenseReference: lic.licenseReference, fromStatus: lic.status, toStatus, reason: input.reason?.trim() ?? null },
        },
      });
      return serializeLicense(updated);
    });
  }

  async getClinicLicense(ctx: ClinicContext) {
    return this.db.tenant(ctx, async (tx) => {
      const lic = await tx.clinicLicense.findFirst({
        where: { tenantId: ctx.tenantId },
        orderBy: [{ createdAt: 'desc' }],
        include: {
          contract: { select: { contractNumber: true, status: true, startDate: true, endDate: true } },
          entitlements: true,
        },
      });
      const usage = await this.getLicenseUsageSummary(tx, ctx.tenantId);
      if (!lic) return { license: null, usage };
      return {
        license: {
          ...serializeLicense(lic),
          contractNumber: lic.contract.contractNumber,
          contractStatus: lic.contract.status,
        },
        usage,
      };
    });
  }

  // ---------------------------------------------------------------------------
  // Renewals & Audit Logs
  // ---------------------------------------------------------------------------

  async listPlatformRenewals(userId: string) {
    return this.db.platform(userId, async (tx) => {
      const [requests, expiringContracts] = await Promise.all([
        tx.contractRenewalRequest.findMany({
          orderBy: [{ createdAt: 'desc' }],
          include: {
            clinic: { select: { name: true, slug: true } },
            contract: { select: { contractNumber: true, status: true, endDate: true, finalPayablePaise: true } },
          },
        }),
        tx.clinicContract.findMany({
          where: { status: { in: ['EXPIRING_SOON', 'EXPIRED', 'RENEWAL_PENDING'] } },
          orderBy: [{ endDate: 'asc' }],
          include: { clinic: { select: { name: true, slug: true } } },
        }),
      ]);
      return {
        requests: requests.map(({ contract, clinic, ...r }) => ({
          ...r,
          clinicName: clinic.name,
          contractNumber: contract.contractNumber,
          contractStatus: contract.status,
          contractEndDate: contract.endDate.toISOString().slice(0, 10),
          contractAmountPaise: paiseToJson(contract.finalPayablePaise),
        })),
        expiringContracts: expiringContracts.map((c) => ({
          id: c.id,
          tenantId: c.tenantId,
          clinicName: c.clinic.name,
          contractNumber: c.contractNumber,
          status: c.status,
          endDate: c.endDate.toISOString().slice(0, 10),
          finalPayablePaise: paiseToJson(c.finalPayablePaise),
        })),
      };
    });
  }

  async reviewRenewalRequest(actor: Actor, id: string, input: { decision: 'APPROVED' | 'REJECTED'; reviewNote?: string }) {
    return this.db.platform(actor.userId, async (tx) => {
      const req = await tx.contractRenewalRequest.findUnique({ where: { id } });
      if (!req) throw AppError.notFound('Renewal request');
      if (req.status !== 'PENDING') {
        throw AppError.conflict('RENEWAL_ALREADY_REVIEWED', 'This renewal request has already been processed.');
      }
      const updated = await tx.contractRenewalRequest.update({
        where: { id },
        data: {
          status: input.decision,
          reviewedBy: actor.userId,
          reviewedAt: new Date(),
          reviewNote: input.reviewNote?.trim() ?? null,
        },
      });
      await tx.contractAuditLog.create({
        data: {
          tenantId: req.tenantId,
          contractId: req.contractId,
          action: `RENEWAL_REQUEST_${input.decision}`,
          actorId: actor.userId,
          actorName: actor.name,
          actorRole: 'SUPER_ADMIN',
          metadata: { renewalRequestId: id, note: input.reviewNote?.trim() ?? null },
        },
      });
      return updated;
    });
  }

  async listAuditLogs(userId: string, filters: { tenantId?: string; kind?: 'contract' | 'financial' } = {}) {
    return this.db.platform(userId, async (tx) => {
      const where = filters.tenantId ? { tenantId: filters.tenantId } : {};
      const [contractLogs, financialLogs] = await Promise.all([
        filters.kind === 'financial' ? Promise.resolve([]) : tx.contractAuditLog.findMany({ where, orderBy: [{ createdAt: 'desc' }], take: 150 }),
        filters.kind === 'contract' ? Promise.resolve([]) : tx.financialAuditLog.findMany({ where, orderBy: [{ createdAt: 'desc' }], take: 150 }),
      ]);
      return {
        contractLogs,
        financialLogs: financialLogs.map((l) => ({ ...l, amountPaise: paiseToJson(l.amountPaise) })),
      };
    });
  }

  // ---------------------------------------------------------------------------
  // Financial & Contract Reporting (distinguishing Contract Value vs Invoiced vs Collected vs Outstanding)
  // ---------------------------------------------------------------------------

  async getRevenueReport(userId: string, format?: 'csv') {
    return this.db.platform(userId, async (tx) => {
      const [contracts, invoices, verifiedPayments, refunds, creditNotes, pendingPayments, licenses] = await Promise.all([
        tx.clinicContract.findMany({
          include: { clinic: { select: { name: true } } },
        }),
        tx.invoice.aggregate({ _sum: { totalPayablePaise: true, taxAmountPaise: true } }),
        tx.payment.aggregate({
          where: { status: { in: ['VERIFIED', 'PARTIALLY_REFUNDED', 'REFUNDED'] } },
          _sum: { amountPaise: true },
        }),
        tx.refund.aggregate({ where: { status: 'PROCESSED' }, _sum: { amountPaise: true } }),
        tx.creditNote.aggregate({ _sum: { amountPaise: true } }),
        tx.payment.aggregate({
          where: { status: { in: ['SUBMITTED', 'PENDING_VERIFICATION'] } },
          _sum: { amountPaise: true },
          _count: { _all: true },
        }),
        tx.clinicLicense.groupBy({ by: ['status'], _count: { _all: true } }),
      ]);

      const contractValuePaise = contracts
        .filter((c) => c.status !== 'TERMINATED' && c.status !== 'DRAFT')
        .reduce((acc, c) => acc + c.finalPayablePaise, 0n);
      const invoicedPaise = invoices._sum.totalPayablePaise ?? 0n;
      const totalTaxInvoicedPaise = invoices._sum.taxAmountPaise ?? 0n;
      const grossCollectedPaise = verifiedPayments._sum.amountPaise ?? 0n;
      const totalRefundedPaise = refunds._sum.amountPaise ?? 0n;
      const totalCreditsPaise = creditNotes._sum.amountPaise ?? 0n;
      const netCollectedPaise = grossCollectedPaise > totalRefundedPaise ? grossCollectedPaise - totalRefundedPaise : 0n;
      const netPayablePaise = contractValuePaise > totalCreditsPaise ? contractValuePaise - totalCreditsPaise : 0n;
      const outstandingPaise = netPayablePaise > netCollectedPaise ? netPayablePaise - netCollectedPaise : 0n;

      const byStatus: Record<string, number> = {};
      for (const c of contracts) byStatus[c.status] = (byStatus[c.status] ?? 0) + 1;

      const licenseStatusCounts: Record<string, number> = {};
      for (const l of licenses) licenseStatusCounts[l.status] = l._count._all;

      // Monthly verified cash collection (last 12 months by paymentDate).
      const paymentsRows = await tx.payment.findMany({
        where: { status: { in: ['VERIFIED', 'PARTIALLY_REFUNDED', 'REFUNDED'] } },
        select: { paymentDate: true, amountPaise: true },
      });
      const monthlyMap = new Map<string, bigint>();
      for (const p of paymentsRows) {
        const key = p.paymentDate.toISOString().slice(0, 7);
        monthlyMap.set(key, (monthlyMap.get(key) ?? 0n) + p.amountPaise);
      }
      const monthlyCollections = [...monthlyMap.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([month, amountPaise]) => ({ month, amountPaise: paiseToJson(amountPaise) }));

      const summary = {
        totalContracts: contracts.length,
        activeContracts: (byStatus.ACTIVE ?? 0) + (byStatus.EXPIRING_SOON ?? 0),
        expiringSoonContracts: byStatus.EXPIRING_SOON ?? 0,
        expiredContracts: byStatus.EXPIRED ?? 0,
        suspendedContracts: byStatus.SUSPENDED ?? 0,
        contractValuePaise: paiseToJson(contractValuePaise),
        invoicedPaise: paiseToJson(invoicedPaise),
        totalTaxInvoicedPaise: paiseToJson(totalTaxInvoicedPaise),
        grossCollectedPaise: paiseToJson(grossCollectedPaise),
        totalRefundedPaise: paiseToJson(totalRefundedPaise),
        totalCreditsPaise: paiseToJson(totalCreditsPaise),
        netCollectedPaise: paiseToJson(netCollectedPaise),
        outstandingPaise: paiseToJson(outstandingPaise),
        pendingVerificationCount: pendingPayments._count._all,
        pendingVerificationPaise: paiseToJson(pendingPayments._sum.amountPaise ?? 0n),
        contractStatusCounts: byStatus,
        licenseStatusCounts,
        monthlyCollections,
        disclaimer: 'Contract Value, Invoiced Amount, Collected Cash, and Outstanding Balance are reported separately. Tax figures require qualified CA review.',
      };

      if (format === 'csv') {
        return {
          csv: toCsv(
            ['Metric', 'Amount (INR paise)', 'Count'],
            [
              ['Contract Value (excl. draft/terminated)', summary.contractValuePaise, summary.totalContracts],
              ['Total Invoiced', summary.invoicedPaise, ''],
              ['Total Tax Invoiced', summary.totalTaxInvoicedPaise, ''],
              ['Gross Collected', summary.grossCollectedPaise, ''],
              ['Total Refunded', summary.totalRefundedPaise, ''],
              ['Total Credit Notes', summary.totalCreditsPaise, ''],
              ['Net Collected', summary.netCollectedPaise, ''],
              ['Outstanding Balance', summary.outstandingPaise, ''],
              ['Pending Verification', summary.pendingVerificationPaise, summary.pendingVerificationCount],
            ],
          ),
        };
      }
      return summary;
    });
  }

  async getOutstandingReport(userId: string, format?: 'csv') {
    return this.db.platform(userId, async (tx) => {
      const contracts = await tx.clinicContract.findMany({
        where: { status: { notIn: ['DRAFT', 'TERMINATED'] } },
        orderBy: [{ endDate: 'asc' }],
        include: { clinic: { select: { name: true, slug: true } } },
      });
      const rows = [];
      for (const c of contracts) {
        const b = await computeBalanceTx(tx, c.tenantId, c.id, c.finalPayablePaise);
        if (b.outstandingPaise > 0n) {
          rows.push({
            contractId: c.id,
            contractNumber: c.contractNumber,
            clinicName: c.clinic.name,
            status: c.status,
            endDate: c.endDate.toISOString().slice(0, 10),
            finalPayablePaise: paiseToJson(b.finalPayablePaise),
            netCollectedPaise: paiseToJson(b.netCollectedPaise),
            outstandingPaise: paiseToJson(b.outstandingPaise),
            paymentStatus: b.paymentStatus,
          });
        }
      }
      if (format === 'csv') {
        return {
          csv: toCsv(
            ['Contract Number', 'Clinic', 'Status', 'End Date', 'Payable (paise)', 'Collected (paise)', 'Outstanding (paise)', 'Payment Status'],
            rows.map((r) => [r.contractNumber, r.clinicName, r.status, r.endDate, r.finalPayablePaise, r.netCollectedPaise, r.outstandingPaise, r.paymentStatus]),
          ),
        };
      }
      return { rows, totalOutstandingPaise: rows.reduce((a, r) => a + (r.outstandingPaise ?? 0), 0) };
    });
  }

  async getPaymentsReport(userId: string, format?: 'csv') {
    return this.db.platform(userId, async (tx) => {
      const rows = await tx.payment.findMany({
        orderBy: [{ paymentDate: 'desc' }],
        include: {
          clinic: { select: { name: true } },
          contract: { select: { contractNumber: true } },
        },
      });
      const items = rows.map((p) => ({
        id: p.id,
        contractNumber: p.contract.contractNumber,
        clinicName: p.clinic.name,
        channel: p.channel,
        method: p.method,
        status: p.status,
        amountPaise: paiseToJson(p.amountPaise),
        paymentDate: p.paymentDate.toISOString().slice(0, 10),
        transactionReference: p.transactionReference,
      }));
      if (format === 'csv') {
        return {
          csv: toCsv(
            ['Payment ID', 'Contract', 'Clinic', 'Channel', 'Method', 'Status', 'Amount (paise)', 'Date', 'Ref'],
            items.map((r) => [r.id, r.contractNumber, r.clinicName, r.channel, r.method, r.status, r.amountPaise, r.paymentDate, r.transactionReference ?? '']),
          ),
        };
      }
      return { rows: items };
    });
  }
}
