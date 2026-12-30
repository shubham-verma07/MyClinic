import { Injectable } from '@nestjs/common';
import type { ClinicContext } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import { DbService, type Tx } from '../../database/db.service.js';
import { AuditService } from '../audit/audit.service.js';
import { GoogleCalendarQueueService } from '../google-calendar/google-calendar.queue.js';
import { OutboxService } from '../notifications/outbox.service.js';
import { actorAccessOf, assertBranchAllowed } from '../appointments/appointment-visibility.js';
import { AvailabilityService } from '../scheduling/availability.service.js';
import { lockDoctor } from '../scheduling/rules.js';
import { settingsOf } from '../scheduling/settings.js';
import { addDays } from '../scheduling/time.js';

export interface AffectedAppointmentsQuery {
  doctorId: string;
  from?: string;
  to?: string;
  branchId?: string;
}

export interface CreateSubstitutionInput {
  appointmentId: string;
  proposedDoctorId: string;
  proposedStartsAt?: string;
  reason: string;
  notes?: string;
  forceApply?: boolean;
  expiryHours?: number;
}

@Injectable()
export class DoctorSubstitutionService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly availability: AvailabilityService,
    private readonly calendarQueue: GoogleCalendarQueueService,
  ) {}

  async findAffectedAppointments(ctx: ClinicContext, q: AffectedAppointmentsQuery) {
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      if (q.branchId) assertBranchAllowed(access, q.branchId);
      const fromDate = q.from ? new Date(`${q.from}T00:00:00Z`) : new Date();
      const toDate = q.to ? new Date(`${addDays(q.to, 1)}T00:00:00Z`) : new Date(fromDate.getTime() + 30 * 86_400_000);

      const doctor = await tx.doctorProfile.findFirst({
        where: { id: q.doctorId, tenantId: ctx.tenantId },
        select: { id: true, specialization: true, isActive: true, membership: { select: { displayName: true } } },
      });
      if (!doctor) throw AppError.notFound('Doctor');

      const appointments = await tx.appointment.findMany({
        where: {
          tenantId: ctx.tenantId,
          doctorProfileId: q.doctorId,
          status: { in: ['PENDING_APPROVAL', 'CONFIRMED', 'RESCHEDULE_REQUESTED'] },
          startsAt: { gte: fromDate, lt: toDate },
          ...(access.branchIds ? { branchId: { in: access.branchIds } } : {}),
          ...(q.branchId ? { branchId: q.branchId } : {}),
        },
        orderBy: { startsAt: 'asc' },
        select: {
          id: true,
          appointmentNumber: true,
          status: true,
          startsAt: true,
          endsAt: true,
          branch: { select: { id: true, name: true } },
          patient: { select: { id: true, fullName: true, phoneLast4: true } },
          substitutionRequests: {
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { id: true, status: true, proposedDoctorId: true },
          },
        },
      });

      const pendingReassignment = appointments.filter(
        (a) => !a.substitutionRequests[0] || a.substitutionRequests[0].status === 'PENDING_PATIENT_APPROVAL',
      ).length;

      return {
        doctor: { id: doctor.id, displayName: doctor.membership.displayName, specialization: doctor.specialization, isActive: doctor.isActive },
        affectedCount: appointments.length,
        pendingReassignment,
        items: appointments.map((a) => ({
          id: a.id,
          appointmentNumber: a.appointmentNumber,
          status: a.status,
          startsAt: a.startsAt.toISOString(),
          endsAt: a.endsAt.toISOString(),
          branch: a.branch,
          patient: { id: a.patient.id, fullName: a.patient.fullName, phoneMasked: a.patient.phoneLast4 ? `••••${a.patient.phoneLast4}` : null },
          latestSubstitution: a.substitutionRequests[0] ?? null,
        })),
      };
    });
  }

  async suggestSubstitutes(ctx: ClinicContext, appointmentId: string) {
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      const appt = await tx.appointment.findFirst({
        where: { id: appointmentId, tenantId: ctx.tenantId },
        include: {
          doctorProfile: { select: { id: true, specialization: true, membership: { select: { displayName: true } } } },
          branch: { select: { id: true, name: true } },
        },
      });
      if (!appt) throw AppError.notFound('Appointment');
      assertBranchAllowed(access, appt.branchId);
      const durationMinutes = Math.max(5, Math.round((appt.endsAt.getTime() - appt.startsAt.getTime()) / 60_000));

      const candidates = await tx.doctorProfile.findMany({
        where: {
          tenantId: ctx.tenantId,
          id: { not: appt.doctorProfileId },
          isActive: true,
          membership: {
            status: 'ACTIVE',
            OR: [{ branches: { some: { branchId: appt.branchId } } }, { branches: { none: {} } }],
          },
        },
        select: {
          id: true,
          specialization: true,
          qualification: true,
          membership: { select: { displayName: true } },
        },
      });

      const results: {
        doctorId: string;
        displayName: string;
        specialization: string | null;
        sameSpecialty: boolean;
        availableAtSameTime: boolean;
        conflictReason: string | null;
      }[] = [];

      for (const c of candidates) {
        const sameSpecialty = Boolean(
          appt.doctorProfile.specialization
          && c.specialization
          && appt.doctorProfile.specialization.trim().toLowerCase() === c.specialization.trim().toLowerCase(),
        );
        let availableAtSameTime = false;
        let conflictReason: string | null = null;
        try {
          await this.availability.assertFree(tx, ctx.tenantId, {
            doctorId: c.id,
            branchId: appt.branchId,
            startsAt: appt.startsAt,
            durationMinutes,
          });
          availableAtSameTime = true;
        } catch (err) {
          conflictReason = err instanceof AppError ? err.message : 'Doctor unavailable at this slot';
        }
        results.push({
          doctorId: c.id,
          displayName: c.membership.displayName,
          specialization: c.specialization,
          sameSpecialty,
          availableAtSameTime,
          conflictReason,
        });
      }

      results.sort((a, b) => Number(b.availableAtSameTime) - Number(a.availableAtSameTime) || Number(b.sameSpecialty) - Number(a.sameSpecialty));
      return {
        appointment: {
          id: appt.id,
          appointmentNumber: appt.appointmentNumber,
          originalDoctor: { id: appt.doctorProfile.id, displayName: appt.doctorProfile.membership.displayName, specialization: appt.doctorProfile.specialization },
          branch: appt.branch,
          startsAt: appt.startsAt.toISOString(),
          endsAt: appt.endsAt.toISOString(),
        },
        substitutes: results,
      };
    });
  }

  async createRequest(ctx: ClinicContext, input: CreateSubstitutionInput) {
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      return this.createRequestTx(tx, ctx, access, input);
    });
  }

  async bulkPreview(ctx: ClinicContext, items: CreateSubstitutionInput[]) {
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      const previews: { appointmentId: string; eligible: boolean; conflictReason: string | null; proposedDoctorName: string | null }[] = [];
      for (const item of items) {
        const appt = await tx.appointment.findFirst({ where: { id: item.appointmentId, tenantId: ctx.tenantId } });
        if (!appt) {
          previews.push({ appointmentId: item.appointmentId, eligible: false, conflictReason: 'Appointment not found', proposedDoctorName: null });
          continue;
        }
        try {
          assertBranchAllowed(access, appt.branchId);
        } catch {
          previews.push({ appointmentId: item.appointmentId, eligible: false, conflictReason: 'Branch access denied', proposedDoctorName: null });
          continue;
        }
        if (!['PENDING_APPROVAL', 'CONFIRMED', 'RESCHEDULE_REQUESTED'].includes(appt.status)) {
          previews.push({ appointmentId: item.appointmentId, eligible: false, conflictReason: `Status ${appt.status} cannot be substituted`, proposedDoctorName: null });
          continue;
        }
        const doc = await tx.doctorProfile.findFirst({
          where: { id: item.proposedDoctorId, tenantId: ctx.tenantId, isActive: true, membership: { status: 'ACTIVE' } },
          select: { id: true, membership: { select: { displayName: true } } },
        });
        if (!doc) {
          previews.push({ appointmentId: item.appointmentId, eligible: false, conflictReason: 'Proposed doctor is inactive or missing', proposedDoctorName: null });
          continue;
        }
        const startsAt = item.proposedStartsAt ? new Date(item.proposedStartsAt) : appt.startsAt;
        const dur = Math.max(5, Math.round((appt.endsAt.getTime() - appt.startsAt.getTime()) / 60_000));
        try {
          await this.availability.assertFree(tx, ctx.tenantId, {
            doctorId: doc.id,
            branchId: appt.branchId,
            startsAt,
            durationMinutes: dur,
          });
          previews.push({ appointmentId: item.appointmentId, eligible: true, conflictReason: null, proposedDoctorName: doc.membership.displayName });
        } catch (err) {
          previews.push({
            appointmentId: item.appointmentId,
            eligible: false,
            conflictReason: err instanceof AppError ? err.message : 'Slot conflict',
            proposedDoctorName: doc.membership.displayName,
          });
        }
      }
      return { total: items.length, eligibleCount: previews.filter((p) => p.eligible).length, items: previews };
    });
  }

  async bulkCreate(ctx: ClinicContext, items: CreateSubstitutionInput[]) {
    const succeeded: unknown[] = [];
    const failed: { appointmentId: string; error: string }[] = [];
    for (const item of items) {
      try {
        // Isolated transaction per appointment so one failure never corrupts the remaining batch!
        const created = await this.createRequest(ctx, item);
        succeeded.push(created);
      } catch (err) {
        failed.push({
          appointmentId: item.appointmentId,
          error: err instanceof AppError ? err.message : 'Substitution failed',
        });
      }
    }
    return { total: items.length, succeededCount: succeeded.length, failedCount: failed.length, succeeded, failed };
  }

  async listRequests(ctx: ClinicContext, status?: string, originalDoctorId?: string) {
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      return tx.doctorSubstitutionRequest.findMany({
        where: {
          tenantId: ctx.tenantId,
          ...(access.branchIds ? { branchId: { in: access.branchIds } } : {}),
          ...(status ? { status: status as never } : {}),
          ...(originalDoctorId ? { originalDoctorId } : {}),
        },
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: {
          appointment: { select: { id: true, appointmentNumber: true, status: true } },
          patient: { select: { id: true, fullName: true, phoneLast4: true } },
          branch: { select: { id: true, name: true } },
          originalDoctor: { select: { id: true, membership: { select: { displayName: true } } } },
          proposedDoctor: { select: { id: true, membership: { select: { displayName: true } } } },
        },
      });
    });
  }

  async respond(tenantId: string, requestId: string, action: 'ACCEPT' | 'REJECT', opts?: { ctx?: ClinicContext; now?: Date }) {
    const now = opts?.now ?? new Date();
    const scope = opts?.ctx ?? { tenantId, userId: '' };
    return this.db.tenant(scope, async (tx) => {
      const req = await tx.doctorSubstitutionRequest.findFirst({
        where: { id: requestId, tenantId },
        include: {
          appointment: { select: { id: true, appointmentNumber: true, status: true, doctorProfileId: true } },
          originalDoctor: { select: { membership: { select: { displayName: true } } } },
          proposedDoctor: { select: { membership: { select: { displayName: true } } } },
        },
      });
      if (!req) throw AppError.notFound('Doctor substitution request');
      if (opts?.ctx) {
        const access = await actorAccessOf(tx, opts.ctx);
        assertBranchAllowed(access, req.branchId);
      }
      if (req.status !== 'PENDING_PATIENT_APPROVAL') {
        throw AppError.conflict('SUBSTITUTION_NOT_PENDING', `Substitution request is already ${req.status}.`);
      }

      if (action === 'REJECT') {
        const updated = await tx.doctorSubstitutionRequest.updateMany({
          where: { id: req.id, tenantId, status: 'PENDING_PATIENT_APPROVAL' },
          data: { status: 'REJECTED', patientRespondedAt: now },
        });
        if (updated.count !== 1) throw AppError.conflict('SUBSTITUTION_RACE', 'Request was updated concurrently.');
        await this.audit.record(tx, opts?.ctx ?? null, {
          action: 'substitution.rejected',
          entityType: 'doctor_substitution_request',
          entityId: req.id,
          tenantId,
          metadata: { appointmentNumber: req.appointment.appointmentNumber },
        });
        return { id: req.id, status: 'REJECTED' as const };
      }

      if (req.expiresAt <= now) {
        await tx.doctorSubstitutionRequest.updateMany({
          where: { id: req.id, tenantId, status: 'PENDING_PATIENT_APPROVAL' },
          data: { status: 'EXPIRED' },
        });
        throw AppError.conflict('SUBSTITUTION_EXPIRED', 'This substitution offer has expired.');
      }

      await lockDoctor(tx, tenantId, req.proposedDoctorId);
      const claim = await tx.doctorSubstitutionRequest.updateMany({
        where: { id: req.id, tenantId, status: 'PENDING_PATIENT_APPROVAL', expiresAt: { gt: now } },
        data: { status: 'ACCEPTED', patientRespondedAt: now },
      });
      if (claim.count !== 1) throw AppError.conflict('SUBSTITUTION_RACE', 'Request was processed concurrently.');

      const durationMinutes = Math.max(5, Math.round((req.proposedEndsAt.getTime() - req.proposedStartsAt.getTime()) / 60_000));
      await this.availability.assertFree(tx, tenantId, {
        doctorId: req.proposedDoctorId,
        branchId: req.branchId,
        startsAt: req.proposedStartsAt,
        durationMinutes,
        excludeAppointmentId: req.appointmentId,
      });

      await this.applySubstitutionTx(tx, {
        tenantId,
        reqId: req.id,
        appointmentId: req.appointmentId,
        appointmentNumber: req.appointment.appointmentNumber,
        fromStatus: req.appointment.status,
        branchId: req.branchId,
        originalDoctorId: req.originalDoctorId,
        originalDoctorName: req.originalDoctor.membership.displayName,
        proposedDoctorId: req.proposedDoctorId,
        proposedDoctorName: req.proposedDoctor.membership.displayName,
        proposedStartsAt: req.proposedStartsAt,
        proposedEndsAt: req.proposedEndsAt,
        reason: req.reason,
        actor: opts?.ctx ?? null,
      });

      await this.audit.record(tx, opts?.ctx ?? null, {
        action: 'substitution.accepted',
        entityType: 'doctor_substitution_request',
        entityId: req.id,
        tenantId,
        metadata: { appointmentNumber: req.appointment.appointmentNumber },
      });
      return { id: req.id, status: 'ACCEPTED' as const };
    });
  }

  private async createRequestTx(
    tx: Tx,
    ctx: ClinicContext,
    access: Awaited<ReturnType<typeof actorAccessOf>>,
    input: CreateSubstitutionInput,
  ) {
    const now = new Date();
    const appt = await tx.appointment.findFirst({
      where: { id: input.appointmentId, tenantId: ctx.tenantId },
      include: {
        doctorProfile: { select: { id: true, specialization: true, membership: { select: { displayName: true } } } },
        branch: { select: { id: true, name: true } },
      },
    });
    if (!appt) throw AppError.notFound('Appointment');
    assertBranchAllowed(access, appt.branchId);
    if (!['PENDING_APPROVAL', 'CONFIRMED', 'RESCHEDULE_REQUESTED'].includes(appt.status)) {
      throw AppError.conflict('INVALID_STATUS', `Cannot substitute an appointment in status ${appt.status}.`);
    }
    if (input.proposedDoctorId === appt.doctorProfileId) {
      throw AppError.badRequest('SAME_DOCTOR', 'Proposed substitute doctor must differ from the original doctor.');
    }

    const substitute = await tx.doctorProfile.findFirst({
      where: {
        id: input.proposedDoctorId,
        tenantId: ctx.tenantId,
        isActive: true,
        membership: {
          status: 'ACTIVE',
          OR: [{ branches: { some: { branchId: appt.branchId } } }, { branches: { none: {} } }],
        },
      },
      select: { id: true, membership: { select: { displayName: true } } },
    });
    if (!substitute) {
      throw AppError.conflict('INELIGIBLE_SUBSTITUTE', 'Substitute doctor is inactive or not assigned to this branch.');
    }

    const proposedStartsAt = input.proposedStartsAt ? new Date(input.proposedStartsAt) : appt.startsAt;
    const durationMinutes = Math.max(5, Math.round((appt.endsAt.getTime() - appt.startsAt.getTime()) / 60_000));
    const proposedEndsAt = new Date(proposedStartsAt.getTime() + durationMinutes * 60_000);

    await this.availability.assertFree(tx, ctx.tenantId, {
      doctorId: substitute.id,
      branchId: appt.branchId,
      startsAt: proposedStartsAt,
      durationMinutes,
    });

    const settings = await settingsOf(tx, ctx.tenantId);
    const requiresApproval = input.forceApply ? false : settings.substitutionRequirePatientApproval;
    const expiresAt = new Date(now.getTime() + (input.expiryHours ?? 24) * 3_600_000);

    const req = await tx.doctorSubstitutionRequest.create({
      data: {
        tenantId: ctx.tenantId,
        appointmentId: appt.id,
        patientId: appt.patientId,
        branchId: appt.branchId,
        originalDoctorId: appt.doctorProfileId,
        proposedDoctorId: substitute.id,
        originalStartsAt: appt.startsAt,
        originalEndsAt: appt.endsAt,
        proposedStartsAt,
        proposedEndsAt,
        status: requiresApproval ? 'PENDING_PATIENT_APPROVAL' : 'AUTO_APPLIED',
        reason: input.reason.trim(),
        notes: input.notes?.trim() || null,
        requiresApproval,
        expiresAt,
        createdBy: ctx.membershipId,
        ...(requiresApproval ? {} : { patientRespondedAt: now }),
      },
    });

    if (requiresApproval) {
      await this.outbox.enqueue(tx, {
        tenantId: ctx.tenantId,
        channel: 'WHATSAPP',
        template: 'substitution.requested',
        dedupeKey: `sub-req:${req.id}`,
        payload: {
          substitutionRequestId: req.id,
          appointmentId: appt.id,
          oldDoctorName: appt.doctorProfile.membership.displayName,
          newDoctorName: substitute.membership.displayName,
          branchName: appt.branch.name,
          eventType: 'substitution.requested',
        },
      });
      await this.audit.record(tx, ctx, {
        action: 'substitution.requested',
        entityType: 'doctor_substitution_request',
        entityId: req.id,
        tenantId: ctx.tenantId,
        metadata: { appointmentNumber: appt.appointmentNumber, proposedDoctorId: substitute.id },
      });
    } else {
      await this.applySubstitutionTx(tx, {
        tenantId: ctx.tenantId,
        reqId: req.id,
        appointmentId: appt.id,
        appointmentNumber: appt.appointmentNumber,
        fromStatus: appt.status,
        branchId: appt.branchId,
        originalDoctorId: appt.doctorProfileId,
        originalDoctorName: appt.doctorProfile.membership.displayName,
        proposedDoctorId: substitute.id,
        proposedDoctorName: substitute.membership.displayName,
        proposedStartsAt,
        proposedEndsAt,
        reason: input.reason.trim(),
        actor: ctx,
      });
    }

    return req;
  }

  private async applySubstitutionTx(
    tx: Tx,
    params: {
      tenantId: string;
      reqId: string;
      appointmentId: string;
      appointmentNumber: string;
      fromStatus: string;
      branchId: string;
      originalDoctorId: string;
      originalDoctorName: string;
      proposedDoctorId: string;
      proposedDoctorName: string;
      proposedStartsAt: Date;
      proposedEndsAt: Date;
      reason: string;
      actor: ClinicContext | null;
    },
  ) {
    await tx.appointment.update({
      where: { id: params.appointmentId },
      data: {
        doctorProfileId: params.proposedDoctorId,
        startsAt: params.proposedStartsAt,
        endsAt: params.proposedEndsAt,
      },
    });
    const statusLog = await tx.appointmentStatusLog.create({
      data: {
        tenantId: params.tenantId,
        appointmentId: params.appointmentId,
        fromStatus: params.fromStatus as never,
        toStatus: params.fromStatus as never,
        actorType: params.actor ? 'USER' : 'SYSTEM',
        actorId: params.actor?.userId ?? null,
        actorName: params.actor?.name ?? null,
        reason: `Doctor substituted: ${params.originalDoctorName} -> ${params.proposedDoctorName} (${params.reason})`,
        metadata: {
          substitutionRequestId: params.reqId,
          originalDoctorId: params.originalDoctorId,
          newDoctorId: params.proposedDoctorId,
        },
      },
    });
    await this.outbox.enqueueAppointmentEvent(tx, {
      tenantId: params.tenantId,
      appointmentId: params.appointmentId,
      statusLogId: statusLog.id,
      eventType: 'appointment.doctor_changed',
      metadata: {
        branchId: params.branchId,
        doctorProfileId: params.proposedDoctorId,
        oldDoctorName: params.originalDoctorName,
        newDoctorName: params.proposedDoctorName,
        appointmentNumber: params.appointmentNumber,
        status: params.fromStatus,
      },
    });
    await this.calendarQueue.enqueueInTx(tx, {
      tenantId: params.tenantId,
      doctorProfileId: params.proposedDoctorId,
      appointmentId: params.appointmentId,
      jobType: 'EVENT_UPDATE',
      dedupeKey: `appt-sub:${params.reqId}`,
      payload: { appointmentNumber: params.appointmentNumber },
    });
    await this.audit.record(tx, params.actor, {
      action: 'substitution.applied',
      entityType: 'doctor_substitution_request',
      entityId: params.reqId,
      tenantId: params.tenantId,
      metadata: { originalDoctorId: params.originalDoctorId, proposedDoctorId: params.proposedDoctorId },
    });
  }
}
