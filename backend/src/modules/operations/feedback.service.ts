import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { ClinicContext } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import { DbService, type Tx } from '../../database/db.service.js';
import type { FeedbackFollowUpStatus, FeedbackSentiment } from '../../generated/prisma/enums.js';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../notifications/outbox.service.js';
import { getConsentState } from '../privacy/consent.js';
import { actorAccessOf, assertBranchAllowed } from '../appointments/appointment-visibility.js';
import { settingsOf } from '../scheduling/settings.js';

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function sentimentFromRating(rating: number): FeedbackSentiment {
  if (rating >= 5) return 'EXCELLENT';
  if (rating === 4) return 'GOOD';
  if (rating === 3) return 'AVERAGE';
  if (rating === 2) return 'POOR';
  return 'VERY_POOR';
}

export function sanitizeFeedbackComment(raw?: string | null): string | null {
  if (!raw) return null;
  let cleaned = '';
  for (const ch of raw) {
    const code = ch.charCodeAt(0);
    if ((code >= 0x20 && code !== 0x7f) || code === 0x09 || code === 0x0a || code === 0x0d) {
      cleaned += ch;
    }
  }
  cleaned = cleaned.trim();
  return cleaned ? cleaned.slice(0, 1000) : null;
}

/**
 * Idempotently schedules post-appointment feedback when an appointment transitions to COMPLETED.
 * Never schedules for PENDING_APPROVAL, REJECTED, CANCELLED, or NO_SHOW.
 */
export async function scheduleFeedbackForCompletedAppointmentTx(
  tx: Tx,
  tenantId: string,
  appointmentId: string,
  now = new Date(),
): Promise<{ scheduled: boolean; token?: string; feedbackId?: string }> {
  const settings = await settingsOf(tx, tenantId);
  if (!settings.feedbackEnabled) return { scheduled: false };

  const appt = await tx.appointment.findFirst({
    where: { id: appointmentId, tenantId, status: 'COMPLETED' },
    select: { id: true, patientId: true, branchId: true, doctorProfileId: true },
  });
  if (!appt) return { scheduled: false };

  const token = randomBytes(24).toString('base64url');
  const scheduledFor = new Date(now.getTime() + Math.max(0, settings.feedbackDelayMinutes) * 60_000);
  const expiresAt = new Date(scheduledFor.getTime() + 7 * 86_400_000);

  const inserted = await tx.patientFeedback.createMany({
    data: [{
      tenantId,
      appointmentId: appt.id,
      patientId: appt.patientId,
      branchId: appt.branchId,
      doctorProfileId: appt.doctorProfileId,
      status: 'SCHEDULED',
      tokenHash: hashToken(token),
      scheduledFor,
      expiresAt,
    }],
    skipDuplicates: true,
  });
  if (inserted.count !== 1) return { scheduled: false };

  const row = await tx.patientFeedback.findUniqueOrThrow({
    where: { tenantId_appointmentId: { tenantId, appointmentId: appt.id } },
    select: { id: true },
  });
  return { scheduled: true, token, feedbackId: row.id };
}

/**
 * Background worker sweep: sends due feedback requests and at most 1 reminder,
 * honoring live patient consent and STOP suppression.
 */
