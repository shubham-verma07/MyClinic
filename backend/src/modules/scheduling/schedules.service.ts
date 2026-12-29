import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { ClinicContext } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import { toPage, toSkipTake, type PageQuery } from '../../common/pagination.js';
import { DbService, type Tx } from '../../database/db.service.js';
import type { RequestStatus, ScheduleKind } from '../../generated/prisma/enums.js';
import { NotificationEventsService } from '../notifications/notification-events.service.js';
import { scheduleFor, scheduleProblems, type WeekSession } from './engine.js';
import { ScheduleHistory } from './history.service.js';
import { lockDoctor, sessionInclude, timezoneOf, todayOf, toRule, type ScheduleRow } from './rules.js';
import type { CreateBreakDto, CreateOverrideDto, DaySessionDto, PutScheduleDto, UpdateBreakDto } from './scheduling.dto.js';
import { settingsOf } from './settings.js';
import { addDays, formatTime, parseTime, toDate, toDay, weekdayOf, type Day } from './time.js';
import { changeRight, findDoctor, visibilityOf, type VisibleDoctor } from './visibility.js';

const toBreak = (b: ScheduleRow['sessions'][number]['breaks'][number]) => ({
  id: b.id, kind: b.kind, label: b.label, start: formatTime(b.startMinute), end: formatTime(b.endMinute),
});

export const toSchedule = (row: ScheduleRow) => ({
  id: row.id, kind: row.kind, status: row.status, effectiveFrom: toDay(row.effectiveFrom), effectiveTo: row.effectiveTo && toDay(row.effectiveTo),
  consultationMinutes: row.consultationMinutes, bufferMinutes: row.bufferMinutes, slotIntervalMinutes: row.slotIntervalMinutes,
  note: row.note, decisionNote: row.decisionNote, createdAt: row.createdAt,
  sessions: row.sessions.map((s) => ({
    id: s.id, weekday: s.weekday, branch: { id: s.branch.id, name: s.branch.name },
    start: formatTime(s.startMinute), end: formatTime(s.endMinute), breaks: s.breaks.map(toBreak),
  })),
});

interface NewSchedule {
  kind: ScheduleKind;
  from: Day;
  to: Day | null;
  sessions: (DaySessionDto & { weekday: number })[];
  consultationMinutes?: number | null;
  bufferMinutes?: number | null;
  slotIntervalMinutes?: number | null;
  note?: string | null;
}

/** Weekly hours, single-day changes and breaks. Every write holds the doctor's lock. */
@Injectable()
export class SchedulesService {
  constructor(
    private readonly db: DbService,
    private readonly history: ScheduleHistory,
    private readonly events: NotificationEventsService,
  ) {}

  /** Hours in force, planned changes, open requests and single days from today on. */
  get(ctx: ClinicContext, doctorId: string) {
    const { tenantId } = ctx;
    return this.db.tenant(ctx, async (tx) => {
      const doctor = await findDoctor(tx, ctx, doctorId);
      const timezone = await timezoneOf(tx, tenantId);
      const today = await todayOf(tx, tenantId);
      const rows = await tx.doctorSchedule.findMany({
        where: {
          tenantId, doctorProfileId: doctorId, status: { in: ['PENDING', 'APPROVED'] },
          OR: [{ effectiveTo: null }, { effectiveTo: { gte: toDate(today) } }],
        },
        orderBy: [{ effectiveFrom: 'asc' }, { createdAt: 'asc' }], include: sessionInclude,
      });
      const approved = rows.filter((r) => r.status === 'APPROVED');
      const weekly = approved.filter((r) => r.kind === 'WEEKLY');
      const current = scheduleFor(weekly.map(toRule), today);
      return {
        timezone, today,
        defaults: { consultationMinutes: doctor.consultationMinutes, bufferMinutes: doctor.bufferMinutes, slotIntervalMinutes: doctor.slotIntervalMinutes },
        current: weekly.filter((r) => r.id === current?.id).map(toSchedule)[0] ?? null,
        upcoming: weekly.filter((r) => toDay(r.effectiveFrom) > today).map(toSchedule),
        overrides: approved.filter((r) => r.kind === 'OVERRIDE').map(toSchedule),
        requests: rows.filter((r) => r.status === 'PENDING').map(toSchedule),
      };
    });
  }

