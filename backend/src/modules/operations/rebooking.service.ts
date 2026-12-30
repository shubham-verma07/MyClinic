import { Injectable } from '@nestjs/common';
import type { ClinicContext } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import { DbService } from '../../database/db.service.js';
import { AuditService } from '../audit/audit.service.js';
import { GoogleCalendarQueueService } from '../google-calendar/google-calendar.queue.js';
import { OutboxService } from '../notifications/outbox.service.js';
import { actorAccessOf, assertBranchAllowed } from '../appointments/appointment-visibility.js';
import { findActiveAppointmentForPatient, lockTenantPatient } from '../appointments/appointments.service.js';
import { NumberingService } from '../appointments/numbering.service.js';
import { AvailabilityService } from '../scheduling/availability.service.js';
import { lockDoctor, timezoneOf } from '../scheduling/rules.js';
import { settingsOf } from '../scheduling/settings.js';
import { addDays, localDay } from '../scheduling/time.js';

export interface RebookInput {
  sourceAppointmentId: string;
  doctorId?: string;
  branchId?: string;
  startsAt: string;
  channel?: 'DASHBOARD' | 'WHATSAPP';
}

@Injectable()
export class RebookingService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly availability: AvailabilityService,
    private readonly numbering: NumberingService,
    private readonly calendarQueue: GoogleCalendarQueueService,
  ) {}

  async getOptions(ctx: ClinicContext | { tenantId: string }, patientId: string) {
    const scope = 'userId' in ctx ? ctx : { tenantId: ctx.tenantId, userId: '' };
    return this.db.tenant(scope, async (tx) => {
      const patient = await tx.patient.findFirst({
        where: { id: patientId, tenantId: ctx.tenantId, erasedAt: null, isActive: true },
        select: { id: true, fullName: true },
      });
      if (!patient) throw AppError.notFound('Patient');
      const timezone = await timezoneOf(tx, ctx.tenantId);
      const today = localDay(new Date(), timezone);
      const past = await tx.appointment.findMany({
        where: {
          tenantId: ctx.tenantId,
          patientId,
          status: { in: ['COMPLETED', 'CANCELLED', 'NO_SHOW'] },
        },
        orderBy: { startsAt: 'desc' },
        take: 10,
        include: {
          branch: { select: { id: true, name: true, isActive: true } },
          doctorProfile: {
            select: {
              id: true,
              isActive: true,
              specialization: true,
              membership: { select: { displayName: true, status: true } },
            },
          },
        },
      });

      const items = [];
      for (const a of past) {
        const doctorAvailable = a.doctorProfile.isActive && a.doctorProfile.membership.status === 'ACTIVE' && a.branch.isActive;
        let nextAvailableSlots: { date: string; startsAt: string; endsAt: string }[] = [];
        if (doctorAvailable) {
          const avail = await this.availability.find(tx, ctx.tenantId, a.doctorProfile.id, {
            from: today,
            to: addDays(today, 7),
            branchIds: [a.branch.id],
          });
          nextAvailableSlots = avail.days.flatMap((d) => d.slots.slice(0, 2).map((s) => ({
            date: d.date,
            startsAt: s.startsAt.toISOString(),
            endsAt: s.endsAt.toISOString(),
          }))).slice(0, 4);
        }
        items.push({
          sourceAppointmentId: a.id,
          appointmentNumber: a.appointmentNumber,
          previousDate: localDay(a.startsAt, timezone),
          appointmentType: a.appointmentType,
          branch: a.branch,
          doctor: {
            id: a.doctorProfile.id,
            displayName: a.doctorProfile.membership.displayName,
            specialization: a.doctorProfile.specialization,
            isActive: a.doctorProfile.isActive && a.doctorProfile.membership.status === 'ACTIVE',
          },
          doctorAvailable,
          nextAvailableSlots,
        });
      }

      return { patient, timezone, options: items };
    });
  }

  async rebook(ctx: ClinicContext | { tenantId: string }, input: RebookInput) {
    const now = new Date();
    const scope = 'userId' in ctx ? ctx : { tenantId: ctx.tenantId, userId: '' };
    const clinicCtx = 'userId' in ctx ? ctx : null;

    return this.db.tenant(scope, async (tx) => {
      const source = await tx.appointment.findFirst({
        where: { id: input.sourceAppointmentId, tenantId: ctx.tenantId },
        include: {
          patient: { select: { id: true, fullName: true, isActive: true, erasedAt: true } },
          branch: { select: { id: true, isActive: true } },
          doctorProfile: { select: { id: true, isActive: true, membership: { select: { status: true } } } },
        },
      });
      if (!source) throw AppError.notFound('Previous appointment');
      if (!source.patient.isActive || source.patient.erasedAt) {
        throw AppError.conflict('PATIENT_INACTIVE', 'Patient profile is inactive or erased.');
      }

      const branchId = input.branchId ?? source.branchId;
      const doctorId = input.doctorId ?? source.doctorProfileId;
      if (clinicCtx) {
        const access = await actorAccessOf(tx, clinicCtx);
        assertBranchAllowed(access, branchId);
      }

      const [branch, doctor] = await Promise.all([
        tx.branch.findFirst({ where: { id: branchId, tenantId: ctx.tenantId, isActive: true }, select: { id: true, name: true } }),
        tx.doctorProfile.findFirst({ where: { id: doctorId, tenantId: ctx.tenantId, isActive: true, membership: { status: 'ACTIVE' } }, select: { id: true } }),
      ]);
      if (!branch) throw AppError.conflict('BRANCH_UNAVAILABLE', 'Selected branch is inactive or unavailable.');
      if (!doctor) throw AppError.conflict('DOCTOR_UNAVAILABLE', 'Previous doctor is inactive or unavailable. Please choose another eligible doctor.');

      // Lock order: doctor -> patient (prevents concurrent duplicate bookings!)
      await lockDoctor(tx, ctx.tenantId, doctorId);
      await lockTenantPatient(tx, ctx.tenantId, source.patientId);

      const existingActive = await findActiveAppointmentForPatient(tx, ctx.tenantId, source.patientId, now);
      if (existingActive) {
        throw AppError.conflict(
          'DUPLICATE_ACTIVE_APPOINTMENT',
          `This patient already has an active upcoming appointment (${existingActive.appointmentNumber}).`,
          { existingAppointmentId: existingActive.id, existingAppointmentNumber: existingActive.appointmentNumber },
        );
      }

      const startsAt = new Date(input.startsAt);
      const slot = await this.availability.assertFree(tx, ctx.tenantId, { doctorId, branchId, startsAt });
      const settings = await settingsOf(tx, ctx.tenantId);
      const channel = input.channel ?? (clinicCtx ? 'DASHBOARD' : 'WHATSAPP');
      const needsApproval = channel === 'WHATSAPP' ? settings.requireApprovalForExternal : settings.requireApprovalForStaff;
      const status = needsApproval ? 'PENDING_APPROVAL' : 'CONFIRMED';

      const timezone = await timezoneOf(tx, ctx.tenantId);
      const [clinicRow] = await tx.$queryRaw<{ code: string }[]>`
        SELECT code FROM clinics WHERE id = ${ctx.tenantId}::uuid FOR SHARE
      `;
      const appointmentNumber = await this.numbering.next(tx, ctx.tenantId, clinicRow.code, localDay(slot.startsAt, timezone).replaceAll('-', ''));

      const created = await tx.appointment.create({
        data: {
          tenantId: ctx.tenantId,
          branchId,
          doctorProfileId: doctorId,
          patientId: source.patientId,
          appointmentNumber,
          source: channel === 'WHATSAPP' ? 'WHATSAPP' : 'RECEPTIONIST',
          appointmentType: source.appointmentType,
          status,
          startsAt: slot.startsAt,
          endsAt: slot.endsAt,
          createdBy: clinicCtx?.membershipId ?? null,
          approvalExpiresAt: needsApproval ? new Date(now.getTime() + settings.approvalExpiryMinutes * 60_000) : null,
        },
        select: { id: true, appointmentNumber: true, status: true, startsAt: true, endsAt: true, branchId: true, doctorProfileId: true },
      });

      const statusLog = await tx.appointmentStatusLog.create({
        data: {
          tenantId: ctx.tenantId,
          appointmentId: created.id,
          toStatus: created.status,
          actorType: clinicCtx ? 'USER' : 'SYSTEM',
          actorId: clinicCtx?.userId ?? null,
          actorName: clinicCtx?.name ?? null,
          reason: `Quick rebooked from ${source.appointmentNumber}.`,
          metadata: { sourceAppointmentId: source.id, channel },
        },
      });
      await tx.rebookingEvent.create({
        data: {
          tenantId: ctx.tenantId,
          sourceAppointmentId: source.id,
          newAppointmentId: created.id,
          patientId: source.patientId,
          branchId,
          doctorProfileId: doctorId,
          channel,
          createdBy: clinicCtx?.membershipId ?? null,
        },
      });
      await this.outbox.enqueueAppointmentEvent(tx, {
        tenantId: ctx.tenantId,
        appointmentId: created.id,
        statusLogId: statusLog.id,
        eventType: created.status === 'CONFIRMED' ? 'appointment.approved' : 'appointment.created',
        metadata: {
          branchId,
          doctorProfileId: doctorId,
          appointmentNumber: created.appointmentNumber,
          status: created.status,
          rebookedFrom: source.appointmentNumber,
        },
      });
      if (created.status === 'CONFIRMED') {
        await this.calendarQueue.enqueueInTx(tx, {
          tenantId: ctx.tenantId,
          doctorProfileId: doctorId,
          appointmentId: created.id,
          jobType: 'EVENT_CREATE',
          dedupeKey: `appt-rebook:${created.id}`,
          payload: { appointmentNumber: created.appointmentNumber },
        });
      }
      await this.audit.record(tx, clinicCtx, {
        action: 'appointment.rebooked',
        entityType: 'rebooking_event',
        entityId: created.id,
        tenantId: ctx.tenantId,
        metadata: { sourceAppointmentNumber: source.appointmentNumber, newAppointmentNumber: created.appointmentNumber, channel },
      });

      return { sourceAppointmentId: source.id, appointment: created };
    });
  }
}
