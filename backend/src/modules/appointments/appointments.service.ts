import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ClinicContext } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import { toPage, toSkipTake } from '../../common/pagination.js';
import { normalizeValidPhone } from '../../common/validators.js';
import type { Env } from '../../config/env.js';
import { CryptoService } from '../../crypto/crypto.service.js';
import type { TenantCipher } from '../../crypto/tenant-cipher.js';
import { DbService, type Tx } from '../../database/db.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import type { AppointmentSource, AppointmentStatus } from '../../generated/prisma/enums.js';
import { AuditService } from '../audit/audit.service.js';
import { GoogleCalendarQueueService } from '../google-calendar/google-calendar.queue.js';
import { OutboxService } from '../notifications/outbox.service.js';
import { AvailabilityService } from '../scheduling/availability.service.js';
import { calendarSyncHealthOf, lockDoctor, OCCUPYING, timezoneOf } from '../scheduling/rules.js';
import { settingsOf, type SchedulingRules } from '../scheduling/settings.js';
import { addDays, localDay, toInstant } from '../scheduling/time.js';
import { chooseBranches, findDoctor, visibilityOf } from '../scheduling/visibility.js';
import { actorAccessOf, appointmentScopeWhere, assertBranchAllowed, canApprove } from './appointment-visibility.js';
import {
  STAFF_APPOINTMENT_SOURCES,
  type AppointmentAvailabilityQuery, type AppointmentListQuery, type AppointmentSummaryQuery,
  type CreateAppointmentDto, type CreateHoldDto, type PendingApprovalQuery, type ReassignAppointmentPatientDto,
} from './appointments.dto.js';

export async function lockTenantPatient(tx: Tx, tenantId: string, patientId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${tenantId}:patient:${patientId}`}, 0))`;
}

/**
 * Returns the earliest active upcoming/in-progress appointment for a single patient
 * (`PENDING_APPROVAL`, `CONFIRMED`, or `RESCHEDULE_REQUESTED` with `endsAt > now`).
 */
export async function findActiveAppointmentForPatient(
  tx: Tx,
  tenantId: string,
  patientId: string,
  now = new Date(),
  excludeAppointmentId?: string,
) {
  return tx.appointment.findFirst({
    where: {
      tenantId,
      patientId,
      status: { in: OCCUPYING },
      endsAt: { gt: now },
      ...(excludeAppointmentId ? { id: { not: excludeAppointmentId } } : {}),
    },
    orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      appointmentNumber: true,
      status: true,
      startsAt: true,
      endsAt: true,
      branch: { select: { id: true, name: true } },
      doctorProfile: { select: { id: true, membership: { select: { displayName: true } } } },
    },
  });
}
import { IdempotencyService } from './idempotency.service.js';
import { NumberingService } from './numbering.service.js';

const PHONE = 'patients.phone_encrypted';
const EXTERNAL_SOURCES: readonly AppointmentSource[] = ['WHATSAPP', 'ONLINE'];

export type CreateAppointmentInput = Omit<CreateAppointmentDto, 'source'> & {
  source?: AppointmentSource;
};

export interface CreateAppointmentOptions {
  idempotencyKey?: string;
  /** True only for trusted internal/Phase 4 callers (e.g. WhatsApp/online booking flows). */
  allowExternalSource?: boolean;
}

interface DriverCause {
  originalCode?: string;
  originalMessage?: string;
}

function driverCauseOf(e: unknown): DriverCause | undefined {
  if (!(e instanceof Prisma.PrismaClientKnownRequestError)) return undefined;
  return (e.meta as { driverAdapterError?: { cause?: DriverCause } } | undefined)?.driverAdapterError?.cause;
}

export function isSlotOverlapError(e: unknown): boolean {
  const cause = driverCauseOf(e);
  if (cause?.originalCode === '23P01') return true;
  if (e instanceof Prisma.PrismaClientKnownRequestError && (e.meta as { code?: unknown } | undefined)?.code === '23P01') {
    return true;
  }
  const msg = `${cause?.originalMessage ?? ''} ${e instanceof Error ? e.message : String(e)}`.toLowerCase();
  return msg.includes('appointments_no_overlap') || msg.includes('appointment_holds_no_overlap') || msg.includes('23p01');
}

export function rethrowSlotError(e: unknown): never {
  if (isSlotOverlapError(e)) {
    throw AppError.conflict('SLOT_TAKEN', 'This time is no longer free. Choose another one.');
  }
  throw e;
}

const decryptPhone = (patient: { id: string; phoneEncrypted: Uint8Array | null }, cipher: TenantCipher): string | null =>
  patient.phoneEncrypted ? cipher.decrypt(PHONE, patient.id, patient.phoneEncrypted) : null;

const maskPhone = (phone: string | null): string | null => (phone ? `••••${phone.slice(-4)}` : null);

export async function resolveAppointmentType(
  tx: Tx,
  tenantId: string,
  rawCode?: string | null,
): Promise<{ settings: SchedulingRules; appointmentType: string | null; durationMinutes: number | undefined }> {
  const settings = await settingsOf(tx, tenantId);
  if (rawCode === undefined || rawCode === null) {
    return { settings, appointmentType: null, durationMinutes: undefined };
  }
  const matched = settings.appointmentTypes.find((t) => t.code.toLowerCase() === rawCode.toLowerCase());
  if (!matched) {
    throw AppError.badRequest('UNKNOWN_APPOINTMENT_TYPE', `Unknown appointment type: ${rawCode}.`);
  }
  return { settings, appointmentType: matched.code, durationMinutes: matched.durationMinutes };
}