  /** Adds a version from `effectiveFrom` on. Earlier days keep the hours they had. */
  put(ctx: ClinicContext, doctorId: string, dto: PutScheduleDto) {
    return this.change(ctx, doctorId, async (tx, doctor, status, today) => {
      const from = dto.effectiveFrom ?? today;
      if (from < today) throw AppError.badRequest('DATE_PASSED', 'New hours can start today at the earliest.');
      if (dto.effectiveTo && dto.effectiveTo < from) throw AppError.badRequest('INVALID_DATES', 'The last day must not be before the first day.');
      if (status === 'PENDING') {
        // A newer request replaces the one still waiting
        await tx.doctorSchedule.updateMany({ where: { tenantId: ctx.tenantId, doctorProfileId: doctorId, kind: 'WEEKLY', status: 'PENDING' }, data: { status: 'CANCELLED' } });
      }
      const row = await this.create(tx, ctx, doctor, status, { ...dto, kind: 'WEEKLY', from, to: dto.effectiveTo ?? null });
      await this.history.record(tx, ctx, doctor, status === 'PENDING' ? 'schedule.requested' : 'schedule.changed', row.id, toSchedule(row));
      if (status === 'APPROVED') {
        await this.events.emitInTx(tx, {
          tenantId: ctx.tenantId,
          eventType: 'doctor.schedule_changed',
          dedupeKey: `sched-changed:${row.id}`,
          doctorProfileId: doctor.id,
          metadata: { scheduleId: row.id },
        });
      }
      return toSchedule(row);
    });
  }

  /** Other hours, or a day off, on one date. Replaces an earlier change of the same date. */
  addOverride(ctx: ClinicContext, doctorId: string, dto: CreateOverrideDto) {
    return this.change(ctx, doctorId, async (tx, doctor, status, today) => {
      if (dto.date < today) throw AppError.badRequest('DATE_PASSED', 'Choose today or a later date.');
      await this.cancelOverrides(tx, ctx, doctorId, dto.date, status);
      const sessions = dto.sessions.map((s) => ({ ...s, weekday: weekdayOf(dto.date) }));
      const row = await this.create(tx, ctx, doctor, status, { kind: 'OVERRIDE', from: dto.date, to: dto.date, sessions, note: dto.note });
      await this.history.record(tx, ctx, doctor, status === 'PENDING' ? 'schedule.requested' : 'schedule.override_added', row.id, toSchedule(row));
      return toSchedule(row);
    });
  }

  /**
   * Withdraws a request, a planned version or a single-day change. A version that is
   * already in force ends yesterday. Afterwards the hours from before it apply again.
   */
  cancel(ctx: ClinicContext, doctorId: string, scheduleId: string) {
    const { tenantId } = ctx;
    return this.db.tenant(ctx, async (tx) => {
      const doctor = await findDoctor(tx, ctx, doctorId);
      const right = changeRight(ctx, doctor, (await settingsOf(tx, tenantId)).doctorSchedule);
      await lockDoctor(tx, tenantId, doctorId);
      const today = await todayOf(tx, tenantId);
      const row = await tx.doctorSchedule.findFirst({
        where: { id: scheduleId, tenantId, doctorProfileId: doctorId, status: { in: ['PENDING', 'APPROVED'] } },
      });
      if (!row) throw AppError.notFound('Schedule');
      if (row.status === 'APPROVED' && right !== 'DIRECT') throw AppError.forbidden('ASK_ADMIN', 'Your clinic admin makes these changes. Ask them.');
      if (row.effectiveTo && toDay(row.effectiveTo) < today) throw AppError.conflict('DATE_PASSED', 'These hours are already over.');
      const started = row.status === 'APPROVED' && toDay(row.effectiveFrom) < today;
      const saved = await tx.doctorSchedule.update({
        where: { id: scheduleId, tenantId }, include: sessionInclude,
        data: started ? { effectiveTo: toDate(addDays(today, -1)) } : { status: 'CANCELLED' },
      });
      await this.history.record(tx, ctx, doctor, 'schedule.cancelled', scheduleId, toSchedule(saved));
      return toSchedule(saved);
    });
  }

