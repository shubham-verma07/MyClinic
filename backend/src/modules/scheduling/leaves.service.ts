import { Injectable } from '@nestjs/common';
import type { ClinicContext } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import { toPage, toSkipTake } from '../../common/pagination.js';
import { DbService, type Tx } from '../../database/db.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { RequestStatus } from '../../generated/prisma/enums.js';
import { NotificationEventsService } from '../notifications/notification-events.service.js';
import { AvailabilityService } from './availability.service.js';
import { ScheduleHistory } from './history.service.js';
import { lockDoctor, todayOf } from './rules.js';
import type { ClinicLeaveQuery, CreateLeaveDto, UpdateLeaveDto } from './scheduling.dto.js';
import { settingsOf } from './settings.js';
import { addDays, formatTime, MINUTES_PER_DAY, parseTime, toDate, toDay } from './time.js';
import { changeRight, findDoctor, seesDetails, visibilityOf, type VisibleDoctor } from './visibility.js';

type LeaveRow = Prisma.DoctorLeaveGetPayload<object>;

/** Why somebody is away is personal: others learn only that they are. */
const toLeave = (row: LeaveRow, details: boolean) => ({
  id: row.id, doctorId: row.doctorProfileId, status: row.status, duration: row.duration, startDate: toDay(row.startDate), endDate: toDay(row.endDate),
  half: row.duration !== 'HALF_DAY' ? null : row.startMinute === 0 ? 'FIRST' as const : 'SECOND' as const,
  start: formatTime(row.startMinute), end: formatTime(row.endMinute), createdAt: row.createdAt,
  category: details ? row.category : null, note: details ? row.note : null, decisionNote: details ? row.decisionNote : null,
});

@Injectable()
export class LeavesService {
  constructor(
    private readonly db: DbService,
    private readonly history: ScheduleHistory,
    private readonly availability: AvailabilityService,
    private readonly events: NotificationEventsService,
  ) {}

  list(ctx: ClinicContext, q: ClinicLeaveQuery) {
    return this.db.tenant(ctx, async (tx) => {
      // An unknown doctor is an error, an empty list would hide it
      if (q.doctorId) await findDoctor(tx, ctx, q.doctorId);
      const { where: doctorProfile } = await visibilityOf(tx, ctx);
      const where: Prisma.DoctorLeaveWhereInput = {
        tenantId: ctx.tenantId, status: q.status, doctorProfileId: q.doctorId, doctorProfile,
        endDate: q.from ? { gte: toDate(q.from) } : undefined, startDate: q.to ? { lte: toDate(q.to) } : undefined,
      };
      const total = await tx.doctorLeave.count({ where });
      const rows = await tx.doctorLeave.findMany({
        where, orderBy: [{ startDate: 'desc' }, { id: 'desc' }], ...toSkipTake(q),
        include: { doctorProfile: { select: { membershipId: true, membership: { select: { displayName: true } } } } },
      });
      return toPage(rows.map((r) => ({
        ...toLeave(r, seesDetails(ctx, r.doctorProfile)), doctor: { id: r.doctorProfileId, displayName: r.doctorProfile.membership.displayName },
      })), total, q);
    });
  }

  create(ctx: ClinicContext, doctorId: string, dto: CreateLeaveDto) {
    return this.write(ctx, doctorId, async (tx, doctor, status, today) => {
      if (!ctx.permissions.includes('schedule:manage') && dto.startDate < today) {
        throw AppError.badRequest('DATE_PASSED', 'Choose today or a later date. Your clinic admin can record past leave.');
      }
      const period = await this.period(tx, ctx, dto);
      await this.assertNoOverlap(tx, ctx, doctorId, period);
      const row = await tx.doctorLeave.create({
        data: { tenantId: ctx.tenantId, doctorProfileId: doctorId, ...period, category: dto.category, note: dto.note, requestedBy: ctx.membershipId, ...this.decision(ctx, status) },
      });
      await this.history.record(tx, ctx, doctor, status === 'PENDING' ? 'leave.requested' : 'leave.added', row.id, toLeave(row, true));
      return this.withConflicts(tx, ctx, row);
    });
  }