export const listSelect = {
  id: true,
  appointmentNumber: true,
  status: true,
  source: true,
  appointmentType: true,
  notes: true,
  startsAt: true,
  endsAt: true,
  approvalExpiresAt: true,
  decidedBy: true,
  decidedAt: true,
  decisionReason: true,
  cancelledBy: true,
  cancelledAt: true,
  cancellationReason: true,
  completedAt: true,
  noShowAt: true,
  rescheduleCount: true,
  isWalkIn: true,
  priority: true,
  visitReason: true,
  waitlistEntryId: true,
  createdAt: true,
  updatedAt: true,
  doctorProfile: { select: { id: true, membershipId: true, membership: { select: { displayName: true } } } },
  branch: { select: { id: true, name: true } },
  patient: { select: { id: true, fullName: true, familyRelationship: true, isVerified: true, phoneEncrypted: true } },
  checkIn: { select: { id: true, method: true, checkedInAt: true, checkedOutAt: true, isEarly: true, isLate: true } },
  queueEntry: { select: { id: true, queueNumber: true, status: true, priority: true, arrivalAt: true, calledAt: true, consultationStartedAt: true, completedAt: true } },
  noShowReview: { select: { id: true, status: true, reason: true, notes: true, eligibleAt: true, gracePeriodMinutes: true, reviewedAt: true } },
} satisfies Prisma.AppointmentSelect;

export type ListRow = Prisma.AppointmentGetPayload<{ select: typeof listSelect }>;

export const rescheduleSelect = {
  id: true,
  status: true,
  previousStatus: true,
  initiatedByRole: true,
  requestedBy: true,
  previousStartsAt: true,
  previousEndsAt: true,
  proposedStartsAt: true,
  proposedEndsAt: true,
  reason: true,
  decidedBy: true,
  decidedAt: true,
  decisionNote: true,
  expiresAt: true,
  createdAt: true,
  updatedAt: true,
  previousBranch: { select: { id: true, name: true } },
  proposedBranch: { select: { id: true, name: true } },
  previousDoctor: { select: { id: true, membership: { select: { displayName: true } } } },
  proposedDoctor: { select: { id: true, membership: { select: { displayName: true } } } },
} satisfies Prisma.AppointmentRescheduleRequestSelect;

const cancellationSelect = {
  id: true,
  cancelledByRole: true,
  cancelledBy: true,
  reason: true,
  createdAt: true,
} satisfies Prisma.AppointmentCancellationSelect;

@Injectable()
export class AppointmentsService {
  constructor(
    private readonly db: DbService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly availabilityService: AvailabilityService,
    private readonly numbering: NumberingService,
    private readonly idempotency: IdempotencyService,
    private readonly calendarQueue: GoogleCalendarQueueService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  availability(ctx: ClinicContext, q: AppointmentAvailabilityQuery) {
    return this.db.tenant(ctx, async (tx) => {
      const doctor = await findDoctor(tx, ctx, q.doctorId);
      const visibility = await visibilityOf(tx, ctx);
      const branchIds = doctor.membershipId === ctx.membershipId && !q.branchId
        ? undefined
        : chooseBranches(visibility, q.branchId);
      const { appointmentType, durationMinutes } = await resolveAppointmentType(tx, ctx.tenantId, q.appointmentType);
      const duration = durationMinutes ?? q.duration;
      const result = await this.availabilityService.find(tx, ctx.tenantId, q.doctorId, {
        from: q.from,
        to: q.to,
        branchIds,
        duration,
      });
      return { ...result, appointmentType };
    });
  }

  async createHold(ctx: ClinicContext, dto: CreateHoldDto) {
    const { durationMinutes } = await this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      assertBranchAllowed(access, dto.branchId);
      const doctor = await tx.doctorProfile.findFirst({
        where: { id: dto.doctorId, tenantId: ctx.tenantId },
        select: { id: true },
      });
      if (!doctor) throw AppError.notFound('Doctor');
      const branch = await tx.branch.findFirst({
        where: { id: dto.branchId, tenantId: ctx.tenantId },
        select: { id: true, isActive: true },
      });
      if (!branch) throw AppError.notFound('Branch');
      if (!branch.isActive) throw AppError.conflict('BRANCH_INACTIVE', 'This branch is inactive.');
      return resolveAppointmentType(tx, ctx.tenantId, dto.appointmentType);
    });