  requests(ctx: ClinicContext, q: PageQuery) {
    return this.db.tenant(ctx, async (tx) => {
      const { where: doctorProfile } = await visibilityOf(tx, ctx);
      const where = { tenantId: ctx.tenantId, status: 'PENDING' as const, doctorProfile };
      const total = await tx.doctorSchedule.count({ where });
      const rows = await tx.doctorSchedule.findMany({
        where, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], ...toSkipTake(q),
        include: { ...sessionInclude, doctorProfile: { select: { id: true, membership: { select: { displayName: true } } } } },
      });
      return toPage(rows.map((r) => ({
        ...toSchedule(r), doctor: { id: r.doctorProfile.id, displayName: r.doctorProfile.membership.displayName },
      })), total, q);
    });
  }

  decide(ctx: ClinicContext, scheduleId: string, approve: boolean, note?: string | null) {
    const { tenantId } = ctx;
    return this.db.tenant(ctx, async (tx) => {
      const found = await tx.doctorSchedule.findFirst({ where: { id: scheduleId, tenantId }, select: { doctorProfileId: true } });
      if (!found) throw AppError.notFound('Request');
      const doctor = await findDoctor(tx, ctx, found.doctorProfileId);
      await lockDoctor(tx, tenantId, doctor.id);
      const row = await tx.doctorSchedule.findFirstOrThrow({ where: { id: scheduleId, tenantId }, include: sessionInclude });
      if (row.status !== 'PENDING') throw AppError.conflict('ALREADY_DECIDED', 'This request was already decided or withdrawn.');
      let effectiveFrom = row.effectiveFrom;
      if (approve) {
        const today = await todayOf(tx, tenantId);
        if (row.effectiveTo && toDay(row.effectiveTo) < today) throw AppError.conflict('DATE_PASSED', 'The requested dates are over. Refuse the request instead.');
        // Approved late: the past stays as it was
        if (toDay(effectiveFrom) < today) effectiveFrom = toDate(today);
        this.assertBranches(doctor, row.sessions);
        if (row.kind === 'OVERRIDE') await this.cancelOverrides(tx, ctx, doctor.id, toDay(row.effectiveFrom), 'APPROVED');
      }
      const saved = await tx.doctorSchedule.update({
        where: { id: scheduleId, tenantId }, include: sessionInclude,
        data: { status: approve ? 'APPROVED' : 'REJECTED', effectiveFrom, decidedBy: ctx.membershipId, decidedAt: new Date(), decisionNote: note },
      });
      await this.history.record(tx, ctx, doctor, approve ? 'schedule.approved' : 'schedule.rejected', scheduleId, toSchedule(saved));
      if (approve) {
        await this.events.emitInTx(tx, {
          tenantId,
          eventType: 'doctor.schedule_changed',
          dedupeKey: `sched-approved:${scheduleId}`,
          doctorProfileId: doctor.id,
          metadata: { scheduleId },
        });
      }
      return toSchedule(saved);
    });
  }

  changes(ctx: ClinicContext, doctorId: string, q: PageQuery) {
    const where = { tenantId: ctx.tenantId, doctorProfileId: doctorId };
    return this.db.tenant(ctx, async (tx) => {
      await findDoctor(tx, ctx, doctorId);
      const total = await tx.scheduleChange.count({ where });
      const rows = await tx.scheduleChange.findMany({
        where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...toSkipTake(q),
        select: { id: true, action: true, entityId: true, snapshot: true, actorName: true, createdAt: true },
      });
      return toPage(rows, total, q);
    });
  }

  breaks(ctx: ClinicContext, doctorId: string) {
    return this.db.tenant(ctx, async (tx) => {
      await findDoctor(tx, ctx, doctorId);
      const row = await this.editable(tx, ctx, doctorId);
      return row?.sessions.flatMap((s) => s.breaks.map((b) => ({ ...toBreak(b), weekday: s.weekday, sessionId: s.id }))) ?? [];
    });
  }

  addBreak(ctx: ClinicContext, doctorId: string, dto: CreateBreakDto) {
    return this.changeBreak(ctx, doctorId, async (tx, doctor, row) => {
      const [start, end] = [parseTime(dto.start), parseTime(dto.end)];
      const session = row.sessions.find((s) => s.weekday === dto.weekday && s.startMinute <= start && end <= s.endMinute);
      if (!session) throw AppError.badRequest('INVALID_SCHEDULE', 'The break must be within the working hours of that day.');
      this.assertValid(doctor, row, [{ ...toWeekSession(session), breaks: [...toWeekSession(session).breaks, { start, end }] }]);
      const saved = await tx.doctorBreak.create({
        data: { tenantId: ctx.tenantId, sessionId: session.id, kind: dto.kind, label: dto.label, startMinute: start, endMinute: end },
      });
      const result = { ...toBreak(saved), weekday: session.weekday, sessionId: session.id };
      await this.history.record(tx, ctx, doctor, 'schedule.break_added', saved.id, result);
      return result;
    });
  }

  updateBreak(ctx: ClinicContext, doctorId: string, breakId: string, dto: UpdateBreakDto) {
    return this.changeBreak(ctx, doctorId, async (tx, doctor, row) => {
      const { session, existing } = findBreak(row, breakId);
      const start = dto.start === undefined ? existing.startMinute : parseTime(dto.start);
      const end = dto.end === undefined ? existing.endMinute : parseTime(dto.end);
      const others = session.breaks.filter((b) => b.id !== breakId).map((b) => ({ start: b.startMinute, end: b.endMinute }));
      this.assertValid(doctor, row, [{ ...toWeekSession(session), breaks: [...others, { start, end }] }]);
      const saved = await tx.doctorBreak.update({
        where: { id: breakId, tenantId: ctx.tenantId }, data: { startMinute: start, endMinute: end, kind: dto.kind, label: dto.label },
      });
      const result = { ...toBreak(saved), weekday: session.weekday, sessionId: session.id };
      await this.history.record(tx, ctx, doctor, 'schedule.break_changed', breakId, result);
      return result;
    });
  }

  async removeBreak(ctx: ClinicContext, doctorId: string, breakId: string): Promise<void> {
    await this.changeBreak(ctx, doctorId, async (tx, doctor, row) => {
      const { session, existing } = findBreak(row, breakId);
      await tx.doctorBreak.delete({ where: { id: breakId, tenantId: ctx.tenantId } });
      await this.history.record(tx, ctx, doctor, 'schedule.break_removed', breakId, { ...toBreak(existing), weekday: session.weekday });
    });
  }

  private change<T>(
    ctx: ClinicContext, doctorId: string, fn: (tx: Tx, doctor: VisibleDoctor, status: RequestStatus, today: Day) => Promise<T>,
  ): Promise<T> {
    return this.db.tenant(ctx, async (tx) => {
      const doctor = await findDoctor(tx, ctx, doctorId);
      const right = changeRight(ctx, doctor, (await settingsOf(tx, ctx.tenantId)).doctorSchedule);
      await lockDoctor(tx, ctx.tenantId, doctorId);
      // Read again: the branches may have changed while waiting for the lock
      return fn(tx, await findDoctor(tx, ctx, doctorId), right === 'DIRECT' ? 'APPROVED' : 'PENDING', await todayOf(tx, ctx.tenantId));
    });
  }

  private changeBreak<T>(ctx: ClinicContext, doctorId: string, fn: (tx: Tx, doctor: VisibleDoctor, row: ScheduleRow) => Promise<T>): Promise<T> {
    return this.change(ctx, doctorId, async (tx, doctor, status) => {
      if (status !== 'APPROVED') throw AppError.forbidden('ASK_ADMIN', 'Request new working hours instead. Your clinic admin decides on them.');
      const row = await this.editable(tx, ctx, doctorId);
      if (!row) throw AppError.conflict('NO_SCHEDULE', 'Set the working hours first.');
      return fn(tx, doctor, row);
    });
  }

  /** The week in force, or else the next planned one. */
  private async editable(tx: Tx, ctx: ClinicContext, doctorId: string): Promise<ScheduleRow | undefined> {
    const today = await todayOf(tx, ctx.tenantId);
    const rows = await tx.doctorSchedule.findMany({
      where: {
        tenantId: ctx.tenantId, doctorProfileId: doctorId, kind: 'WEEKLY', status: 'APPROVED',
        OR: [{ effectiveTo: null }, { effectiveTo: { gte: toDate(today) } }],
      },
      orderBy: { effectiveFrom: 'asc' }, include: sessionInclude,
    });
    const current = scheduleFor(rows.map(toRule), today);
    return rows.find((r) => (current ? r.id === current.id : toDay(r.effectiveFrom) > today));
  }

  private async create(tx: Tx, ctx: ClinicContext, doctor: VisibleDoctor, status: RequestStatus, s: NewSchedule): Promise<ScheduleRow> {
    const { tenantId } = ctx;
    const sizes = { consultationMinutes: s.consultationMinutes ?? null, bufferMinutes: s.bufferMinutes ?? null, slotIntervalMinutes: s.slotIntervalMinutes ?? null };
    const sessions = s.sessions.map((x) => ({
      id: randomUUID(), weekday: x.weekday, branchId: x.branchId, start: parseTime(x.start), end: parseTime(x.end),
      breaks: (x.breaks ?? []).map((b) => ({ kind: b.kind, label: b.label, start: parseTime(b.start), end: parseTime(b.end) })),
    }));
    this.assertValid(doctor, sizes, sessions);
    this.assertBranches(doctor, sessions);
    const direct = status === 'APPROVED';
    const { id } = await tx.doctorSchedule.create({
      data: {
        tenantId, doctorProfileId: doctor.id, kind: s.kind, status, effectiveFrom: toDate(s.from), effectiveTo: s.to && toDate(s.to), ...sizes, note: s.note,
        requestedBy: ctx.membershipId, decidedBy: direct ? ctx.membershipId : null, decidedAt: direct ? new Date() : null,
      },
    });
    await tx.doctorScheduleSession.createMany({
      data: sessions.map((x) => ({ id: x.id, tenantId, scheduleId: id, branchId: x.branchId, weekday: x.weekday, startMinute: x.start, endMinute: x.end })),
    });
    await tx.doctorBreak.createMany({
      data: sessions.flatMap((x) => x.breaks.map((b) => ({ tenantId, sessionId: x.id, kind: b.kind, label: b.label, startMinute: b.start, endMinute: b.end }))),
    });
    return tx.doctorSchedule.findFirstOrThrow({ where: { id, tenantId }, include: sessionInclude });
  }

  private assertValid(doctor: VisibleDoctor, own: Pick<ScheduleRow, 'consultationMinutes' | 'bufferMinutes' | 'slotIntervalMinutes'>, sessions: WeekSession[]): void {
    const problems = scheduleProblems(sessions, {
      consultationMinutes: own.consultationMinutes ?? doctor.consultationMinutes,
      bufferMinutes: own.bufferMinutes ?? doctor.bufferMinutes,
      slotIntervalMinutes: own.slotIntervalMinutes ?? doctor.slotIntervalMinutes,
    });
    if (problems.length > 0) throw AppError.badRequest('INVALID_SCHEDULE', problems.join(' '));
  }

  private assertBranches(doctor: VisibleDoctor, sessions: { branchId: string }[]): void {
    const open = doctor.membership.branches.filter((b) => b.branch.isActive).map((b) => b.branchId);
    if (sessions.some((s) => !open.includes(s.branchId))) {
      throw AppError.badRequest('BRANCH_NOT_ASSIGNED', 'Working hours need an open branch that the doctor is assigned to.');
    }
  }

  private async cancelOverrides(tx: Tx, ctx: ClinicContext, doctorId: string, date: Day, status: RequestStatus): Promise<void> {
    await tx.doctorSchedule.updateMany({
      where: { tenantId: ctx.tenantId, doctorProfileId: doctorId, kind: 'OVERRIDE', status, effectiveFrom: toDate(date) }, data: { status: 'CANCELLED' },
    });
  }
}

const toWeekSession = (s: ScheduleRow['sessions'][number]): WeekSession => ({
  weekday: s.weekday, start: s.startMinute, end: s.endMinute, breaks: s.breaks.map((b) => ({ start: b.startMinute, end: b.endMinute })),
});

function findBreak(row: ScheduleRow, breakId: string) {
  for (const session of row.sessions) {
    const existing = session.breaks.find((b) => b.id === breakId);
    if (existing) return { session, existing };
  }
  throw AppError.notFound('Break');
}