export async function processDueFeedbackForClinic(
  db: DbService,
  audit: AuditService,
  outbox: OutboxService,
  tenantId: string,
  now = new Date(),
): Promise<{ sent: number; reminded: number; skipped: number; expired: number }> {
  const settings = await db.tenant({ tenantId, userId: '' }, (tx) => settingsOf(tx, tenantId));
  let sent = 0;
  let reminded = 0;
  let skipped = 0;

  const expired = await db.tenant({ tenantId, userId: '' }, async (tx) => {
    const res = await tx.patientFeedback.updateMany({
      where: { tenantId, status: { in: ['SCHEDULED', 'SENT', 'REMINDED'] }, expiresAt: { lte: now } },
      data: { status: 'EXPIRED' },
    });
    return res.count;
  });

  if (!settings.feedbackEnabled) return { sent, reminded, skipped, expired };

  const dueSend = await db.tenant({ tenantId, userId: '' }, (tx) =>
    tx.patientFeedback.findMany({
      where: { tenantId, status: 'SCHEDULED', scheduledFor: { lte: now }, expiresAt: { gt: now } },
      take: 100,
    }),
  );

  for (const fb of dueSend) {
    const outcome = await db.tenant({ tenantId, userId: '' }, async (tx) => {
      const consent = await getConsentState(tx, tenantId, fb.patientId, 'APPOINTMENT_MESSAGES');
      if (consent.state !== 'GRANTED') {
        await tx.patientFeedback.updateMany({ where: { id: fb.id, status: 'SCHEDULED' }, data: { status: 'SKIPPED' } });
        return 'skipped' as const;
      }
      const claim = await tx.patientFeedback.updateMany({
        where: { id: fb.id, status: 'SCHEDULED' },
        data: { status: 'SENT', sentAt: now },
      });
      if (claim.count !== 1) return 'noop' as const;
      await outbox.enqueue(tx, {
        tenantId,
        channel: 'WHATSAPP',
        template: 'feedback.requested',
        dedupeKey: `feedback-req:${fb.id}`,
        payload: { feedbackId: fb.id, appointmentId: fb.appointmentId, patientId: fb.patientId, eventType: 'feedback.requested' },
      });
      await audit.record(tx, null, {
        action: 'feedback.requested',
        entityType: 'patient_feedback',
        entityId: fb.id,
        tenantId,
      });
      return 'sent' as const;
    });
    if (outcome === 'sent') sent += 1;
    if (outcome === 'skipped') skipped += 1;
  }

  if (settings.feedbackMaxReminders > 0) {
    const remCutoff = new Date(now.getTime() - Math.max(1, settings.feedbackReminderDelayHours) * 3_600_000);
    const dueRem = await db.tenant({ tenantId, userId: '' }, (tx) =>
      tx.patientFeedback.findMany({
        where: {
          tenantId,
          status: 'SENT',
          reminderCount: { lt: settings.feedbackMaxReminders },
          sentAt: { lte: remCutoff },
          expiresAt: { gt: now },
        },
        take: 100,
      }),
    );

    for (const fb of dueRem) {
      const didRemind = await db.tenant({ tenantId, userId: '' }, async (tx) => {
        const consent = await getConsentState(tx, tenantId, fb.patientId, 'APPOINTMENT_MESSAGES');
        if (consent.state !== 'GRANTED') {
          await tx.patientFeedback.updateMany({ where: { id: fb.id, status: 'SENT' }, data: { status: 'SKIPPED' } });
          return false;
        }
        const claim = await tx.patientFeedback.updateMany({
          where: { id: fb.id, status: 'SENT', reminderCount: { lt: settings.feedbackMaxReminders } },
          data: { status: 'REMINDED', remindedAt: now, reminderCount: { increment: 1 } },
        });
        if (claim.count !== 1) return false;
        await outbox.enqueue(tx, {
          tenantId,
          channel: 'WHATSAPP',
          template: 'feedback.reminder',
          dedupeKey: `feedback-rem:${fb.id}:1`,
          payload: { feedbackId: fb.id, appointmentId: fb.appointmentId, patientId: fb.patientId, eventType: 'feedback.reminder' },
        });
        return true;
      });
      if (didRemind) reminded += 1;
    }
  }

  return { sent, reminded, skipped, expired };
}

export interface SubmitFeedbackInput {
  overallRating: number;
  sentiment?: FeedbackSentiment;
  bookingRating?: number;
  receptionRating?: number;
  waitTimeRating?: number;
  doctorRating?: number;
  comment?: string;
  token?: string;
}

