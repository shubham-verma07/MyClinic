import { Injectable } from '@nestjs/common';
import type { ClinicContext } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import { toPage, toSkipTake } from '../../common/pagination.js';
import { DbService, type Tx } from '../../database/db.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { RateLimiter } from '../../redis/rate-limiter.js';
import { AuditService } from '../audit/audit.service.js';
import { IdentityService } from '../identity/identity.service.js';
import { PrincipalService } from '../identity/principal.service.js';
import { Mailer } from '../mail/mailer.service.js';
import { MembershipInviter } from './membership-inviter.js';
import type { DoctorProfileDto, InviteStaffDto, StaffQuery, UpdateStaffDto } from './staff.dto.js';

const staffSelect = {
  id: true, displayName: true, phone: true, roles: true, status: true, joinedAt: true, createdAt: true,
  user: { select: { email: true } },
  branches: { select: { branch: { select: { id: true, name: true } } } },
  doctorProfile: { select: { id: true, specialization: true, registrationNumber: true, consultationMinutes: true } },
} satisfies Prisma.MembershipSelect;

type StaffRow = Prisma.MembershipGetPayload<{ select: typeof staffSelect }>;

const toStaff = ({ user, branches, doctorProfile, ...row }: StaffRow) => ({
  ...row,
  email: user.email,
  branches: branches.map((b) => b.branch),
  // The profile row outlives the role so that history stays intact; show it only to doctors.
  doctorProfile: row.roles.includes('DOCTOR') ? doctorProfile : null,
});

