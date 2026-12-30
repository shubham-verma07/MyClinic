import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { ClinicContext } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import { toPage, toSkipTake } from '../../common/pagination.js';
import { normalizeValidPhone } from '../../common/validators.js';
import { CryptoService } from '../../crypto/crypto.service.js';
import { DbService } from '../../database/db.service.js';
import { AuditService } from '../audit/audit.service.js';
import { GoogleCalendarQueueService } from '../google-calendar/google-calendar.queue.js';
import { OutboxService } from '../notifications/outbox.service.js';
import { actorAccessOf, assertBranchAllowed } from '../appointments/appointment-visibility.js';
import { IdempotencyService } from '../appointments/idempotency.service.js';
import { NumberingService } from '../appointments/numbering.service.js';
import { AvailabilityService } from '../scheduling/availability.service.js';
import { lockDoctor, timezoneOf } from '../scheduling/rules.js';
import { settingsOf } from '../scheduling/settings.js';
import { addDays, localDay } from '../scheduling/time.js';
import { CheckInQueueService } from './check-in-queue.service.js';
import type { CreateWalkInDto, WalkInQuery } from './operations.dto.js';
import { QueueEventsService } from './queue-events.service.js';

const PHONE = 'patients.phone_encrypted';

@Injectable()
export class WalkInService {
  constructor(
    private readonly db: DbService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly availability: AvailabilityService,
    private readonly numbering: NumberingService,
    private readonly idempotency: IdempotencyService,
    private readonly calendarQueue: GoogleCalendarQueueService,
    private readonly checkInQueue: CheckInQueueService,
    private readonly events: QueueEventsService,
  ) {}