@Injectable()
export class FeedbackService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  async submit(tenantId: string, feedbackId: string, input: SubmitFeedbackInput, opts?: { ctx?: ClinicContext; requireToken?: boolean }) {
    const now = new Date();
    const scope = opts?.ctx ?? { tenantId, userId: '' };
    if (!Number.isInteger(input.overallRating) || input.overallRating < 1 || input.overallRating > 5) {
      throw AppError.badRequest('INVALID_RATING', 'overallRating must be an integer between 1 and 5.');
    }
    return this.db.tenant(scope, async (tx) => {
      const fb = await tx.patientFeedback.findFirst({ where: { id: feedbackId, tenantId } });
      if (!fb) throw AppError.notFound('Feedback request');
      if (opts?.requireToken) {
        if (!input.token) throw AppError.forbidden('INVALID_FEEDBACK_TOKEN', 'A valid feedback token is required.');
        const expected = Buffer.from(fb.tokenHash, 'hex');
        const actual = Buffer.from(hashToken(input.token), 'hex');
        if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
          throw AppError.forbidden('INVALID_FEEDBACK_TOKEN', 'Invalid feedback token.');
        }
      }
      if (fb.status === 'SUBMITTED') throw AppError.conflict('FEEDBACK_ALREADY_SUBMITTED', 'Feedback has already been submitted.');
      if (fb.status === 'EXPIRED' || fb.expiresAt <= now) {
        throw AppError.conflict('FEEDBACK_EXPIRED', 'This feedback request has expired.');
      }

      const sentiment = input.sentiment ?? sentimentFromRating(input.overallRating);
      const isNegative = input.overallRating <= 2 || sentiment === 'POOR' || sentiment === 'VERY_POOR';
      const followUpStatus: FeedbackFollowUpStatus = isNegative ? 'OPEN' : 'NONE';

      const updated = await tx.patientFeedback.update({
        where: { id: fb.id },
        data: {
          status: 'SUBMITTED',
          overallRating: input.overallRating,
          sentiment,
          bookingRating: input.bookingRating ?? null,
          receptionRating: input.receptionRating ?? null,
          waitTimeRating: input.waitTimeRating ?? null,
          doctorRating: input.doctorRating ?? null,
          comment: sanitizeFeedbackComment(input.comment),
          followUpStatus,
          submittedAt: now,
        },
        select: { id: true, status: true, overallRating: true, sentiment: true, followUpStatus: true, submittedAt: true },
      });

      if (isNegative) {
        const admins = await tx.membership.findMany({
          where: { tenantId, status: 'ACTIVE', roles: { has: 'CLINIC_ADMIN' } },
          select: { id: true, userId: true },
        });
        if (admins.length > 0) {
          await tx.notification.createMany({
            data: admins.map((m) => ({
              tenantId,
              recipientUserId: m.userId,
              recipientMembershipId: m.id,
              appointmentId: fb.appointmentId,
              eventType: 'feedback.negative_received',
              severity: 'ALERT' as const,
              title: 'Negative patient feedback received',
              body: `A patient rated their visit ${input.overallRating}/5 (${sentiment}). Open Feedback to review privately.`,
              linkPath: `/c/${tenantId}/feedback`,
              dedupeKey: `neg-fb:${fb.id}:${m.userId}`.slice(0, 160),
            })),
            skipDuplicates: true,
          });
        }
      }

      await this.audit.record(tx, opts?.ctx ?? null, {
        action: 'feedback.submitted',
        entityType: 'patient_feedback',
        entityId: fb.id,
        tenantId,
        metadata: { overallRating: input.overallRating, isNegative },
      });
      return updated;
    });
  }

  async list(ctx: ClinicContext, q: { branchId?: string; doctorId?: string; followUpStatus?: string; status?: string }) {
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      if (q.branchId) assertBranchAllowed(access, q.branchId);
      const rows = await tx.patientFeedback.findMany({
        where: {
          tenantId: ctx.tenantId,
          ...(access.branchIds ? { branchId: { in: access.branchIds } } : {}),
          ...(q.branchId ? { branchId: q.branchId } : {}),
          ...(q.doctorId ? { doctorProfileId: q.doctorId } : {}),
          ...(q.followUpStatus ? { followUpStatus: q.followUpStatus as FeedbackFollowUpStatus } : {}),
          ...(q.status ? { status: q.status as never } : {}),
        },
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: {
          appointment: { select: { id: true, appointmentNumber: true, startsAt: true, branch: { select: { name: true } }, doctorProfile: { select: { membership: { select: { displayName: true } } } } } },
          patient: { select: { fullName: true } },
        },
      });
      return rows.map((r) => ({
        id: r.id,
        appointmentId: r.appointmentId,
        appointmentNumber: r.appointment.appointmentNumber,
        branchName: r.appointment.branch.name,
        doctorName: r.appointment.doctorProfile.membership.displayName,
        patientName: r.patient.fullName,
        status: r.status,
        overallRating: r.overallRating,
        sentiment: r.sentiment,
        bookingRating: r.bookingRating,
        receptionRating: r.receptionRating,
        waitTimeRating: r.waitTimeRating,
        doctorRating: r.doctorRating,
        comment: r.comment,
        followUpStatus: r.followUpStatus,
        internalNote: r.internalNote,
        submittedAt: r.submittedAt?.toISOString() ?? null,
        scheduledFor: r.scheduledFor.toISOString(),
        reminderCount: r.reminderCount,
      }));
    });
  }

  async followUp(ctx: ClinicContext, id: string, status: 'REVIEWED' | 'RESOLVED', internalNote?: string) {
    const now = new Date();
    return this.db.tenant(ctx, async (tx) => {
      const fb = await tx.patientFeedback.findFirst({ where: { id, tenantId: ctx.tenantId } });
      if (!fb) throw AppError.notFound('Feedback');
      const updated = await tx.patientFeedback.update({
        where: { id },
        data: {
          followUpStatus: status,
          internalNote: sanitizeFeedbackComment(internalNote),
          reviewedBy: ctx.membershipId,
          reviewedAt: now,
        },
      });
      await this.audit.record(tx, ctx, {
        action: 'feedback.followed_up',
        entityType: 'patient_feedback',
        entityId: id,
        tenantId: ctx.tenantId,
        metadata: { followUpStatus: status },
      });
      return updated;
    });
  }

  async analytics(ctx: ClinicContext) {
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      const rows = await tx.patientFeedback.findMany({
        where: { tenantId: ctx.tenantId, ...(access.branchIds ? { branchId: { in: access.branchIds } } : {}) },
        include: {
          appointment: {
            select: {
              branch: { select: { id: true, name: true } },
              doctorProfile: { select: { id: true, membership: { select: { displayName: true } } } },
            },
          },
        },
      });

      const submitted = rows.filter((r) => r.status === 'SUBMITTED' && r.overallRating !== null);
      const avg = (nums: number[]) => (nums.length > 0 ? Math.round((nums.reduce((a, b) => a + b, 0) / nums.length) * 100) / 100 : null);
      const distribution: Record<string, number> = { '1': 0, '2': 0, '3': 0, '4': 0, '5': 0 };
      for (const r of submitted) distribution[String(r.overallRating)] += 1;

      const byBranch = new Map<string, { id: string; name: string; ratings: number[] }>();
      const byDoctor = new Map<string, { id: string; displayName: string; ratings: number[] }>();
      for (const r of submitted) {
        const b = byBranch.get(r.appointment.branch.id) ?? { id: r.appointment.branch.id, name: r.appointment.branch.name, ratings: [] };
        b.ratings.push(r.overallRating!);
        byBranch.set(b.id, b);
        const d = byDoctor.get(r.appointment.doctorProfile.id) ?? { id: r.appointment.doctorProfile.id, displayName: r.appointment.doctorProfile.membership.displayName, ratings: [] };
        d.ratings.push(r.overallRating!);
        byDoctor.set(d.id, d);
      }

      return {
        totalRequests: rows.length,
        responsesReceived: submitted.length,
        responseRatePercent: rows.length > 0 ? Math.round((submitted.length / rows.length) * 1000) / 10 : 0,
        averageRating: avg(submitted.map((r) => r.overallRating!)),
        averageWaitTimeRating: avg(submitted.filter((r) => r.waitTimeRating !== null).map((r) => r.waitTimeRating!)),
        openNegativeFollowUps: rows.filter((r) => r.followUpStatus === 'OPEN').length,
        distribution,
        byBranch: Array.from(byBranch.values()).map((b) => ({ id: b.id, name: b.name, sampleSize: b.ratings.length, averageRating: avg(b.ratings) })),
        byDoctor: Array.from(byDoctor.values()).map((d) => ({ id: d.id, displayName: d.displayName, sampleSize: d.ratings.length, averageRating: avg(d.ratings), lowSample: d.ratings.length < 5 })),
      };
    });
  }
}
