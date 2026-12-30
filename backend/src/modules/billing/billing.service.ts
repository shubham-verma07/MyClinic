import { Injectable } from '@nestjs/common';
import type { Actor, ClinicContext } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import { DbService } from '../../database/db.service.js';
import { AuditService } from '../audit/audit.service.js';
import type { AssignSubscriptionDto, CreatePlanDto, UpdatePlanDto } from './billing.dto.js';
import type { Entitlements } from './billing.port.js';

const PLAN_SELECT = {
  id: true,
  code: true,
  name: true,
  description: true,
  monthlyPrice: true,
  currency: true,
  maxBranches: true,
  maxStaff: true,
  maxDoctors: true,
  isActive: true,
  createdAt: true,
} as const;

@Injectable()
export class BillingService implements Entitlements {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  /** Returns active license limits for a clinic (Phase 7), falling back to legacy subscription plans. Null limits mean unlimited. */
  async limitsFor(tenantId: string): Promise<{ maxBranches: number | null; maxStaff: number | null; maxDoctors: number | null }> {
    const scope = { tenantId, userId: '' };
    return this.db.tenant(scope, async (tx) => {
      const license = await tx.clinicLicense.findFirst({
        where: { tenantId, status: { in: ['ACTIVE', 'EXPIRING_SOON', 'EXPIRED'] } },
        orderBy: [{ createdAt: 'desc' }],
        select: { branchLimit: true, staffLimit: true, doctorLimit: true },
      });
      if (license) {
        return { maxBranches: license.branchLimit, maxStaff: license.staffLimit, maxDoctors: license.doctorLimit };
      }
      const sub = await tx.subscription.findFirst({
        where: { tenantId, status: { in: ['ACTIVE', 'TRIALING'] } },
        orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
        select: { plan: { select: { maxBranches: true, maxStaff: true, maxDoctors: true } } },
      });
      if (!sub) return { maxBranches: null, maxStaff: null, maxDoctors: null };
      return { maxBranches: sub.plan.maxBranches, maxStaff: sub.plan.maxStaff, maxDoctors: sub.plan.maxDoctors };
    });
  }

  listPlans(userId: string) {
    return this.db.platform(userId, (tx) => tx.subscriptionPlan.findMany({
      orderBy: [{ monthlyPrice: 'asc' }, { name: 'asc' }],
      select: {
        ...PLAN_SELECT,
        _count: { select: { subscriptions: true } },
      },
    })).then((rows) => rows.map(({ _count, ...p }) => ({ ...p, subscriptionCount: _count.subscriptions })));
  }

