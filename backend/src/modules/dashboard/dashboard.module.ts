import { Controller, Get, Module } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CurrentActor, CurrentClinic, RequirePermission, SuperAdminOnly } from '../../common/access.js';
import type { Actor, ClinicContext } from '../../common/access.js';
import { DbService } from '../../database/db.service.js';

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
}

@Module({ controllers: [DashboardController] })
export class DashboardModule {}
