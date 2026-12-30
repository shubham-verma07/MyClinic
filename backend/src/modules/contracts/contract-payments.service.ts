import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Actor, ClinicContext } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import type { Env } from '../../config/env.js';
import { DbService } from '../../database/db.service.js';
import type { PaymentMethod } from '../../generated/prisma/enums.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { PAYMENT_TRANSITIONS, paiseToJson } from './contract-math.js';
import { computeBalanceTx, nextContractDocNumber } from './contract-core.service.js';

export function verifyRazorpaySignature(payload: string | Buffer, signatureHex: string, secret: string): boolean {
  if (!signatureHex || !secret) return false;
  const expected = createHmac('sha256', secret).update(payload).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signatureHex.trim(), 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

@Injectable()
export class ContractPaymentsService {
  constructor(
    private readonly db: DbService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  private serializePayment<T extends { amountPaise: bigint; paymentDate: Date }>(p: T) {
    return {
      ...p,
      amountPaise: paiseToJson(p.amountPaise),
      paymentDate: p.paymentDate.toISOString().slice(0, 10),
    };
  }

  async recordManualPayment(actor: Actor, input: {
    contractId: string;
    amountPaise: number;
    method: Exclude<PaymentMethod, 'RAZORPAY_ONLINE'>;
    paymentDate: string;
    transactionReference?: string | null;
    bankReference?: string | null;
    utrNumber?: string | null;
    chequeReference?: string | null;
    proofDocumentId?: string | null;
    idempotencyKey?: string | null;
    notes?: string | null;
  }) {
    if (!Number.isInteger(input.amountPaise) || input.amountPaise <= 0) {
      throw AppError.badRequest('INVALID_AMOUNT', 'Payment amount must be a positive integer in paise.');
    }
    return this.db.platform(actor.userId, async (tx) => {
      if (input.idempotencyKey) {
        const dup = await tx.payment.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
        if (dup) return this.serializePayment(dup);
      }
      const contract = await tx.clinicContract.findUnique({
        where: { id: input.contractId },
        select: { id: true, tenantId: true, contractNumber: true },
      });
      if (!contract) throw AppError.notFound('Contract');

      const payment = await tx.payment.create({
        data: {
          tenantId: contract.tenantId,
          contractId: contract.id,
          channel: 'MANUAL',
          method: input.method,
          // Uploaded proof NEVER auto-verifies a payment!
          status: 'PENDING_VERIFICATION',
          amountPaise: BigInt(input.amountPaise),
          paymentDate: new Date(`${input.paymentDate}T00:00:00.000Z`),
          transactionReference: input.transactionReference?.trim() || null,
          bankReference: input.bankReference?.trim() || null,
          utrNumber: input.utrNumber?.trim() || null,
          chequeReference: input.chequeReference?.trim() || null,
          proofDocumentId: input.proofDocumentId ?? null,
          idempotencyKey: input.idempotencyKey ?? null,
          recordedBy: actor.userId,
          recordedRole: 'SUPER_ADMIN',
          notes: input.notes?.trim() || null,
        },
      });
      await tx.financialAuditLog.create({
        data: {
          tenantId: contract.tenantId,
          entityType: 'payment',
          entityId: payment.id,
          action: 'payment.manual_recorded',
          amountPaise: payment.amountPaise,
          actorId: actor.userId,
          actorName: actor.name,
          metadata: { method: input.method, contractNumber: contract.contractNumber },
        },
      });
      return this.serializePayment(payment);
    });
  }

  async submitClinicPaymentProof(ctx: ClinicContext, input: {
    amountPaise: number;
    method: Exclude<PaymentMethod, 'RAZORPAY_ONLINE'>;
    paymentDate: string;
    transactionReference?: string | null;
    utrNumber?: string | null;
    chequeReference?: string | null;
    proofDocumentId?: string | null;
    notes?: string | null;
  }) {
    if (!Number.isInteger(input.amountPaise) || input.amountPaise <= 0) {
      throw AppError.badRequest('INVALID_AMOUNT', 'Payment amount must be a positive integer in paise.');
    }
    return this.db.tenant(ctx, async (tx) => {
      const contract = await tx.clinicContract.findFirst({
        where: { tenantId: ctx.tenantId },
        orderBy: { createdAt: 'desc' },
        select: { id: true },
      });
      if (!contract) throw AppError.notFound('Contract');
      const payment = await tx.payment.create({
        data: {
          tenantId: ctx.tenantId,
          contractId: contract.id,
          channel: 'MANUAL',
          method: input.method,
          // Strictly PENDING_VERIFICATION — clinic admins CANNOT verify their own payment!
          status: 'PENDING_VERIFICATION',
          amountPaise: BigInt(input.amountPaise),
          paymentDate: new Date(`${input.paymentDate}T00:00:00.000Z`),
          transactionReference: input.transactionReference?.trim() || null,
          utrNumber: input.utrNumber?.trim() || null,
          chequeReference: input.chequeReference?.trim() || null,
          proofDocumentId: input.proofDocumentId ?? null,
          recordedBy: ctx.userId,
          recordedRole: 'CLINIC_ADMIN',
          notes: input.notes?.trim() || null,
        },
      });
      return this.serializePayment(payment);
    });
  }

  async verifyPayment(actor: Actor, id: string, notes?: string) {
    return this.db.platform(actor.userId, async (tx) => {
      const p = await tx.payment.findUnique({
        where: { id },
        include: { contract: { select: { id: true, tenantId: true, contractNumber: true, clinicLegalName: true, finalPayablePaise: true } } },
      });
      if (!p) throw AppError.notFound('Payment');
      if (!PAYMENT_TRANSITIONS[p.status].includes('VERIFIED')) {
        throw AppError.conflict('INVALID_PAYMENT_TRANSITION', `Cannot verify payment in status ${p.status}.`);
      }

      const updated = await tx.payment.update({ where: { id }, data: { status: 'VERIFIED' } });
      await tx.paymentVerification.create({
        data: {
          tenantId: p.tenantId,
          paymentId: p.id,
          decision: 'VERIFIED',
          verifiedBy: actor.userId,
          verifierName: actor.name,
          notes: notes?.trim() || null,
        },
      });
      await tx.paymentAllocation.create({
        data: {
          tenantId: p.tenantId,
          paymentId: p.id,
          contractId: p.contractId,
          amountPaise: p.amountPaise,
        },
      });

      const balance = await computeBalanceTx(tx, p.tenantId, p.contractId, p.contract.finalPayablePaise);
      const year = p.paymentDate.getUTCFullYear();
      const receiptNumber = await nextContractDocNumber(tx, 'MC-RCP', year);
      const receipt = await tx.paymentReceipt.create({
        data: {
          tenantId: p.tenantId,
          contractId: p.contractId,
          paymentId: p.id,
          receiptNumber,
          clinicLegalName: p.contract.clinicLegalName,
          contractNumber: p.contract.contractNumber,
          amountReceivedPaise: p.amountPaise,
          remainingBalancePaise: balance.outstandingPaise,
          paymentMethod: p.method,
          transactionReference: p.transactionReference ?? p.utrNumber ?? p.razorpayPaymentId ?? null,
          paymentDate: p.paymentDate,
          receivedBy: actor.name,
        },
      });
      await tx.financialAuditLog.create({
        data: {
          tenantId: p.tenantId,
          entityType: 'payment',
          entityId: p.id,
          action: 'payment.verified',
          amountPaise: p.amountPaise,
          actorId: actor.userId,
          actorName: actor.name,
          metadata: { receiptNumber },
        },
      });
      // NOTE: Verification updates financial records & issues receipt ONLY.
      // It intentionally does NOT auto-activate or auto-renew the contract!
      return {
        payment: this.serializePayment(updated),
        receipt: {
          ...receipt,
          amountReceivedPaise: paiseToJson(receipt.amountReceivedPaise),
          remainingBalancePaise: paiseToJson(receipt.remainingBalancePaise),
          paymentDate: receipt.paymentDate.toISOString().slice(0, 10),
        },
        balance: {
          outstandingPaise: paiseToJson(balance.outstandingPaise),
          verifiedPaidPaise: paiseToJson(balance.verifiedPaidPaise),
          paymentStatus: balance.paymentStatus,
        },
      };
    });
  }

  async rejectPayment(actor: Actor, id: string, notes: string) {
    return this.db.platform(actor.userId, async (tx) => {
      const p = await tx.payment.findUnique({ where: { id } });
      if (!p) throw AppError.notFound('Payment');
      if (!PAYMENT_TRANSITIONS[p.status].includes('REJECTED')) {
        throw AppError.conflict('INVALID_PAYMENT_TRANSITION', `Cannot reject payment in status ${p.status}.`);
      }
      const updated = await tx.payment.update({ where: { id }, data: { status: 'REJECTED' } });
      await tx.paymentVerification.create({
        data: { tenantId: p.tenantId, paymentId: p.id, decision: 'REJECTED', verifiedBy: actor.userId, verifierName: actor.name, notes: notes.trim() },
      });
      await tx.financialAuditLog.create({
        data: { tenantId: p.tenantId, entityType: 'payment', entityId: p.id, action: 'payment.rejected', amountPaise: p.amountPaise, actorId: actor.userId, actorName: actor.name, metadata: { notes: notes.trim() } },
      });
      return this.serializePayment(updated);
    });
  }

  async refundPayment(actor: Actor, id: string, amountPaise: number, reason: string) {
    if (!Number.isInteger(amountPaise) || amountPaise <= 0) {
      throw AppError.badRequest('INVALID_AMOUNT', 'Refund amount must be positive integer paise.');
    }
    return this.db.platform(actor.userId, async (tx) => {
      const p = await tx.payment.findUnique({ where: { id }, include: { refunds: true } });
      if (!p) throw AppError.notFound('Payment');
      if (p.status !== 'VERIFIED' && p.status !== 'PARTIALLY_REFUNDED') {
        throw AppError.conflict('REFUND_NOT_ALLOWED', 'Only verified payments can be refunded.');
      }
      const alreadyRefunded = p.refunds
        .filter((r) => r.status === 'PROCESSED' || r.status === 'PENDING')
        .reduce((s, r) => s + r.amountPaise, 0n);
      const refundAmt = BigInt(amountPaise);
      if (alreadyRefunded + refundAmt > p.amountPaise) {
        throw AppError.conflict('REFUND_EXCEEDS_PAYMENT', 'Total refunds cannot exceed the original payment amount.');
      }
      const newTotal = alreadyRefunded + refundAmt;
      const newStatus = newTotal === p.amountPaise ? 'REFUNDED' : 'PARTIALLY_REFUNDED';

      const refund = await tx.refund.create({
        data: {
          tenantId: p.tenantId,
          contractId: p.contractId,
          paymentId: p.id,
          amountPaise: refundAmt,
          reason: reason.trim(),
          status: 'PROCESSED',
          approvedBy: actor.userId,
          processedAt: new Date(),
        },
      });
      await tx.payment.update({ where: { id: p.id }, data: { status: newStatus } });
      await tx.financialAuditLog.create({
        data: { tenantId: p.tenantId, entityType: 'refund', entityId: refund.id, action: 'payment.refunded', amountPaise: refundAmt, actorId: actor.userId, actorName: actor.name, metadata: { paymentId: p.id, reason: reason.trim() } },
      });
      return { ...refund, amountPaise: paiseToJson(refund.amountPaise), paymentStatus: newStatus };
    });
  }

  async listPlatformPayments(userId: string, contractId?: string) {
    const rows = await this.db.platform(userId, (tx) =>
      tx.payment.findMany({
        where: contractId ? { contractId } : undefined,
        include: {
          contract: { select: { contractNumber: true, clinicLegalName: true } },
          receipt: { select: { id: true, receiptNumber: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: 200,
      }),
    );
    return rows.map((p) => this.serializePayment(p));
  }

  async getPlatformPayment(userId: string, id: string) {
    const p = await this.db.platform(userId, (tx) =>
      tx.payment.findUnique({
        where: { id },
        include: {
          contract: { select: { contractNumber: true, clinicLegalName: true } },
          verifications: { orderBy: { createdAt: 'desc' } },
          refunds: { orderBy: { createdAt: 'desc' } },
          receipt: true,
        },
      }),
    );
    if (!p) throw AppError.notFound('Payment');
    return {
      ...this.serializePayment(p),
      refunds: p.refunds.map((r) => ({ ...r, amountPaise: paiseToJson(r.amountPaise) })),
      receipt: p.receipt
        ? {
            ...p.receipt,
            amountReceivedPaise: paiseToJson(p.receipt.amountReceivedPaise),
            remainingBalancePaise: paiseToJson(p.receipt.remainingBalancePaise),
            paymentDate: p.receipt.paymentDate.toISOString().slice(0, 10),
          }
        : null,
    };
  }

  async listClinicPayments(ctx: ClinicContext) {
    const rows = await this.db.tenant(ctx, (tx) =>
      tx.payment.findMany({
        where: { tenantId: ctx.tenantId },
        include: { receipt: { select: { id: true, receiptNumber: true } } },
        orderBy: { createdAt: 'desc' },
      }),
    );
    return rows.map((p) => this.serializePayment(p));
  }

  // --- Razorpay Online Payment (Orders + HMAC Signature Verification + Raw Webhook) ---
  async createRazorpayOrder(ctx: ClinicContext, input: { contractId?: string; amountPaise: number }) {
    const keyId = this.config.get('RAZORPAY_KEY_ID', { infer: true });
    const keySecret = this.config.get('RAZORPAY_KEY_SECRET', { infer: true });
    const mode = this.config.get('RAZORPAY_MODE', { infer: true });
    const apiBase = this.config.get('RAZORPAY_API_BASE_URL', { infer: true });
    if (!keyId || !keySecret) {
      throw AppError.conflict('RAZORPAY_NOT_CONFIGURED', 'Razorpay sandbox credentials are not configured on this server.');
    }
    if (!Number.isInteger(input.amountPaise) || input.amountPaise <= 0) {
      throw AppError.badRequest('INVALID_AMOUNT', 'Payment amount must be positive integer paise.');
    }

    const contract = await this.db.tenant(ctx, (tx) =>
      tx.clinicContract.findFirst({
        where: { tenantId: ctx.tenantId, ...(input.contractId ? { id: input.contractId } : {}) },
        orderBy: { createdAt: 'desc' },
        select: { id: true, contractNumber: true, currency: true, finalPayablePaise: true },
      }),
    );
    if (!contract) throw AppError.notFound('Contract');

    const receipt = `rcpt_${contract.contractNumber}_${randomUUID().slice(0, 6)}`.slice(0, 40);
    const authHeader = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
    const resp = await fetch(`${apiBase}/v1/orders`, {
      method: 'POST',
      headers: { Authorization: `Basic ${authHeader}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        amount: input.amountPaise,
        currency: contract.currency,
        receipt,
        notes: { contractId: contract.id, contractNumber: contract.contractNumber, mode },
      }),
    });
    if (!resp.ok) {
      throw AppError.conflict('RAZORPAY_ORDER_FAILED', 'Could not create Razorpay payment order.');
    }
    const order = (await resp.json()) as { id: string; amount: number; currency: string };
    if (order.amount !== input.amountPaise) {
      throw AppError.conflict('AMOUNT_MISMATCH', 'Razorpay order amount did not match the requested amount.');
    }

    const payment = await this.db.tenant(ctx, (tx) =>
      tx.payment.create({
        data: {
          tenantId: ctx.tenantId,
          contractId: contract.id,
          channel: 'RAZORPAY',
          method: 'RAZORPAY_ONLINE',
          status: 'SUBMITTED',
          amountPaise: BigInt(order.amount),
          currency: order.currency,
          paymentDate: new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`),
          razorpayOrderId: order.id,
          recordedBy: ctx.userId,
          recordedRole: 'CLINIC_ADMIN',
        },
      }),
    );
    // Never expose keySecret to frontend! Only publishable keyId + orderId.
    return {
      paymentId: payment.id,
      orderId: order.id,
      amountPaise: order.amount,
      currency: order.currency,
      keyId,
      mode,
    };
  }

  async verifyRazorpayCheckout(ctx: ClinicContext, input: {
    razorpayOrderId: string;
    razorpayPaymentId: string;
    razorpaySignature: string;
  }) {
    const keySecret = this.config.get('RAZORPAY_KEY_SECRET', { infer: true });
    if (!keySecret) {
      throw AppError.conflict('RAZORPAY_NOT_CONFIGURED', 'Razorpay credentials are not configured.');
    }
    const signedPayload = `${input.razorpayOrderId}|${input.razorpayPaymentId}`;
    if (!verifyRazorpaySignature(signedPayload, input.razorpaySignature, keySecret)) {
      throw AppError.forbidden('INVALID_PAYMENT_SIGNATURE', 'Razorpay payment signature verification failed.');
    }
    // Check order belongs to this clinic & transition via platform lookup inside DB scope check!
    const existing = await this.db.tenant(ctx, (tx) =>
      tx.payment.findFirst({ where: { tenantId: ctx.tenantId, razorpayOrderId: input.razorpayOrderId } }),
    );
    if (!existing) throw AppError.notFound('Payment order');

    // Mark PENDING_VERIFICATION via webhook or authorized finance verification — do NOT auto-activate contract!
    return {
      verified: true,
      orderId: input.razorpayOrderId,
      paymentId: input.razorpayPaymentId,
      message: 'Signature verified. Payment confirmation is finalized via webhook / authorized reconciliation and never auto-activates a contract.',
    };
  }

  async handleRazorpayWebhook(rawBody: Buffer | undefined, signature: string | undefined, eventIdHeader: string | undefined, body: Record<string, unknown>) {
    const secret = this.config.get('RAZORPAY_WEBHOOK_SECRET', { infer: true });
    if (!secret) throw AppError.conflict('RAZORPAY_NOT_CONFIGURED', 'Razorpay webhook secret is not configured.');
    if (!rawBody || !signature || !verifyRazorpaySignature(rawBody, signature, secret)) {
      throw AppError.forbidden('INVALID_WEBHOOK_SIGNATURE', 'Invalid Razorpay webhook signature.');
    }
    const eventType = String(body.event ?? 'unknown');
    const entity = ((body.payload as Record<string, Record<string, Record<string, unknown>>> | undefined)?.payment?.entity) ?? {};
    const orderId = typeof entity.order_id === 'string' ? entity.order_id : null;
    const rzpPaymentId = typeof entity.id === 'string' ? entity.id : null;
    const paidAmount = typeof entity.amount === 'number' ? BigInt(entity.amount) : null;
    const providerEventId = eventIdHeader?.trim() || `${eventType}:${orderId ?? ''}:${rzpPaymentId ?? ''}`;

    return this.db.auth(async (tx) => {
      const inserted = await tx.paymentWebhookEvent.createMany({
        data: [{
          provider: 'RAZORPAY',
          providerEventId,
          eventType,
          orderId,
          paymentId: rzpPaymentId,
          signatureValid: true,
          processed: false,
          payload: body as Prisma.InputJsonValue,
        }],
        skipDuplicates: true,
      });
      if (inserted.count === 0) {
        return { duplicate: true, processed: false };
      }

      if (!orderId) return { duplicate: false, processed: true };
      const [hit] = await tx.$queryRaw<{ payment_id: string; tenant_id: string; contract_id: string; amount_paise: bigint; status: string }[]>`
        SELECT payment_id, tenant_id, contract_id, amount_paise, status
        FROM app.lookup_razorpay_order(${orderId})
      `;
      if (!hit) return { duplicate: false, processed: true, unmatchedOrder: true };

      if (paidAmount !== null && paidAmount !== hit.amount_paise) {
        throw AppError.conflict('AMOUNT_MISMATCH', 'Webhook payment amount does not match the recorded order.');
      }

      await tx.$executeRaw`SELECT set_config('app.scope', 'platform', true)`;
      if (eventType === 'payment.captured' && rzpPaymentId && (hit.status === 'SUBMITTED' || hit.status === 'PENDING_VERIFICATION')) {
        await tx.payment.update({
          where: { id: hit.payment_id },
          data: { status: 'VERIFIED', razorpayPaymentId: rzpPaymentId },
        });
        await tx.paymentAllocation.create({
          data: { tenantId: hit.tenant_id, paymentId: hit.payment_id, contractId: hit.contract_id, amountPaise: hit.amount_paise },
        });
        const contract = await tx.clinicContract.findUniqueOrThrow({ where: { id: hit.contract_id } });
        const balance = await computeBalanceTx(tx, hit.tenant_id, hit.contract_id, contract.finalPayablePaise);
        const receiptNumber = await nextContractDocNumber(tx, 'MC-RCP', new Date().getUTCFullYear());
        await tx.paymentReceipt.createMany({
          data: [{
            id: randomUUID(),
            tenantId: hit.tenant_id,
            contractId: hit.contract_id,
            paymentId: hit.payment_id,
            receiptNumber,
            clinicLegalName: contract.clinicLegalName,
            contractNumber: contract.contractNumber,
            amountReceivedPaise: hit.amount_paise,
            remainingBalancePaise: balance.outstandingPaise,
            paymentMethod: 'RAZORPAY_ONLINE',
            transactionReference: rzpPaymentId,
            paymentDate: new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`),
            receivedBy: 'Razorpay Webhook Verified',
          }],
          skipDuplicates: true,
        });
      }
      await tx.paymentWebhookEvent.update({
        where: { providerEventId },
        data: { resolvedTenant: hit.tenant_id, processed: true },
      });
      // Restores auth scope isn't needed right before commit.
      return { duplicate: false, processed: true, orderId, eventType };
    });
  }
}