  async createPlan(ctx: Actor, dto: CreatePlanDto) {
    try {
      return await this.db.platform(ctx.userId, async (tx) => {
        const plan = await tx.subscriptionPlan.create({
          data: {
            code: dto.code,
            name: dto.name,
            description: dto.description ?? null,
            monthlyPrice: dto.monthlyPrice,
            currency: dto.currency ?? 'INR',
            maxBranches: dto.maxBranches ?? null,
            maxStaff: dto.maxStaff ?? null,
            maxDoctors: dto.maxDoctors ?? null,
          },
          select: PLAN_SELECT,
        });
        await this.audit.record(tx, ctx, {
          action: 'billing.plan_created',
          entityType: 'subscription_plan',
          entityId: plan.id,
          metadata: { code: plan.code, monthlyPrice: plan.monthlyPrice },
        });
        return plan;
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') {
        throw AppError.conflict('PLAN_CODE_TAKEN', 'Another plan already uses this code.');
      }
      throw err;
    }
  }

  updatePlan(ctx: Actor, id: string, dto: UpdatePlanDto) {
    return this.db.platform(ctx.userId, async (tx) => {
      const existing = await tx.subscriptionPlan.findUnique({ where: { id }, select: { id: true } });
      if (!existing) throw AppError.notFound('Subscription plan');
      const plan = await tx.subscriptionPlan.update({
        where: { id },
        data: {
          ...(dto.name !== undefined ? { name: dto.name } : {}),
          ...(dto.description !== undefined ? { description: dto.description } : {}),
          ...(dto.monthlyPrice !== undefined ? { monthlyPrice: dto.monthlyPrice } : {}),
          ...(dto.maxBranches !== undefined ? { maxBranches: dto.maxBranches } : {}),
          ...(dto.maxStaff !== undefined ? { maxStaff: dto.maxStaff } : {}),
          ...(dto.maxDoctors !== undefined ? { maxDoctors: dto.maxDoctors } : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        },
        select: PLAN_SELECT,
      });
      await this.audit.record(tx, ctx, {
        action: 'billing.plan_updated',
        entityType: 'subscription_plan',
        entityId: plan.id,
        metadata: { code: plan.code },
      });
      return plan;
    });
  }

  getPlatformSubscription(userId: string, clinicId: string) {
    return this.db.platform(userId, async (tx) => {
      const clinic = await tx.clinic.findUnique({ where: { id: clinicId }, select: { id: true } });
      if (!clinic) throw AppError.notFound('Clinic');
      return tx.subscription.findFirst({
        where: { tenantId: clinicId },
        orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
        select: {
          id: true,
          status: true,
          currentPeriodEnd: true,
          createdAt: true,
          updatedAt: true,
          plan: { select: PLAN_SELECT },
        },
      });
    });
  }

  assignSubscription(ctx: Actor, clinicId: string, dto: AssignSubscriptionDto) {
    return this.db.platform(ctx.userId, async (tx) => {
      const clinic = await tx.clinic.findUnique({ where: { id: clinicId }, select: { id: true } });
      if (!clinic) throw AppError.notFound('Clinic');
      const plan = await tx.subscriptionPlan.findUnique({ where: { id: dto.planId }, select: PLAN_SELECT });
      if (!plan) throw AppError.notFound('Subscription plan');

      const existing = await tx.subscription.findFirst({
        where: { tenantId: clinicId },
        orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
        select: { id: true, planId: true, currentPeriodEnd: true },
      });
      if (!plan.isActive && existing?.planId !== plan.id) {
        throw AppError.conflict('PLAN_INACTIVE', 'Cannot assign an inactive subscription plan.');
      }
      const currentPeriodEnd = dto.currentPeriodEnd === undefined
        ? (existing?.currentPeriodEnd ?? null)
        : (dto.currentPeriodEnd ? new Date(dto.currentPeriodEnd) : null);
      const sub = existing
        ? await tx.subscription.update({
          where: { id: existing.id },
          data: { planId: plan.id, status: dto.status, currentPeriodEnd },
          select: { id: true, status: true, currentPeriodEnd: true, createdAt: true, updatedAt: true, plan: { select: PLAN_SELECT } },
        })
        : await tx.subscription.create({
          data: { tenantId: clinicId, planId: plan.id, status: dto.status, currentPeriodEnd },
          select: { id: true, status: true, currentPeriodEnd: true, createdAt: true, updatedAt: true, plan: { select: PLAN_SELECT } },
        });
      await this.audit.record(tx, ctx, {
        action: 'billing.subscription_updated',
        entityType: 'subscription',
        entityId: sub.id,
        tenantId: clinicId,
        metadata: { planCode: plan.code, status: dto.status },
      });
      return sub;
    });
  }

  getClinicSubscription(ctx: ClinicContext) {
    return this.db.tenant(ctx, async (tx) => {
      const [subscription, branches, staff, doctors, patients] = await Promise.all([
        tx.subscription.findFirst({
          where: { tenantId: ctx.tenantId },
          orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
          select: {
            id: true,
            status: true,
            currentPeriodEnd: true,
            updatedAt: true,
            plan: { select: PLAN_SELECT },
          },
        }),
        tx.branch.count({ where: { tenantId: ctx.tenantId, isActive: true } }),
        tx.membership.count({ where: { tenantId: ctx.tenantId, status: { in: ['ACTIVE', 'INVITED'] } } }),
        tx.doctorProfile.count({ where: { tenantId: ctx.tenantId, isActive: true } }),
        tx.patient.count({ where: { tenantId: ctx.tenantId, erasedAt: null, mergedIntoId: null } }),
      ]);
      return {
        subscription,
        usage: { branches, staff, doctors, patients },
      };
    });
  }
}