    return this.availabilityService
      .hold(ctx, {
        doctorId: dto.doctorId,
        branchId: dto.branchId,
        startsAt: new Date(dto.startsAt),
        durationMinutes,
      })
      .catch(rethrowSlotError);
  }

  async releaseHold(ctx: ClinicContext, holdId: string): Promise<void> {
    await this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      const hold = await tx.appointmentHold.findFirst({
        where: { id: holdId, tenantId: ctx.tenantId },
        select: { id: true, branchId: true, kind: true },
      });
      if (!hold) throw AppError.notFound('Hold');
      assertBranchAllowed(access, hold.branchId);
      if (hold.kind !== 'CHECKOUT') {
        throw AppError.conflict('HOLD_NOT_RELEASABLE', 'Only checkout holds can be released here.');
      }
      await this.availabilityService.releaseHold(tx, ctx.tenantId, hold.id);
    });
  }

  async create(ctx: ClinicContext, dto: CreateAppointmentDto, idempotencyKey?: string) {
    if (dto.source !== undefined && !STAFF_APPOINTMENT_SOURCES.includes(dto.source)) {
      throw AppError.badRequest(
        'EXTERNAL_SOURCE_FORBIDDEN',
        'External appointment sources cannot be specified by staff booking requests.',
      );
    }
    return this.createWithScope(ctx, dto, { idempotencyKey, allowExternalSource: false });
  }

  /**
   * Reusable booking path shared by HTTP staff bookings and trusted internal/Phase 4 integrations.
   * Staff calls (`allowExternalSource: false`) always enforce `requireApprovalForStaff`.
   */
  async createWithScope(
    ctx: ClinicContext,
    dto: CreateAppointmentInput,
    options: CreateAppointmentOptions = {},
  ) {
    const { idempotencyKey, allowExternalSource = false } = options;
    if (!allowExternalSource && dto.source !== undefined && EXTERNAL_SOURCES.includes(dto.source)) {
      throw AppError.badRequest(
        'EXTERNAL_SOURCE_FORBIDDEN',
        'External appointment sources cannot be specified by staff booking requests.',
      );
    }
    const cipher = await this.crypto.forTenant(ctx);
    let pendingCalendarJob: { syncJobId: string; doctorProfileId: string; appointmentId: string } | null = null;
    const { body } = await this.db.tenant(ctx, (tx) =>
      this.idempotency.run(tx, ctx.tenantId, 'appointments.create', idempotencyKey, dto, async () => {
        const access = await actorAccessOf(tx, ctx);
        assertBranchAllowed(access, dto.branchId);

        // FOR SHARE allows concurrent bookings while blocking concurrent clinics.code updates (FOR UPDATE).
        const [clinic] = await tx.$queryRaw<{ id: string; code: string; timezone: string }[]>`
          SELECT id, code, timezone FROM clinics WHERE id = ${ctx.tenantId}::uuid FOR SHARE
        `;
        if (!clinic) throw AppError.notFound('Clinic');

        await lockDoctor(tx, ctx.tenantId, dto.doctorId);

        const doctor = await tx.doctorProfile.findFirst({
          where: { id: dto.doctorId, tenantId: ctx.tenantId },
          select: { id: true, membership: { select: { id: true, displayName: true } } },
        });
        if (!doctor) throw AppError.notFound('Doctor');

        const branch = await tx.branch.findFirst({
          where: { id: dto.branchId, tenantId: ctx.tenantId },
          select: { id: true, name: true, isActive: true },
        });
        if (!branch) throw AppError.notFound('Branch');
        if (!branch.isActive) throw AppError.conflict('BRANCH_INACTIVE', 'This branch is inactive.');

        const patient = await tx.patient.findFirst({
          where: { id: dto.patientId, tenantId: ctx.tenantId },
          select: { id: true, fullName: true, phoneEncrypted: true, isActive: true, erasedAt: true, mergedIntoId: true },
        });
        if (!patient) throw AppError.notFound('Patient');
        if (patient.erasedAt) throw AppError.conflict('PATIENT_ERASED', 'Cannot book an appointment for an erased patient.');
        if (patient.mergedIntoId) throw AppError.conflict('PATIENT_MERGED', 'This patient record was merged into another record.');
        if (!patient.isActive) throw AppError.conflict('PATIENT_INACTIVE', 'Cannot book an appointment for an inactive patient.');

        const { settings, appointmentType, durationMinutes } = await resolveAppointmentType(
          tx,
          ctx.tenantId,
          dto.appointmentType,
        );

        const now = new Date();
        const startsAt = new Date(dto.startsAt);
        if (dto.holdId) {
          const hold = await tx.appointmentHold.findFirst({
            where: { id: dto.holdId, tenantId: ctx.tenantId },
            select: { id: true, doctorProfileId: true, branchId: true, startsAt: true, kind: true, expiresAt: true },
          });
          if (!hold || hold.kind !== 'CHECKOUT') {
            throw AppError.conflict('HOLD_INVALID', 'The slot hold is no longer valid.');
          }
          if (hold.expiresAt <= now) {
            throw AppError.conflict('HOLD_EXPIRED', 'The slot hold has expired.');
          }
          if (
            hold.doctorProfileId !== dto.doctorId
            || hold.branchId !== dto.branchId
            || hold.startsAt.getTime() !== startsAt.getTime()
          ) {
            throw AppError.conflict('HOLD_MISMATCH', 'The slot hold does not match the selected doctor, branch, or time.');
          }
          await this.availabilityService.releaseHold(tx, ctx.tenantId, hold.id);
        }

        // Expired holds no longer reserve time, but their rows would still trip exclusion constraints.
        await tx.appointmentHold.deleteMany({
          where: { tenantId: ctx.tenantId, doctorProfileId: dto.doctorId, expiresAt: { lte: now } },
        });

        const staleMinutes = this.config.get('GOOGLE_STALE_SYNC_MINUTES', { infer: true });
        const syncHealth = (await calendarSyncHealthOf(tx, ctx.tenantId, [dto.doctorId], staleMinutes, now)).get(dto.doctorId);
        if (syncHealth && syncHealth.isStale && syncHealth.unavailablePolicy === 'BLOCK') {
          throw AppError.conflict(
            'CALENDAR_UNAVAILABLE',
            syncHealth.warning ?? 'Google Calendar is currently unavailable; booking is paused for this doctor.',
          );
        }

        const slot = await this.availabilityService.assertFree(tx, ctx.tenantId, {
          doctorId: dto.doctorId,
          branchId: dto.branchId,
          startsAt,
          durationMinutes,
        });

        const source: AppointmentSource = dto.source
          ?? (access.roles.includes('CLINIC_ADMIN') ? 'ADMIN' : 'RECEPTIONIST');
        const usesExternalPolicy = allowExternalSource && EXTERNAL_SOURCES.includes(source);
        const needsApproval = usesExternalPolicy
          ? settings.requireApprovalForExternal
          : settings.requireApprovalForStaff;
        const status: AppointmentStatus = needsApproval ? 'PENDING_APPROVAL' : 'CONFIRMED';
        const approvalExpiresAt = needsApproval
          ? new Date(now.getTime() + settings.approvalExpiryMinutes * 60_000)
          : null;

        const dateKey = localDay(slot.startsAt, clinic.timezone).replaceAll('-', '');
        const appointmentNumber = await this.numbering.next(tx, ctx.tenantId, clinic.code, dateKey);

        const appointment = await tx.appointment
          .create({
            data: {
              tenantId: ctx.tenantId,
              branchId: branch.id,
              doctorProfileId: doctor.id,
              patientId: patient.id,
              appointmentNumber,
              source,
              appointmentType,
              notes: dto.notes ?? null,
              status,
              startsAt: slot.startsAt,
              endsAt: slot.endsAt,
              createdBy: ctx.membershipId,
              approvalExpiresAt,
            },
          })
          .catch(rethrowSlotError);

        const statusLog = await tx.appointmentStatusLog.create({
          data: {
            tenantId: ctx.tenantId,
            appointmentId: appointment.id,
            fromStatus: null,
            toStatus: status,
            actorType: 'USER',
            actorId: ctx.userId,
            actorName: ctx.name,
            metadata: { source, autoConfirmed: !needsApproval },
          },
        });

        const eventMeta = {
          branchId: branch.id,
          doctorProfileId: doctor.id,
          appointmentNumber,
          status,
          source,
        };
        await this.outbox.enqueueAppointmentEvent(tx, {
          tenantId: ctx.tenantId,
          appointmentId: appointment.id,
          statusLogId: statusLog.id,
          eventType: 'appointment.created',
          metadata: eventMeta,
        });
        await this.outbox.enqueueAppointmentEvent(tx, {
          tenantId: ctx.tenantId,
          appointmentId: appointment.id,
          statusLogId: statusLog.id,
          eventType: needsApproval ? 'appointment.pending_approval' : 'appointment.approved',
          metadata: eventMeta,
        });

        if (!needsApproval) {
          const syncJobId = await this.calendarQueue.enqueueInTx(tx, {
            tenantId: ctx.tenantId,
            doctorProfileId: doctor.id,
            appointmentId: appointment.id,
            jobType: 'EVENT_CREATE',
            dedupeKey: `appt-create:${appointment.id}:${statusLog.id}`,
            payload: { appointmentNumber },
          });
          if (syncJobId) {
            pendingCalendarJob = { syncJobId, doctorProfileId: doctor.id, appointmentId: appointment.id };
          }
        }

        await this.audit.record(tx, ctx, {
          action: 'appointment.created',
          entityType: 'appointment',
          entityId: appointment.id,
          tenantId: ctx.tenantId,
          metadata: {
            appointmentNumber,
            doctorProfileId: doctor.id,
            branchId: branch.id,
            source,
            status,
          },
        });

        await tx.patientAccessLog.create({
          data: {
            tenantId: ctx.tenantId,
            patientId: patient.id,
            membershipId: ctx.membershipId,
            action: 'UPDATE',
            ip: ctx.ip,
            requestId: ctx.requestId,
          },
        });

        return {
          statusCode: 201,
          body: {
            id: appointment.id,
            appointmentNumber: appointment.appointmentNumber,
            status: appointment.status,
            source: appointment.source,
            appointmentType: appointment.appointmentType,
            notes: appointment.notes,
            startsAt: appointment.startsAt,
            endsAt: appointment.endsAt,
            approvalExpiresAt: appointment.approvalExpiresAt,
            rescheduleCount: appointment.rescheduleCount,
            createdAt: appointment.createdAt,
            updatedAt: appointment.updatedAt,
            doctor: { id: doctor.id, displayName: doctor.membership.displayName },
            branch: { id: branch.id, name: branch.name },
            // Never store decrypted phone numbers in idempotency_records.
            patient: {
              id: patient.id,
              fullName: patient.fullName,
              phone: maskPhone(decryptPhone(patient, cipher)),
            },
          },
        };
      }),
    );
    if (pendingCalendarJob) {
      const job = pendingCalendarJob as { syncJobId: string; doctorProfileId: string; appointmentId: string };
      void this.calendarQueue
        .dispatchToBullMq({
          syncJobId: job.syncJobId,
          tenantId: ctx.tenantId,
          doctorProfileId: job.doctorProfileId,
          appointmentId: job.appointmentId,
          jobType: 'EVENT_CREATE',
        })
        .catch(() => {});
    }
    return body;
  }

  /**
   * Books an appointment from a trusted external channel (e.g. WhatsApp self-service)
   * without impersonating a staff member. Enforces the exact same locks, availability,
   * Google Calendar BLOCK check, double-booking guard, numbering, approval policy, and outbox.
   */
  async createExternalBooking(
    tenantId: string,
    input: {
      branchId: string;
      doctorId: string;
      patientId: string;
      startsAt: Date;
      source: 'WHATSAPP';
      idempotencyKey: string;
      notes?: string;
    },
  ) {
    let pendingCalendarJob: { syncJobId: string; doctorProfileId: string; appointmentId: string } | null = null;
    const { body } = await this.db.tenant({ tenantId, userId: '' }, (tx) =>
      this.idempotency.run(tx, tenantId, 'appointments.external', input.idempotencyKey, {
        branchId: input.branchId,
        doctorId: input.doctorId,
        patientId: input.patientId,
        startsAt: input.startsAt.toISOString(),
        source: input.source,
      }, async () => {
        const [clinic] = await tx.$queryRaw<{ id: string; code: string; timezone: string }[]>`
          SELECT id, code, timezone FROM clinics WHERE id = ${tenantId}::uuid FOR SHARE
        `;
        if (!clinic) throw AppError.notFound('Clinic');

        await lockTenantPatient(tx, tenantId, input.patientId);
        await lockDoctor(tx, tenantId, input.doctorId);

        const doctor = await tx.doctorProfile.findFirst({
          where: { id: input.doctorId, tenantId, isActive: true, membership: { status: 'ACTIVE' } },
          select: { id: true, membership: { select: { displayName: true } } },
        });
        if (!doctor) throw AppError.notFound('Doctor');

        const branch = await tx.branch.findFirst({
          where: { id: input.branchId, tenantId, isActive: true },
          select: { id: true, name: true },
        });
        if (!branch) throw AppError.notFound('Branch');

        const patient = await tx.patient.findFirst({
          where: { id: input.patientId, tenantId, isActive: true, erasedAt: null, mergedIntoId: null },
          select: { id: true, fullName: true },
        });
        if (!patient) throw AppError.notFound('Patient');

        const { settings, appointmentType, durationMinutes } = await resolveAppointmentType(tx, tenantId, undefined);
        const now = new Date();

        await tx.appointmentHold.deleteMany({
          where: { tenantId, doctorProfileId: input.doctorId, expiresAt: { lte: now } },
        });

        const staleMinutes = this.config.get('GOOGLE_STALE_SYNC_MINUTES', { infer: true });
        const syncHealth = (await calendarSyncHealthOf(tx, tenantId, [input.doctorId], staleMinutes, now)).get(input.doctorId);
        if (syncHealth && syncHealth.isStale && syncHealth.unavailablePolicy === 'BLOCK') {
          throw AppError.conflict(
            'CALENDAR_UNAVAILABLE',
            syncHealth.warning ?? 'Google Calendar is currently unavailable; booking is paused for this doctor.',
          );
        }

        const slot = await this.availabilityService.assertFree(tx, tenantId, {
          doctorId: input.doctorId,
          branchId: input.branchId,
          startsAt: input.startsAt,
          durationMinutes,
        });

        // Prevent duplicate active bookings for the same patient (same or different date/doctor/branch).
        const existingActive = await findActiveAppointmentForPatient(tx, tenantId, patient.id, now);
        if (existingActive) {
          throw AppError.conflict(
            'DUPLICATE_ACTIVE_APPOINTMENT',
            'This patient already has an active upcoming appointment.',
            {
              existingAppointment: {
                id: existingActive.id,
                appointmentNumber: existingActive.appointmentNumber,
                status: existingActive.status,
                startsAt: existingActive.startsAt,
                branchName: existingActive.branch.name,
                doctorName: existingActive.doctorProfile.membership.displayName,
              },
            },
          );
        }

        const needsApproval = settings.requireApprovalForExternal;
        const status: AppointmentStatus = needsApproval ? 'PENDING_APPROVAL' : 'CONFIRMED';
        const approvalExpiresAt = needsApproval
          ? new Date(now.getTime() + settings.approvalExpiryMinutes * 60_000)
          : null;

        const dateKey = localDay(slot.startsAt, clinic.timezone).replaceAll('-', '');
        const appointmentNumber = await this.numbering.next(tx, tenantId, clinic.code, dateKey);

        const appointment = await tx.appointment
          .create({
            data: {
              tenantId,
              branchId: branch.id,
              doctorProfileId: doctor.id,
              patientId: patient.id,
              appointmentNumber,
              source: input.source,
              appointmentType,
              notes: input.notes ?? null,
              status,
              startsAt: slot.startsAt,
              endsAt: slot.endsAt,
              createdBy: null,
              approvalExpiresAt,
            },
          })
          .catch(rethrowSlotError);

        const statusLog = await tx.appointmentStatusLog.create({
          data: {
            tenantId,
            appointmentId: appointment.id,
            fromStatus: null,
            toStatus: status,
            actorType: 'SYSTEM',
            actorId: null,
            actorName: 'WhatsApp Bot',
            metadata: { source: input.source, autoConfirmed: !needsApproval },
          },
        });

        const eventMeta = {
          branchId: branch.id,
          doctorProfileId: doctor.id,
          appointmentNumber,
          status,
          source: input.source,
        };
        await this.outbox.enqueueAppointmentEvent(tx, {
          tenantId,
          appointmentId: appointment.id,
          statusLogId: statusLog.id,
          eventType: 'appointment.created',
          metadata: eventMeta,
        });
        await this.outbox.enqueueAppointmentEvent(tx, {
          tenantId,
          appointmentId: appointment.id,
          statusLogId: statusLog.id,
          eventType: needsApproval ? 'appointment.pending_approval' : 'appointment.approved',
          metadata: eventMeta,
        });

        if (!needsApproval) {
          const syncJobId = await this.calendarQueue.enqueueInTx(tx, {
            tenantId,
            doctorProfileId: doctor.id,
            appointmentId: appointment.id,
            jobType: 'EVENT_CREATE',
            dedupeKey: `appt-create:${appointment.id}:${statusLog.id}`,
            payload: { appointmentNumber },
          });
          if (syncJobId) {
            pendingCalendarJob = { syncJobId, doctorProfileId: doctor.id, appointmentId: appointment.id };
          }
        }

        await this.audit.record(tx, null, {
          action: 'appointment.created',
          entityType: 'appointment',
          entityId: appointment.id,
          tenantId,
          metadata: { appointmentNumber, doctorProfileId: doctor.id, branchId: branch.id, source: input.source, status },
        });

        return {
          statusCode: 201,
          body: {
            id: appointment.id,
            appointmentNumber: appointment.appointmentNumber,
            status: appointment.status,
            statusLogId: statusLog.id,
            startsAt: appointment.startsAt,
            endsAt: appointment.endsAt,
            doctorName: doctor.membership.displayName,
            branchName: branch.name,
            timezone: clinic.timezone,
          },
        };
      }),
    );

    if (pendingCalendarJob) {
      const job = pendingCalendarJob as { syncJobId: string; doctorProfileId: string; appointmentId: string };
      void this.calendarQueue
        .dispatchToBullMq({
          syncJobId: job.syncJobId,
          tenantId,
          doctorProfileId: job.doctorProfileId,
          appointmentId: job.appointmentId,
          jobType: 'EVENT_CREATE',
        })
        .catch(() => {});
    }
    return body;
  }

  async list(ctx: ClinicContext, q: AppointmentListQuery) {
    if (q.from && q.to && q.to < q.from) {
      throw AppError.badRequest('INVALID_DATES', 'The last day must not be before the first day.');
    }
    const cipher = await this.crypto.forTenant(ctx);
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      const timezone = await timezoneOf(tx, ctx.tenantId);

      const startsAt: Prisma.DateTimeFilter = {};
      if (q.from) startsAt.gte = toInstant(q.from, 0, timezone);
      if (q.to) startsAt.lt = toInstant(addDays(q.to, 1), 0, timezone);

      const term = q.search?.trim();
      const normalizedPhone = term ? normalizeValidPhone(term) : null;
      const searchWhere: Prisma.AppointmentWhereInput = term
        ? {
            OR: [
              { appointmentNumber: { contains: term, mode: 'insensitive' } },
              { patient: { fullName: { contains: term, mode: 'insensitive' } } },
              ...(normalizedPhone ? [{ patient: { phoneIndex: cipher.lookup(PHONE, normalizedPhone) } }] : []),
            ],
          }
        : {};

      const where: Prisma.AppointmentWhereInput = {
        AND: [
          { tenantId: ctx.tenantId },
          appointmentScopeWhere(access),
          {
            doctorProfileId: q.doctorId,
            branchId: q.branchId,
            status: q.status,
            source: q.source,
            ...(q.from || q.to ? { startsAt } : {}),
          },
          searchWhere,
        ],
      };

      const total = await tx.appointment.count({ where });
      const rows = await tx.appointment.findMany({
        where,
        orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
        ...toSkipTake(q),
        select: listSelect,
      });

      await logPatientAccessList(tx, ctx, rows);

      const patientIds = [...new Set(rows.map((r) => r.patient.id))];
      const now = new Date();
      const activeCounts = patientIds.length > 0
        ? await tx.appointment.groupBy({
            by: ['patientId'],
            where: {
              tenantId: ctx.tenantId,
              patientId: { in: patientIds },
              status: { in: OCCUPYING },
              endsAt: { gt: now },
            },
            _count: { _all: true },
          })
        : [];
      const dupMap = new Map(activeCounts.map((g) => [g.patientId, g._count._all]));

      return toPage(
        rows.map((r) => ({
          ...formatListRow(r, cipher, access),
          activeDuplicateCount: Math.max(0, (dupMap.get(r.patient.id) ?? 0) - 1),
        })),
        total,
        q,
      );
    });
  }

  summary(ctx: ClinicContext, q: AppointmentSummaryQuery) {
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      const timezone = await timezoneOf(tx, ctx.tenantId);
      const now = new Date();
      const todayKey = localDay(now, timezone);
      const todayStart = toInstant(todayKey, 0, timezone);
      const tomorrowStart = toInstant(addDays(todayKey, 1), 0, timezone);

      const baseWhere: Prisma.AppointmentWhereInput = {
        AND: [
          { tenantId: ctx.tenantId },
          appointmentScopeWhere(access),
          { doctorProfileId: q.doctorId, branchId: q.branchId },
        ],
      };

      const grouped = await tx.appointment.groupBy({
        by: ['status'],
        where: baseWhere,
        _count: { _all: true },
      });
      const counts = new Map<AppointmentStatus, number>(grouped.map((g) => [g.status, g._count._all]));
      const total = grouped.reduce((sum, g) => sum + g._count._all, 0);

      const today = await tx.appointment.count({
        where: { AND: [baseWhere, { startsAt: { gte: todayStart, lt: tomorrowStart } }] },
      });
      const upcoming = await tx.appointment.count({
        where: { AND: [baseWhere, { status: { in: OCCUPYING }, endsAt: { gt: now } }] },
      });

      const pendingApproval = counts.get('PENDING_APPROVAL') ?? 0;
      const isFullApprover = access.roles.includes('CLINIC_ADMIN')
        || (access.roles.includes('RECEPTIONIST') && access.approvesAppointments);
      const approvablePendingApproval = isFullApprover
        ? pendingApproval
        : access.roles.includes('DOCTOR')
          ? await tx.appointment.count({
            where: {
              AND: [
                baseWhere,
                { status: 'PENDING_APPROVAL', doctorProfile: { membershipId: access.membershipId } },
              ],
            },
          })
          : 0;

      return {
        today,
        total,
        pendingApproval,
        approvablePendingApproval,
        confirmed: counts.get('CONFIRMED') ?? 0,
        cancelled: counts.get('CANCELLED') ?? 0,
        completed: counts.get('COMPLETED') ?? 0,
        noShow: counts.get('NO_SHOW') ?? 0,
        upcoming,
      };
    });
  }

  async pendingApproval(ctx: ClinicContext, q: PendingApprovalQuery) {
    const cipher = await this.crypto.forTenant(ctx);
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      const where: Prisma.AppointmentWhereInput = {
        AND: [
          { tenantId: ctx.tenantId, status: 'PENDING_APPROVAL' },
          appointmentScopeWhere(access),
          { doctorProfileId: q.doctorId, branchId: q.branchId },
        ],
      };

      const total = await tx.appointment.count({ where });
      const rows = await tx.appointment.findMany({
        where,
        orderBy: [{ approvalExpiresAt: { sort: 'asc', nulls: 'last' } }, { startsAt: 'asc' }, { id: 'asc' }],
        ...toSkipTake(q),
        select: listSelect,
      });

      await logPatientAccessList(tx, ctx, rows);

      const patientIds = [...new Set(rows.map((r) => r.patient.id))];
      const now = new Date();
      const activeCounts = patientIds.length > 0
        ? await tx.appointment.groupBy({
            by: ['patientId'],
            where: {
              tenantId: ctx.tenantId,
              patientId: { in: patientIds },
              status: { in: OCCUPYING },
              endsAt: { gt: now },
            },
            _count: { _all: true },
          })
        : [];
      const dupMap = new Map(activeCounts.map((g) => [g.patientId, g._count._all]));

      return toPage(
        rows.map((r) => ({
          ...formatListRow(r, cipher, access),
          activeDuplicateCount: Math.max(0, (dupMap.get(r.patient.id) ?? 0) - 1),
        })),
        total,
        q,
      );
    });
  }

  async get(ctx: ClinicContext, id: string) {
    const cipher = await this.crypto.forTenant(ctx);
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      const row = await tx.appointment.findFirst({
        where: { AND: [{ id, tenantId: ctx.tenantId }, appointmentScopeWhere(access)] },
        include: {
          doctorProfile: { select: { id: true, membershipId: true, membership: { select: { displayName: true } } } },
          branch: { select: { id: true, name: true } },
          patient: { select: { id: true, fullName: true, familyRelationship: true, isVerified: true, phoneEncrypted: true, email: true, isActive: true } },
          rescheduleRequests: {
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            select: rescheduleSelect,
          },
          cancellation: { select: cancellationSelect },
          statusLogs: {
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: 1,
            select: { actorType: true, actorName: true, createdAt: true },
          },
          notificationDeliveries: {
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: 50,
            select: {
              id: true,
              channel: true,
              eventType: true,
              language: true,
              recipientMasked: true,
              status: true,
              providerName: true,
              providerMessageId: true,
              attemptCount: true,
              maxAttempts: true,
              scheduledFor: true,
              acceptedAt: true,
              sentAt: true,
              deliveredAt: true,
              readAt: true,
              failureCode: true,
              failureReason: true,
              createdAt: true,
            },
          },
        },
      });
      if (!row) throw AppError.notFound('Appointment');

      const creatorMembership = row.createdBy
        ? await tx.membership.findFirst({
            where: { id: row.createdBy, tenantId: ctx.tenantId },
            select: { displayName: true },
          })
        : null;
      const lastLog = row.statusLogs[0] ?? null;
      const otherActiveCount = OCCUPYING.includes(row.status) && row.endsAt > new Date()
        ? await tx.appointment.count({
            where: {
              tenantId: ctx.tenantId,
              patientId: row.patientId,
              id: { not: row.id },
              status: { in: OCCUPYING },
              endsAt: { gt: new Date() },
            },
          })
        : 0;

      await tx.patientAccessLog.create({
        data: {
          tenantId: ctx.tenantId,
          patientId: row.patientId,
          membershipId: ctx.membershipId,
          action: 'VIEW',
          ip: ctx.ip,
          requestId: ctx.requestId,
        },
      });

      return {
        id: row.id,
        appointmentNumber: row.appointmentNumber,
        status: row.status,
        source: row.source,
        appointmentType: row.appointmentType,
        notes: row.notes,
        startsAt: row.startsAt,
        endsAt: row.endsAt,
        createdBy: row.createdBy,
        createdByName: creatorMembership?.displayName ?? (row.source === 'WHATSAPP' ? 'WhatsApp Bot' : row.source === 'ONLINE' ? 'Patient (Online)' : 'System'),
        lastModifiedByName: lastLog ? (lastLog.actorName ?? (lastLog.actorType === 'SYSTEM' ? 'System' : 'Staff')) : null,
        lastModifiedAt: lastLog?.createdAt ?? row.updatedAt,
        approvalExpiresAt: row.approvalExpiresAt,
        decidedBy: row.decidedBy,
        decidedAt: row.decidedAt,
        decisionReason: row.decisionReason,
        cancelledBy: row.cancelledBy,
        cancelledAt: row.cancelledAt,
        cancellationReason: row.cancellationReason,
        completedAt: row.completedAt,
        noShowAt: row.noShowAt,
        rescheduleCount: row.rescheduleCount,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        canApprove: canApprove(access, row.doctorProfile.membershipId),
        canRetryNotifications: ctx.permissions.includes('clinic:update') || ctx.permissions.includes('appointment:manage'),
        activeDuplicateCount: otherActiveCount,
        doctor: { id: row.doctorProfile.id, displayName: row.doctorProfile.membership.displayName },
        branch: { id: row.branch.id, name: row.branch.name },
        patient: {
          id: row.patient.id,
          fullName: row.patient.fullName,
          familyRelationship: row.patient.familyRelationship,
          isVerified: row.patient.isVerified,
          phone: decryptPhone(row.patient, cipher),
          email: row.patient.email,
          isActive: row.patient.isActive,
        },
        rescheduleRequests: row.rescheduleRequests,
        cancellation: row.cancellation,
        notificationDeliveries: row.notificationDeliveries,
      };
    });
  }

  async reassignPatient(ctx: ClinicContext, id: string, dto: ReassignAppointmentPatientDto) {
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      const appt = await tx.appointment.findFirst({
        where: { AND: [{ id, tenantId: ctx.tenantId }, appointmentScopeWhere(access)] },
        select: { id: true, appointmentNumber: true, branchId: true, patientId: true, status: true, endsAt: true },
      });
      if (!appt) throw AppError.notFound('Appointment');
      assertBranchAllowed(access, appt.branchId);
      if (appt.patientId === dto.patientId) {
        throw AppError.conflict('SAME_PATIENT', 'Appointment is already linked to this patient.');
      }

      const [prevId, nextId] = [appt.patientId, dto.patientId].sort();
      await lockTenantPatient(tx, ctx.tenantId, prevId);
      await lockTenantPatient(tx, ctx.tenantId, nextId);

      const target = await tx.patient.findFirst({
        where: { id: dto.patientId, tenantId: ctx.tenantId, isActive: true, erasedAt: null, mergedIntoId: null },
        select: { id: true, fullName: true, familyRelationship: true },
      });
      if (!target) throw AppError.notFound('Patient');

      const now = new Date();
      if (OCCUPYING.includes(appt.status) && appt.endsAt > now && !dto.allowDuplicateActive) {
        const dup = await findActiveAppointmentForPatient(tx, ctx.tenantId, target.id, now, appt.id);
        if (dup) {
          throw AppError.conflict(
            'DUPLICATE_ACTIVE_APPOINTMENT',
            'Target patient already has another active upcoming appointment.',
            {
              existingAppointment: {
                id: dup.id,
                appointmentNumber: dup.appointmentNumber,
                status: dup.status,
                startsAt: dup.startsAt,
              },
            },
          );
        }
      }

      await tx.appointment.update({
        where: { id: appt.id },
        data: { patientId: target.id },
      });
      await tx.appointmentStatusLog.create({
        data: {
          tenantId: ctx.tenantId,
          appointmentId: appt.id,
          fromStatus: appt.status,
          toStatus: appt.status,
          actorType: 'USER',
          actorId: ctx.userId,
          actorName: ctx.name,
          reason: dto.reason ?? 'Patient association corrected by staff',
          metadata: { action: 'patient_reassigned', fromPatientId: appt.patientId, toPatientId: target.id },
        },
      });
      await this.audit.record(tx, ctx, {
        action: 'appointment.patient_reassigned',
        entityType: 'appointment',
        entityId: appt.id,
        tenantId: ctx.tenantId,
        metadata: { fromPatientId: appt.patientId, toPatientId: target.id },
      });
      await tx.patientAccessLog.createMany({
        data: [
          { tenantId: ctx.tenantId, patientId: appt.patientId, membershipId: ctx.membershipId, action: 'UPDATE', ip: ctx.ip, requestId: ctx.requestId },
          { tenantId: ctx.tenantId, patientId: target.id, membershipId: ctx.membershipId, action: 'UPDATE', ip: ctx.ip, requestId: ctx.requestId },
        ],
      });
      return {
        id: appt.id,
        appointmentNumber: appt.appointmentNumber,
        previousPatientId: appt.patientId,
        patient: { id: target.id, fullName: target.fullName, familyRelationship: target.familyRelationship },
      };
    });
  }

  history(ctx: ClinicContext, id: string) {
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      const appt = await tx.appointment.findFirst({
        where: { AND: [{ id, tenantId: ctx.tenantId }, appointmentScopeWhere(access)] },
        select: { id: true, appointmentNumber: true, status: true },
      });
      if (!appt) throw AppError.notFound('Appointment');

      const statusLogs = await tx.appointmentStatusLog.findMany({
        where: { tenantId: ctx.tenantId, appointmentId: id },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          fromStatus: true,
          toStatus: true,
          actorType: true,
          actorId: true,
          actorName: true,
          reason: true,
          metadata: true,
          createdAt: true,
        },
      });
      const rescheduleRequests = await tx.appointmentRescheduleRequest.findMany({
        where: { tenantId: ctx.tenantId, appointmentId: id },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: rescheduleSelect,
      });
      const cancellation = await tx.appointmentCancellation.findFirst({
        where: { tenantId: ctx.tenantId, appointmentId: id },
        select: cancellationSelect,
      });

      return {
        appointmentId: appt.id,
        appointmentNumber: appt.appointmentNumber,
        status: appt.status,
        statusLogs,
        rescheduleRequests,
        cancellation,
      };
    });
  }
}

