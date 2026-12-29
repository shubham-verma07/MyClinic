import { Controller, Get, Module } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentActor, CurrentClinic, RequirePermission, SuperAdminOnly } from '../../common/access.js';
import type { Actor, ClinicContext } from '../../common/access.js';
import { DbService } from '../../database/db.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { actorAccessOf, appointmentScopeWhere } from '../appointments/appointment-visibility.js';
import { localDay, toInstant } from '../scheduling/time.js';

const THIRTY_DAYS_MS = 30 * 86_400_000;

@ApiTags('Dashboards')
@Controller()
export class DashboardController {
  constructor(private readonly db: DbService) {}

  @Get('platform/dashboard') @SuperAdminOnly()
  platform(@CurrentActor() actor: Actor) {
    return this.db.platform(actor.userId, async (tx) => ({
      activeClinics: await tx.clinic.count({ where: { status: 'ACTIVE' } }),
      suspendedClinics: await tx.clinic.count({ where: { status: 'SUSPENDED' } }),
      newClinics30d: await tx.clinic.count({ where: { createdAt: { gte: new Date(Date.now() - THIRTY_DAYS_MS) } } }),
      activeStaff: await tx.membership.count({ where: { status: 'ACTIVE' } }),
      branches: await tx.branch.count({ where: { isActive: true } }),
      /** Clinics nobody can manage yet, because no admin has accepted an invitation. */
      clinicsWithoutAdmin: await tx.clinic.findMany({
        where: { status: 'ACTIVE', memberships: { none: { status: 'ACTIVE', roles: { has: 'CLINIC_ADMIN' } } } },
        select: { id: true, name: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
        take: 10,
      }),
    }));
  }

  @Get('clinic/dashboard') @RequirePermission('clinic:read')
  clinic(@CurrentClinic() ctx: ClinicContext) {
    const { tenantId } = ctx;
    return this.db.tenant(ctx, async (tx) => ({
      activeBranches: await tx.branch.count({ where: { tenantId, isActive: true } }),
      activeStaff: await tx.membership.count({ where: { tenantId, status: 'ACTIVE' } }),
      doctors: await tx.membership.count({ where: { tenantId, status: 'ACTIVE', roles: { has: 'DOCTOR' } } }),
      receptionists: await tx.membership.count({ where: { tenantId, status: 'ACTIVE', roles: { has: 'RECEPTIONIST' } } }),
      admins: await tx.membership.count({ where: { tenantId, status: 'ACTIVE', roles: { has: 'CLINIC_ADMIN' } } }),
      pendingInvitations: await tx.membership.count({ where: { tenantId, status: 'INVITED' } }),
      pendingLeaves: await tx.doctorLeave.count({ where: { tenantId, status: 'PENDING' } }),
      pendingScheduleRequests: await tx.doctorSchedule.count({ where: { tenantId, status: 'PENDING' } }),
      profileComplete: Boolean(
        await tx.clinic.findFirst({
          where: { id: tenantId, phone: { not: null }, addressLine: { not: null }, city: { not: null } }, select: { id: true },
        }),
      ),
    }));
  }

  @Get('clinic/analytics')
  @RequirePermission('appointment:read')
  @ApiOperation({ summary: 'Tenant-scoped patient and appointment analytics respecting role visibility' })
  analytics(@CurrentClinic() ctx: ClinicContext) {
    const { tenantId } = ctx;
    const canSeeAllPatients = ctx.permissions.includes('appointment:read-all') && ctx.permissions.includes('patient:read');
    return this.db.tenant(ctx, async (tx) => {
      const clinic = await tx.clinic.findUnique({ where: { id: tenantId }, select: { timezone: true } });
      const timezone = clinic?.timezone ?? 'Asia/Kolkata';
      const todayKey = localDay(new Date(), timezone);
      const monthKey = `${todayKey.slice(0, 7)}-01`;
      const startOfToday = toInstant(todayKey, 0, timezone);
      const startOfMonth = toInstant(monthKey, 0, timezone);

      const access = await actorAccessOf(tx, ctx);
      const apptScope: Prisma.AppointmentWhereInput = { AND: [{ tenantId }, appointmentScopeWhere(access)] };

      const [statusGroups, sourceGroups, doctorGroups] = await Promise.all([
        tx.appointment.groupBy({ by: ['status'], where: apptScope, _count: { _all: true } }),
        tx.appointment.groupBy({ by: ['source'], where: apptScope, _count: { _all: true } }),
        tx.appointment.groupBy({ by: ['doctorProfileId', 'status'], where: apptScope, _count: { _all: true } }),
      ]);

      const statusMap = new Map(statusGroups.map((g) => [g.status, g._count._all]));
      const totalAppointments = [...statusMap.values()].reduce((acc, n) => acc + n, 0);
      const completed = statusMap.get('COMPLETED') ?? 0;
      const noShow = statusMap.get('NO_SHOW') ?? 0;
      const resolvedCount = completed + noShow;
      const noShowRate = resolvedCount > 0 ? Math.round((noShow / resolvedCount) * 1000) / 10 : 0;

      const doctorIds = [...new Set(doctorGroups.map((g) => g.doctorProfileId))];
      const doctorRows = doctorIds.length > 0
        ? await tx.doctorProfile.findMany({
          where: { tenantId, id: { in: doctorIds } },
          select: { id: true, membership: { select: { displayName: true } } },
        })
        : [];
      const docNameMap = new Map(doctorRows.map((d) => [d.id, d.membership.displayName]));
      const byDoctorMap = new Map<string, {
        doctorId: string;
        displayName: string;
        total: number;
        pendingApproval: number;
        confirmed: number;
        completed: number;
        cancelled: number;
        noShow: number;
      }>();
      for (const g of doctorGroups) {
        let entry = byDoctorMap.get(g.doctorProfileId);
        if (!entry) {
          entry = {
            doctorId: g.doctorProfileId,
            displayName: docNameMap.get(g.doctorProfileId) ?? 'Doctor',
            total: 0,
            pendingApproval: 0,
            confirmed: 0,
            completed: 0,
            cancelled: 0,
            noShow: 0,
          };
          byDoctorMap.set(g.doctorProfileId, entry);
        }
        entry.total += g._count._all;
        if (g.status === 'PENDING_APPROVAL') entry.pendingApproval += g._count._all;
        if (g.status === 'CONFIRMED' || g.status === 'RESCHEDULE_REQUESTED') entry.confirmed += g._count._all;
        if (g.status === 'COMPLETED') entry.completed += g._count._all;
        if (g.status === 'CANCELLED' || g.status === 'REJECTED' || g.status === 'EXPIRED') entry.cancelled += g._count._all;
        if (g.status === 'NO_SHOW') entry.noShow += g._count._all;
      }

      const basePatientWhere: Prisma.PatientWhereInput = { tenantId, erasedAt: null, mergedIntoId: null };
      const patients = canSeeAllPatients
        ? await (async () => {
          const [total, newToday, newThisMonth, sourceCounts, verifiedCounts] = await Promise.all([
            tx.patient.count({ where: basePatientWhere }),
            tx.patient.count({ where: { ...basePatientWhere, createdAt: { gte: startOfToday } } }),
            tx.patient.count({ where: { ...basePatientWhere, createdAt: { gte: startOfMonth } } }),
            tx.patient.groupBy({ by: ['registrationSource'], where: basePatientWhere, _count: { _all: true } }),
            tx.patient.groupBy({ by: ['isVerified'], where: basePatientWhere, _count: { _all: true } }),
          ]);
          const sMap = new Map(sourceCounts.map((s) => [s.registrationSource, s._count._all]));
          const vMap = new Map(verifiedCounts.map((v) => [v.isVerified, v._count._all]));
          return {
            scoped: false as const,
            total,
            newToday,
            newThisMonth,
            whatsapp: sMap.get('WHATSAPP') ?? 0,
            manual: sMap.get('MANUAL') ?? 0,
            verified: vMap.get(true) ?? 0,
            unverified: vMap.get(false) ?? 0,
          };
        })()
        : null;

      return {
        patients,
        appointments: {
          total: totalAppointments,
          pendingApproval: statusMap.get('PENDING_APPROVAL') ?? 0,
          confirmed: statusMap.get('CONFIRMED') ?? 0,
          rescheduled: statusMap.get('RESCHEDULE_REQUESTED') ?? 0,
          completed,
          cancelled: statusMap.get('CANCELLED') ?? 0,
          rejected: statusMap.get('REJECTED') ?? 0,
          expired: statusMap.get('EXPIRED') ?? 0,
          noShow,
          noShowRate,
        },
        byDoctor: [...byDoctorMap.values()].sort((a, b) => b.total - a.total),
        bySource: sourceGroups
          .map((g) => ({ source: g.source, count: g._count._all }))
          .sort((a, b) => b.count - a.count),
      };
    });
  }
}

@Module({ controllers: [DashboardController] })
export class DashboardModule {}