  update(ctx: ClinicContext, doctorId: string, leaveId: string, dto: UpdateLeaveDto) {
    return this.write(ctx, doctorId, async (tx, doctor, status, today) => {
      const before = await this.open(tx, ctx, doctorId, leaveId);
      if (before.status === 'APPROVED' && status === 'PENDING') {
        throw AppError.conflict('ALREADY_DECIDED', 'This leave is approved. Cancel it and request the new dates.');
      }
      if (!ctx.permissions.includes('schedule:manage') && (dto.startDate ?? toDay(before.startDate)) < today) {
        throw AppError.badRequest('DATE_PASSED', 'Choose today or a later date.');
      }
      const old = toLeave(before, true);
      const duration = dto.duration ?? before.duration;
      const period = await this.period(tx, ctx, {
        duration, startDate: dto.startDate ?? old.startDate,
        endDate: dto.endDate ?? (duration === 'FULL_DAY' && before.duration === 'FULL_DAY' && !dto.startDate ? old.endDate : undefined),
        half: dto.half ?? old.half ?? undefined,
        start: dto.start ?? (before.duration === 'CUSTOM' ? old.start : undefined), end: dto.end ?? (before.duration === 'CUSTOM' ? old.end : undefined),
      });
      await this.assertNoOverlap(tx, ctx, doctorId, period, leaveId);
      const row = await tx.doctorLeave.update({
        where: { id: leaveId, tenantId: ctx.tenantId }, data: { ...period, category: dto.category, note: dto.note, ...this.decision(ctx, status) },
      });
      await this.history.record(tx, ctx, doctor, 'leave.changed', leaveId, toLeave(row, true));
      return this.withConflicts(tx, ctx, row);
    });
  }

  cancel(ctx: ClinicContext, doctorId: string, leaveId: string) {
    return this.write(ctx, doctorId, async (tx, doctor, _status, today) => {
      const before = await this.open(tx, ctx, doctorId, leaveId);
      if (toDay(before.endDate) < today) throw AppError.conflict('DATE_PASSED', 'This leave is already over.');
      const row = await tx.doctorLeave.update({ where: { id: leaveId, tenantId: ctx.tenantId }, data: { status: 'CANCELLED' } });
      await this.history.record(tx, ctx, doctor, 'leave.cancelled', leaveId, toLeave(row, true));
      return toLeave(row, true);
    });
  }

  decide(ctx: ClinicContext, leaveId: string, approve: boolean, note?: string | null) {
    const { tenantId } = ctx;
    return this.db.tenant(ctx, async (tx) => {
      const found = await tx.doctorLeave.findFirst({ where: { id: leaveId, tenantId }, select: { doctorProfileId: true } });
      if (!found) throw AppError.notFound('Leave');
      const doctor = await findDoctor(tx, ctx, found.doctorProfileId);
      await lockDoctor(tx, tenantId, doctor.id);
      const before = await tx.doctorLeave.findFirstOrThrow({ where: { id: leaveId, tenantId } });
      if (before.status !== 'PENDING') throw AppError.conflict('ALREADY_DECIDED', 'This request was already decided or withdrawn.');
      const row = await tx.doctorLeave.update({
        where: { id: leaveId, tenantId },
        data: { status: approve ? 'APPROVED' : 'REJECTED', decidedBy: ctx.membershipId, decidedAt: new Date(), decisionNote: note },
      });
      await this.history.record(tx, ctx, doctor, approve ? 'leave.approved' : 'leave.rejected', leaveId, toLeave(row, true));
      await this.events.emitInTx(tx, {
        tenantId,
        eventType: approve ? 'doctor.leave_approved' : 'doctor.leave_rejected',
        dedupeKey: `leave-decision:${leaveId}:${approve ? 'approved' : 'rejected'}`,
        doctorProfileId: doctor.id,
        metadata: { leaveId },
      });
      return this.withConflicts(tx, ctx, row);
    });
  }

  private write<T>(
    ctx: ClinicContext, doctorId: string, fn: (tx: Tx, doctor: VisibleDoctor, status: RequestStatus, today: string) => Promise<T>,
  ): Promise<T> {
    return this.db.tenant(ctx, async (tx) => {
      const doctor = await findDoctor(tx, ctx, doctorId);
      const right = changeRight(ctx, doctor, (await settingsOf(tx, ctx.tenantId)).doctorLeave);
      await lockDoctor(tx, ctx.tenantId, doctorId);
      // A receptionist may enter leave for a doctor; approving it stays with the admin
      const direct = ctx.permissions.includes('schedule:approve') || (right === 'DIRECT' && doctor.membershipId === ctx.membershipId);
      return fn(tx, doctor, direct ? 'APPROVED' : 'PENDING', await todayOf(tx, ctx.tenantId));
    });
  }

