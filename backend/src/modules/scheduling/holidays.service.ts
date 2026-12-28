import { Injectable } from '@nestjs/common';
import type { ClinicContext } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import { toPage, toSkipTake } from '../../common/pagination.js';
import { DbService, type Tx } from '../../database/db.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { AuditService } from '../audit/audit.service.js';
import type { CreateHolidayDto, HolidayQuery, SettingsDto, UpdateHolidayDto } from './scheduling.dto.js';
import { settingsOf } from './settings.js';
import { formatTime, parseTime, toDate, toDay } from './time.js';

const include = { branch: { select: { id: true, name: true } } } satisfies Prisma.ClinicHolidayInclude;
const toHoliday = ({ tenantId: _t, branchId: _b, date, ...h }: Prisma.ClinicHolidayGetPayload<{ include: typeof include }>) => ({ ...h, date: toDay(date) });

/** Days on which the clinic or one branch is closed, and the clinic's scheduling rules. */
@Injectable()
export class HolidaysService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  list(ctx: ClinicContext, q: HolidayQuery) {
    const year = q.year && { from: toDate(`${q.year}-01-01`), to: toDate(`${q.year}-12-31`) };
    const where: Prisma.ClinicHolidayWhereInput = {
      tenantId: ctx.tenantId,
      AND: [
        year ? { date: { lte: year.to }, OR: [{ isAnnual: true }, { date: { gte: year.from } }] } : {},
        q.branchId ? { OR: [{ branchId: null }, { branchId: q.branchId }] } : {},
      ],
    };
    return this.db.tenant(ctx, async (tx) => {
      const total = await tx.clinicHoliday.count({ where });
      const rows = await tx.clinicHoliday.findMany({ where, include, orderBy: [{ date: 'asc' }, { id: 'asc' }], ...toSkipTake(q) });
      return toPage(rows.map(toHoliday), total, q);
    });
  }

  create(ctx: ClinicContext, { date, ...dto }: CreateHolidayDto) {
    const { tenantId } = ctx;
    return this.db.tenant(ctx, async (tx) => {
      await this.assertUsable(tx, ctx, date, dto.branchId ?? null);
      const row = await tx.clinicHoliday.create({ data: { ...dto, tenantId, date: toDate(date) }, include });
      await this.audit.record(tx, ctx, { action: 'holiday.added', entityType: 'holiday', entityId: row.id, tenantId, metadata: { name: row.name } });
      return toHoliday(row);
    });
  }

  update(ctx: ClinicContext, id: string, { date, ...dto }: UpdateHolidayDto) {
    const { tenantId } = ctx;
    return this.db.tenant(ctx, async (tx) => {
      const before = await this.find(tx, ctx, id);
      await this.assertUsable(tx, ctx, date ?? toDay(before.date), dto.branchId === undefined ? before.branchId : dto.branchId, id);
      const row = await tx.clinicHoliday.update({ where: { id, tenantId }, data: { ...dto, date: date && toDate(date) }, include });
      await this.audit.record(tx, ctx, { action: 'holiday.changed', entityType: 'holiday', entityId: id, tenantId, metadata: { name: row.name } });
      return toHoliday(row);
    });
  }

  async remove(ctx: ClinicContext, id: string): Promise<void> {
    const { tenantId } = ctx;
    await this.db.tenant(ctx, async (tx) => {
      const { name } = await this.find(tx, ctx, id);
      await tx.clinicHoliday.delete({ where: { id, tenantId } });
      await this.audit.record(tx, ctx, { action: 'holiday.removed', entityType: 'holiday', entityId: id, tenantId, metadata: { name } });
    });
  }

  settings(ctx: ClinicContext) {
    return this.db.tenant(ctx, async (tx) => {
      const { halfDayMinute, ...rules } = await settingsOf(tx, ctx.tenantId);
      return { ...rules, halfDayTime: formatTime(halfDayMinute) };
    });
  }

  async updateSettings(ctx: ClinicContext, { halfDayTime, appointmentTypes, ...dto }: SettingsDto) {
    const { tenantId } = ctx;
    const halfDayMinute = halfDayTime === undefined ? undefined : parseTime(halfDayTime);
    if (halfDayMinute === 0 || halfDayMinute === 1440) throw AppError.badRequest('INVALID_TIME', 'Choose a time during the day.');
    const normalizedTypes = appointmentTypes?.map(({ code, label, durationMinutes }) => ({ code, label, durationMinutes }));
    await this.db.tenant(ctx, async (tx) => {
      const data = { ...dto, halfDayMinute, appointmentTypes: normalizedTypes };
      await tx.schedulingSettings.upsert({ where: { tenantId }, create: { tenantId, ...data }, update: data });
      await this.audit.record(tx, ctx, { action: 'scheduling.rules_changed', entityType: 'clinic', entityId: tenantId, tenantId });
    });
    return this.settings(ctx);
  }

  private async find(tx: Tx, ctx: ClinicContext, id: string) {
    const row = await tx.clinicHoliday.findFirst({ where: { id, tenantId: ctx.tenantId } });
    if (!row) throw AppError.notFound('Holiday');
    return row;
  }

  private async assertUsable(tx: Tx, ctx: ClinicContext, date: string, branchId: string | null, exceptId?: string): Promise<void> {
    const { tenantId } = ctx;
    if (branchId && !(await tx.branch.findFirst({ where: { id: branchId, tenantId }, select: { id: true } }))) {
      throw AppError.badRequest('UNKNOWN_BRANCH', 'This branch does not exist.');
    }
    const same = await tx.clinicHoliday.findFirst({ where: { tenantId, branchId, date: toDate(date), id: exceptId ? { not: exceptId } : undefined }, select: { name: true } });
    if (same) throw AppError.conflict('HOLIDAY_EXISTS', `${same.name} is already on this date.`);
  }
}