async function logPatientAccessList(
  tx: Tx,
  ctx: ClinicContext,
  rows: readonly { patient: { id: string } }[],
): Promise<void> {
  const patientIds = [...new Set(rows.map((r) => r.patient.id))];
  if (patientIds.length === 0) return;
  await tx.patientAccessLog.createMany({
    data: patientIds.map((patientId) => ({
      tenantId: ctx.tenantId,
      patientId,
      membershipId: ctx.membershipId,
      action: 'LIST',
      ip: ctx.ip,
      requestId: ctx.requestId,
    })),
  });
}

export function formatListRow(
  r: ListRow,
  cipher: TenantCipher,
  access: Parameters<typeof canApprove>[0],
) {
  return {
    id: r.id,
    appointmentNumber: r.appointmentNumber,
    status: r.status,
    source: r.source,
    appointmentType: r.appointmentType,
    notes: r.notes,
    startsAt: r.startsAt,
    endsAt: r.endsAt,
    approvalExpiresAt: r.approvalExpiresAt,
    decidedBy: r.decidedBy,
    decidedAt: r.decidedAt,
    decisionReason: r.decisionReason,
    cancelledBy: r.cancelledBy,
    cancelledAt: r.cancelledAt,
    cancellationReason: r.cancellationReason,
    completedAt: r.completedAt,
    noShowAt: r.noShowAt,
    rescheduleCount: r.rescheduleCount,
    isWalkIn: r.isWalkIn,
    priority: r.priority,
    visitReason: r.visitReason,
    waitlistEntryId: r.waitlistEntryId,
    checkIn: r.checkIn,
    queueEntry: r.queueEntry
      ? { ...r.queueEntry, queueLabel: String(r.queueEntry.queueNumber).padStart(3, '0') }
      : null,
    noShowReview: r.noShowReview,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    canApprove: canApprove(access, r.doctorProfile.membershipId),
    doctor: { id: r.doctorProfile.id, displayName: r.doctorProfile.membership.displayName },
    branch: { id: r.branch.id, name: r.branch.name },
    patient: {
      id: r.patient.id,
      fullName: r.patient.fullName,
      familyRelationship: r.patient.familyRelationship,
      isVerified: r.patient.isVerified,
      phone: maskPhone(decryptPhone(r.patient, cipher)),
    },
  };
}