  private decision(ctx: ClinicContext, status: RequestStatus) {
    return status === 'APPROVED' ? { status, decidedBy: ctx.membershipId, decidedAt: new Date() } : { status, decidedBy: null, decidedAt: null };
  }

  private async open(tx: Tx, ctx: ClinicContext, doctorId: string, leaveId: string): Promise<LeaveRow> {
    const row = await tx.doctorLeave.findFirst({ where: { id: leaveId, tenantId: ctx.tenantId, doctorProfileId: doctorId } });
    if (!row) throw AppError.notFound('Leave');
    if (row.status !== 'PENDING' && row.status !== 'APPROVED') throw AppError.conflict('LEAVE_CLOSED', 'This leave was refused or cancelled.');
    return row;
  }

  private async period(tx: Tx, ctx: ClinicContext, dto: Pick<CreateLeaveDto, 'duration' | 'startDate' | 'endDate' | 'half' | 'start' | 'end'>) {
    const startDate = dto.startDate;
    const endDate = dto.endDate ?? startDate;
    if (endDate < startDate) throw AppError.badRequest('INVALID_DATES', 'The last day must not be before the first day.');
    if (endDate > addDays(startDate, 366)) throw AppError.badRequest('INVALID_DATES', 'One entry covers at most a year.');
    if (dto.duration !== 'FULL_DAY' && endDate !== startDate) throw AppError.badRequest('INVALID_DATES', 'Only full days can span several dates.');
    let [startMinute, endMinute] = [0, MINUTES_PER_DAY];
    if (dto.duration === 'HALF_DAY') {
      if (!dto.half) throw AppError.badRequest('HALF_REQUIRED', 'Choose the first or the second half of the day.');
      const { halfDayMinute } = await settingsOf(tx, ctx.tenantId);
      if (dto.half === 'FIRST') endMinute = halfDayMinute;
      else startMinute = halfDayMinute;
    }
    if (dto.duration === 'CUSTOM') {
      if (!dto.start || !dto.end) throw AppError.badRequest('TIMES_REQUIRED', 'Enter when the leave starts and ends.');
      [startMinute, endMinute] = [parseTime(dto.start), parseTime(dto.end)];
      if (endMinute <= startMinute) throw AppError.badRequest('INVALID_DATES', 'The leave must end after it starts.');
    }
    return { duration: dto.duration, startDate: toDate(startDate), endDate: toDate(endDate), startMinute, endMinute };
  }

  private async assertNoOverlap(tx: Tx, ctx: ClinicContext, doctorId: string, p: Awaited<ReturnType<LeavesService['period']>>, exceptId?: string) {
    const near = await tx.doctorLeave.findMany({
      where: {
        tenantId: ctx.tenantId, doctorProfileId: doctorId, status: { in: ['PENDING', 'APPROVED'] }, id: exceptId ? { not: exceptId } : undefined,
        startDate: { lte: p.endDate }, endDate: { gte: p.startDate },
      },
    });
    // Leave within one day may share it with other leave; anything longer covers whole days
    const sameDay = (l: LeaveRow) => +l.startDate === +l.endDate && +p.startDate === +p.endDate;
    if (near.some((l) => !sameDay(l) || (l.startMinute < p.endMinute && p.startMinute < l.endMinute))) {
      throw AppError.conflict('LEAVE_OVERLAP', 'The doctor already has leave, or a request for it, in this period.');
    }
  }

  /** Appointments in the way. They stay as they are; somebody has to call the patients. */
  private async withConflicts(tx: Tx, ctx: ClinicContext, row: LeaveRow) {
    const conflicts = row.status !== 'APPROVED' ? [] : (await this.availability.findConflicts(
      tx, ctx.tenantId, { doctorProfileId: row.doctorProfileId }, toDate(addDays(toDay(row.endDate), 2)),
    )).filter((c) => c.reason === 'LEAVE');
    return { ...toLeave(row, true), conflicts };
  }
}