@Injectable()
export class StaffService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly identity: IdentityService,
    private readonly principals: PrincipalService,
    private readonly inviter: MembershipInviter,
    private readonly mailer: Mailer,
    private readonly limiter: RateLimiter,
  ) {}

  list(ctx: ClinicContext, q: StaffQuery) {
    const search = q.search?.trim();
    const where: Prisma.MembershipWhereInput = {
      tenantId: ctx.tenantId,
      status: q.status,
      roles: q.role ? { has: q.role } : undefined,
      OR: search
        ? [
            { displayName: { contains: search, mode: 'insensitive' } },
            { user: { email: { contains: search.toLowerCase() } } },
          ]
        : undefined,
    };
    return this.db.tenant(ctx, async (tx) => {
      const total = await tx.membership.count({ where });
      const rows = await tx.membership.findMany({
        where, select: staffSelect, orderBy: [{ displayName: 'asc' }, { id: 'asc' }], ...toSkipTake(q),
      });
      return toPage(rows.map(toStaff), total, q);
    });
  }

  get(ctx: ClinicContext, id: string) {
    return this.db.tenant(ctx, (tx) => this.read(tx, ctx, id));
  }

  async invite(ctx: ClinicContext, dto: InviteStaffDto) {
    await this.limitInvitations(ctx);
    const { staff, invitation, clinicName } = await this.db.tenant(ctx, async (tx) => {
      const { membershipId, invitation } = await this.inviter.invite(tx, ctx, {
        tenantId: ctx.tenantId, email: dto.email, displayName: dto.displayName, phone: dto.phone, roles: dto.roles,
      });
      if (dto.branchIds) await this.setBranches(tx, ctx, membershipId, dto.branchIds);
      if (dto.roles.includes('DOCTOR')) await this.saveDoctorProfile(tx, ctx, membershipId, dto.doctorProfile);
      return { staff: await this.read(tx, ctx, membershipId), invitation, clinicName: await this.clinicName(tx, ctx) };
    });
    return { staff, invitation: await this.mailer.deliver(invitation, clinicName) };
  }

  async update(ctx: ClinicContext, id: string, dto: UpdateStaffDto) {
    const { staff, userId } = await this.db.tenant(ctx, async (tx) => {
      const before = await this.lock(tx, ctx, id);
      if (dto.roles && before.status === 'ACTIVE' && before.roles.includes('CLINIC_ADMIN') && !dto.roles.includes('CLINIC_ADMIN')) {
        await this.assertAnotherAdmin(tx, ctx, id);
      }
      await tx.membership.update({
        where: { id, tenantId: ctx.tenantId },
        data: { displayName: dto.displayName, phone: dto.phone, roles: dto.roles },
      });
      if (dto.branchIds) await this.setBranches(tx, ctx, id, dto.branchIds);
      if ((dto.roles ?? before.roles).includes('DOCTOR')) await this.saveDoctorProfile(tx, ctx, id, dto.doctorProfile);
      await this.audit.record(tx, ctx, {
        action: 'staff.updated', entityType: 'membership', entityId: id, tenantId: ctx.tenantId,
        metadata: {
          name: dto.displayName ?? before.displayName,
          fields: changedFields(dto),
          ...(dto.roles ? { rolesBefore: before.roles, rolesAfter: dto.roles } : {}),
        },
      });
      return { staff: await this.read(tx, ctx, id), userId: before.userId };
    });
    await this.principals.invalidate(userId);
    return staff;
  }

  async disable(ctx: ClinicContext, id: string) {
    const { staff, userId } = await this.db.tenant(ctx, async (tx) => {
      const before = await this.lock(tx, ctx, id);
      if (before.status !== 'DISABLED') {
        if (before.status === 'ACTIVE' && before.roles.includes('CLINIC_ADMIN')) await this.assertAnotherAdmin(tx, ctx, id);
        await tx.membership.update({ where: { id, tenantId: ctx.tenantId }, data: { status: 'DISABLED' } });
        await this.identity.revokeInvitations(tx, ctx.tenantId, id);
        await this.audit.record(tx, ctx, {
          action: 'staff.disabled', entityType: 'membership', entityId: id, tenantId: ctx.tenantId,
          metadata: { name: before.displayName },
        });
      }
      return { staff: await this.read(tx, ctx, id), userId: before.userId };
    });
    await this.principals.invalidate(userId);
    return staff;
  }

  async enable(ctx: ClinicContext, id: string) {
    const { staff, userId } = await this.db.tenant(ctx, async (tx) => {
      const before = await this.lock(tx, ctx, id);
      if (before.status === 'DISABLED') {
        // Someone who never accepted goes back to pending and needs a fresh link.
        const status = before.joinedAt ? 'ACTIVE' : 'INVITED';
        await tx.membership.update({ where: { id, tenantId: ctx.tenantId }, data: { status } });
        await this.audit.record(tx, ctx, {
          action: 'staff.enabled', entityType: 'membership', entityId: id, tenantId: ctx.tenantId,
          metadata: { name: before.displayName },
        });
      }
      return { staff: await this.read(tx, ctx, id), userId: before.userId };
    });
    await this.principals.invalidate(userId);
    return staff;
  }

  async renewInvitation(ctx: ClinicContext, id: string) {
    await this.limitInvitations(ctx);
    const { link, clinicName } = await this.db.tenant(ctx, async (tx) => ({
      link: await this.inviter.renew(tx, ctx, ctx.tenantId, id), clinicName: await this.clinicName(tx, ctx),
    }));
    return this.mailer.deliver(link, clinicName);
  }

  /** Invitations go to addresses the clinic chooses: without a cap it could send spam in our name. */
  private limitInvitations(ctx: ClinicContext): Promise<void> {
    return this.limiter.consume(`invitations:${ctx.tenantId}`, 60, 3600);
  }

  private async clinicName(tx: Tx, ctx: ClinicContext): Promise<string> {
    return (await tx.clinic.findUniqueOrThrow({ where: { id: ctx.tenantId }, select: { name: true } })).name;
  }

  private async read(tx: Tx, ctx: ClinicContext, id: string) {
    const row = await tx.membership.findFirst({ where: { id, tenantId: ctx.tenantId }, select: staffSelect });
    if (!row) throw AppError.notFound('Staff member');
    return toStaff(row);
  }

  /** Locks the clinic row first: staff changes in one clinic run one at a time, so the last-admin check holds. */
  private async lock(tx: Tx, ctx: ClinicContext, id: string) {
    await tx.$queryRaw`SELECT id FROM clinics WHERE id = ${ctx.tenantId}::uuid FOR UPDATE`;
    const row = await tx.membership.findFirst({ where: { id, tenantId: ctx.tenantId } });
    if (!row) throw AppError.notFound('Staff member');
    return row;
  }

  private async assertAnotherAdmin(tx: Tx, ctx: ClinicContext, exceptId: string): Promise<void> {
    const others = await tx.membership.count({
      where: { tenantId: ctx.tenantId, id: { not: exceptId }, status: 'ACTIVE', roles: { has: 'CLINIC_ADMIN' } },
    });
    if (others === 0) {
      throw AppError.conflict('LAST_ADMIN', 'A clinic needs at least one active admin. Make someone else an admin first.');
    }
  }

  private async setBranches(tx: Tx, ctx: ClinicContext, membershipId: string, branchIds: string[]): Promise<void> {
    const { tenantId } = ctx;
    const known = await tx.branch.count({ where: { tenantId, id: { in: branchIds } } });
    if (known !== branchIds.length) throw AppError.badRequest('UNKNOWN_BRANCH', 'One of the selected branches does not exist.');
    await tx.membershipBranch.deleteMany({ where: { tenantId, membershipId } });
    await tx.membershipBranch.createMany({ data: branchIds.map((branchId) => ({ tenantId, membershipId, branchId })) });
  }

  private async saveDoctorProfile(tx: Tx, ctx: ClinicContext, membershipId: string, dto: DoctorProfileDto = {}) {
    const { tenantId } = ctx;
    const data = {
      specialization: dto.specialization, registrationNumber: dto.registrationNumber, consultationMinutes: dto.consultationMinutes,
    };
    await tx.doctorProfile.upsert({
      where: { tenantId_membershipId: { tenantId, membershipId } },
      create: { tenantId, membershipId, ...data },
      update: data,
    });
  }
}

const changedFields = (dto: object) => Object.entries(dto).filter(([, v]) => v !== undefined).map(([k]) => k);