  async create(ctx: ClinicContext, dto: CreateWalkInDto, idempotencyKey?: string) {
    const cipher = await this.crypto.forTenant(ctx);
    const now = new Date();
    const priority = dto.priority ?? 'NORMAL';
    if (priority !== 'NORMAL' && !ctx.permissions.includes('appointment:manage')) {
      throw AppError.forbidden('PRIORITY_FORBIDDEN', 'Only authorized clinic staff can assign PRIORITY or EMERGENCY walk-in priority.');
    }

    const result = await this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      assertBranchAllowed(access, dto.branchId);

      return this.idempotency.run(tx, ctx.tenantId, 'appointments.walk_in', idempotencyKey, {
        branchId: dto.branchId,
        doctorId: dto.doctorId,
        patientId: dto.patientId ?? null,
        patientName: dto.patientName ?? null,
        startsAt: dto.startsAt ?? null,
      }, async () => {
        const [branch, doctor] = await Promise.all([
          tx.branch.findFirst({ where: { id: dto.branchId, tenantId: ctx.tenantId, isActive: true }, select: { id: true, name: true } }),
          tx.doctorProfile.findFirst({ where: { id: dto.doctorId, tenantId: ctx.tenantId, isActive: true, membership: { status: 'ACTIVE' } }, select: { id: true, consultationMinutes: true, membership: { select: { displayName: true } } } }),
        ]);
        if (!branch) throw AppError.notFound('Branch');
        if (!doctor) throw AppError.notFound('Doctor');

        const settings = await settingsOf(tx, ctx.tenantId);
        const timezone = await timezoneOf(tx, ctx.tenantId);
        const today = localDay(now, timezone);

        // Enforce daily walk-in capacity per doctor.
        const dayWalkInCount = await tx.appointment.count({
          where: {
            tenantId: ctx.tenantId,
            doctorProfileId: dto.doctorId,
            isWalkIn: true,
            status: { notIn: ['CANCELLED', 'REJECTED'] },
            startsAt: { gte: new Date(`${today}T00:00:00Z`), lt: new Date(`${addDays(today, 1)}T00:00:00Z`) },
          },
        });
        if (dayWalkInCount >= settings.walkInDailyCapacityPerDoctor) {
          throw AppError.conflict(
            'WALK_IN_CAPACITY_REACHED',
            `Daily walk-in capacity (${settings.walkInDailyCapacityPerDoctor}) reached for ${doctor.membership.displayName}.`,
          );
        }

        // Resolve existing patient or safely register new one without creating duplicates!
        let patientId = dto.patientId ?? null;
        if (patientId) {
          const existing = await tx.patient.findFirst({ where: { id: patientId, tenantId: ctx.tenantId, erasedAt: null, isActive: true }, select: { id: true } });
          if (!existing) throw AppError.notFound('Patient');
        } else {
          const name = dto.patientName?.trim();
          if (!name) throw AppError.badRequest('PATIENT_REQUIRED', 'Select an existing patient or provide patientName.');
          const normalizedPhone = dto.patientPhone?.trim() ? normalizeValidPhone(dto.patientPhone.trim()) : null;
          if (dto.patientPhone?.trim() && !normalizedPhone) {
            throw AppError.badRequest('INVALID_PHONE', 'Enter a valid phone number.');
          }
          const phoneIndex = normalizedPhone ? cipher.lookup(PHONE, normalizedPhone) : null;
          if (phoneIndex && !dto.allowSharedPhone) {
            const dup = await tx.patient.findFirst({
              where: { tenantId: ctx.tenantId, phoneIndex, erasedAt: null, isActive: true },
              select: { id: true, fullName: true },
            });
            if (dup) {
              throw AppError.conflict(
                'DUPLICATE_PATIENT_PHONE',
                `A patient (${dup.fullName}) already uses this phone number. Select that record or enable shared family phone.`,
                { existingPatientId: dup.id, existingPatientName: dup.fullName },
              );
            }
          }
          const newId = randomUUID();
          await tx.patient.create({
            data: {
              id: newId,
              tenantId: ctx.tenantId,
              fullName: name,
              ...(normalizedPhone && phoneIndex
                ? {
                    phoneEncrypted: cipher.encrypt(PHONE, newId, normalizedPhone),
                    phoneIndex,
                    phoneLast4: normalizedPhone.replace(/\D/g, '').slice(-4),
                  }
                : {}),
              familyRelationship: dto.familyRelationship ?? 'SELF',
              registrationSource: 'MANUAL',
              isActive: true,
            },
          });
          patientId = newId;
        }

        // Choose requested slot or next free slot today through the single AvailabilityService engine!
        await lockDoctor(tx, ctx.tenantId, dto.doctorId);
        let chosenStartsAt: Date;
        if (dto.startsAt) {
          chosenStartsAt = new Date(dto.startsAt);
        } else {
          const avail = await this.availability.find(tx, ctx.tenantId, dto.doctorId, {
            from: today,
            to: today,
            branchIds: [dto.branchId],
          });
          const free = avail.days[0]?.slots ?? [];
          if (free.length === 0) {
            throw AppError.conflict('NO_WALK_IN_SLOT_TODAY', `No free slots remain today for ${doctor.membership.displayName} at ${branch.name}.`);
          }
          chosenStartsAt = free[0].startsAt;
        }

        const slot = await this.availability.assertFree(tx, ctx.tenantId, {
          doctorId: dto.doctorId,
          branchId: dto.branchId,
          startsAt: chosenStartsAt,
        });

        const [clinicRow] = await tx.$queryRaw<{ code: string }[]>`
          SELECT code FROM clinics WHERE id = ${ctx.tenantId}::uuid FOR SHARE
        `;
        const dateKey = localDay(slot.startsAt, timezone).replaceAll('-', '');
        const appointmentNumber = await this.numbering.next(tx, ctx.tenantId, clinicRow.code, dateKey);
        const appt = await tx.appointment.create({
          data: {
            tenantId: ctx.tenantId,
            branchId: dto.branchId,
            doctorProfileId: dto.doctorId,
            patientId,
            appointmentNumber,
            source: 'WALK_IN',
            isWalkIn: true,
            priority,
            visitReason: dto.visitReason?.trim() || null,
            appointmentType: dto.appointmentType?.trim() || null,
            notes: dto.notes?.trim() || null,
            status: 'CONFIRMED',
            startsAt: slot.startsAt,
            endsAt: slot.endsAt,
            createdBy: ctx.membershipId,
            decidedBy: ctx.membershipId,
            decidedAt: now,
          },
          include: {
            patient: { select: { id: true, fullName: true, phoneLast4: true } },
            branch: { select: { id: true, name: true } },
            doctorProfile: { select: { id: true, membership: { select: { displayName: true } } } },
          },
        });

        const statusLog = await tx.appointmentStatusLog.create({
          data: {
            tenantId: ctx.tenantId,
            appointmentId: appt.id,
            toStatus: 'CONFIRMED',
            actorType: 'USER',
            actorId: ctx.userId,
            actorName: ctx.name,
            reason: 'Walk-in appointment registered at reception desk.',
            metadata: { isWalkIn: true, priority },
          },
        });
        await this.outbox.enqueueAppointmentEvent(tx, {
          tenantId: ctx.tenantId,
          appointmentId: appt.id,
          statusLogId: statusLog.id,
          eventType: 'appointment.approved',
          metadata: {
            branchId: appt.branchId,
            doctorProfileId: appt.doctorProfileId,
            appointmentNumber: appt.appointmentNumber,
            status: 'CONFIRMED',
            isWalkIn: 'true',
          },
        });
        await this.calendarQueue.enqueueInTx(tx, {
          tenantId: ctx.tenantId,
          doctorProfileId: appt.doctorProfileId,
          appointmentId: appt.id,
          jobType: 'EVENT_CREATE',
          dedupeKey: `appt-walkin:${appt.id}`,
          payload: { appointmentNumber: appt.appointmentNumber },
        });
        await this.audit.record(tx, ctx, {
          action: 'appointment.walk_in_created',
          entityType: 'appointment',
          entityId: appt.id,
          tenantId: ctx.tenantId,
          metadata: { appointmentNumber: appt.appointmentNumber, priority, autoCheckIn: dto.autoCheckIn !== false },
        });

        let queueInfo: Awaited<ReturnType<CheckInQueueService['performCheckInTx']>> | null = null;
        if (dto.autoCheckIn !== false) {
          queueInfo = await this.checkInQueue.performCheckInTx(tx, {
            tenantId: ctx.tenantId,
            appointmentId: appt.id,
            method: 'RECEPTION',
            allowLate: true,
            notes: 'Walk-in arrival check-in',
            actor: ctx,
            staffMembershipId: ctx.membershipId,
            now,
          });
        }

        return {
          statusCode: 201,
          body: {
            appointment: {
              id: appt.id,
              appointmentNumber: appt.appointmentNumber,
              status: appt.status,
              source: appt.source,
              isWalkIn: true,
              priority: appt.priority,
              visitReason: appt.visitReason,
              startsAt: appt.startsAt.toISOString(),
              endsAt: appt.endsAt.toISOString(),
              patient: {
                id: appt.patient.id,
                fullName: appt.patient.fullName,
                phoneMasked: appt.patient.phoneLast4 ? `••••${appt.patient.phoneLast4}` : null,
              },
              branch: appt.branch,
              doctor: { id: appt.doctorProfile.id, displayName: appt.doctorProfile.membership.displayName },
            },
            checkIn: queueInfo?.checkIn ?? null,
            queueEntry: queueInfo?.queueEntry ?? null,
          },
        };
      });
    });

    if (result.body.queueEntry) {
      this.events.emit({
        tenantId: ctx.tenantId,
        branchId: result.body.queueEntry.branchId,
        doctorProfileId: result.body.queueEntry.doctorProfileId,
        queueEntryId: result.body.queueEntry.id,
        event: 'queue.checked_in',
      });
    }
    return result.body;
  }

  async list(ctx: ClinicContext, q: WalkInQuery) {
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      if (q.branchId) assertBranchAllowed(access, q.branchId);
      const timezone = await timezoneOf(tx, ctx.tenantId);
      const day = q.date ?? localDay(new Date(), timezone);
      const where = {
        tenantId: ctx.tenantId,
        isWalkIn: true,
        startsAt: { gte: new Date(`${day}T00:00:00Z`), lt: new Date(`${addDays(day, 1)}T00:00:00Z`) },
        ...(access.branchIds ? { branchId: { in: access.branchIds } } : {}),
        ...(q.branchId ? { branchId: q.branchId } : {}),
        ...(q.doctorId ? { doctorProfileId: q.doctorId } : {}),
      };
      const [total, rows] = await Promise.all([
        tx.appointment.count({ where }),
        tx.appointment.findMany({
          where,
          orderBy: { startsAt: 'desc' },
          ...toSkipTake(q),
          include: {
            patient: { select: { id: true, fullName: true, phoneLast4: true } },
            branch: { select: { id: true, name: true } },
            doctorProfile: { select: { id: true, membership: { select: { displayName: true } } } },
            queueEntry: { select: { queueNumber: true, status: true, priority: true } },
          },
        }),
      ]);
      return toPage(
        rows.map((r) => ({
          id: r.id,
          appointmentNumber: r.appointmentNumber,
          status: r.status,
          priority: r.priority,
          visitReason: r.visitReason,
          startsAt: r.startsAt.toISOString(),
          endsAt: r.endsAt.toISOString(),
          patient: { id: r.patient.id, fullName: r.patient.fullName, phoneMasked: r.patient.phoneLast4 ? `••••${r.patient.phoneLast4}` : null },
          branch: r.branch,
          doctor: { id: r.doctorProfile.id, displayName: r.doctorProfile.membership.displayName },
          queueEntry: r.queueEntry,
        })),
        total,
        q,
      );
    });
  }
}
