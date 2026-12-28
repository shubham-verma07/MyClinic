import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { BRAND } from '../../common/brand.js';
import type { Actor } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import { toPage, toSkipTake } from '../../common/pagination.js';
import { DbService, type Tx } from '../../database/db.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { ClinicStatus } from '../../generated/prisma/enums.js';
import { AuditService } from '../audit/audit.service.js';
import { IdentityService } from '../identity/identity.service.js';
import { PrincipalService } from '../identity/principal.service.js';
import { Mailer } from '../mail/mailer.service.js';
import { MembershipInviter } from '../staff/membership-inviter.js';
import type { ClinicAdminDto, ClinicQuery, CreateClinicDto, UpdateClinicDto } from './clinics.dto.js';

/** Derives a clinic code (2-10 uppercase alphanumeric chars) from a slug. */
export function deriveClinicCode(slug: string): string {
  return slug.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().padEnd(2, 'X').slice(0, 10);
}

async function uniqueClinicCode(tx: Tx, slug: string): Promise<string> {
  const base = deriveClinicCode(slug);
  if (!(await tx.clinic.findUnique({ where: { code: base }, select: { id: true } }))) return base;
  const prefix = base.slice(0, 8);
  for (let i = 1; i < 100; i++) {
    const candidate = `${prefix}${String(i).padStart(2, '0')}`;
    if (!(await tx.clinic.findUnique({ where: { code: candidate }, select: { id: true } }))) return candidate;
  }
  return `${base.slice(0, 4)}${randomBytes(3).toString('hex').toUpperCase()}`;
}

/** Super Admin's view of clinics: the registry and its admins, not what happens inside. */
@Injectable()
export class ClinicsService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly identity: IdentityService,
    private readonly principals: PrincipalService,
    private readonly inviter: MembershipInviter,
    private readonly mailer: Mailer,
  ) {}

  list(actor: Actor, q: ClinicQuery) {
    const search = q.search?.trim();
    const where: Prisma.ClinicWhereInput = {
      status: q.status,
      OR: search
        ? [
            { name: { contains: search, mode: 'insensitive' } },
            { slug: { contains: search.toLowerCase() } },
            { city: { contains: search, mode: 'insensitive' } },
          ]
        : undefined,
    };
    return this.db.platform(actor.userId, async (tx) => {
      const total = await tx.clinic.count({ where });
      const rows = await tx.clinic.findMany({
        where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...toSkipTake(q),
        include: { _count: { select: { branches: true, memberships: { where: { status: 'ACTIVE' } } } } },
      });
      return toPage(rows.map(({ _count, ...c }) => ({ ...c, branchCount: _count.branches, staffCount: _count.memberships })), total, q);
    });
  }

  get(actor: Actor, id: string) {
    return this.db.platform(actor.userId, (tx) => this.read(tx, id));
  }

  async create(actor: Actor, { admin, ...data }: CreateClinicDto) {
    const created = await this.db.platform(actor.userId, async (tx) => {
      if (await tx.clinic.findUnique({ where: { slug: data.slug }, select: { id: true } })) {
        throw AppError.conflict('SLUG_TAKEN', 'Another clinic already uses this short name.');
      }
      const code = await uniqueClinicCode(tx, data.slug);
      const clinic = await tx.clinic.create({ data: { ...data, code } });
      await this.audit.record(tx, actor, {
        action: 'clinic.created', entityType: 'clinic', entityId: clinic.id, tenantId: clinic.id, metadata: { name: clinic.name },
      });
      const { invitation } = await this.inviter.invite(tx, actor, { ...admin, tenantId: clinic.id, roles: ['CLINIC_ADMIN'] });
      return { clinic: await this.read(tx, clinic.id), invitation };
    });
    return { clinic: created.clinic, invitation: await this.mailer.deliver(created.invitation, created.clinic.name) };
  }

  async update(actor: Actor, id: string, dto: UpdateClinicDto) {
    const clinic = await this.db.platform(actor.userId, async (tx) => {
      await this.read(tx, id);
      await tx.clinic.update({ where: { id }, data: { ...dto } });
      await this.audit.record(tx, actor, {
        action: 'clinic.updated', entityType: 'clinic', entityId: id, tenantId: id,
        metadata: { fields: Object.entries(dto).filter(([, v]) => v !== undefined).map(([k]) => k) },
      });
      return this.read(tx, id);
    });
    await this.invalidateStaff(actor, id);
    return clinic;
  }

  async setStatus(actor: Actor, id: string, status: ClinicStatus) {
    const clinic = await this.db.platform(actor.userId, async (tx) => {
      const { count } = await tx.clinic.updateMany({
        where: { id, status: { not: status } },
        data: { status, suspendedAt: status === 'SUSPENDED' ? new Date() : null },
      });
      if (count > 0) {
        await this.audit.record(tx, actor, {
          action: status === 'SUSPENDED' ? 'clinic.suspended' : 'clinic.reactivated',
          entityType: 'clinic', entityId: id, tenantId: id,
        });
      }
      return this.read(tx, id);
    });
    await this.invalidateStaff(actor, id);
    return clinic;
  }

  async inviteAdmin(actor: Actor, clinicId: string, dto: ClinicAdminDto) {
    const { link, name } = await this.db.platform(actor.userId, async (tx) => {
      const { name } = await this.read(tx, clinicId);
      const { invitation } = await this.inviter.invite(tx, actor, { ...dto, tenantId: clinicId, roles: ['CLINIC_ADMIN'] });
      return { link: invitation, name };
    });
    return this.mailer.deliver(link, name);
  }

  async renewAdminInvitation(actor: Actor, clinicId: string, membershipId: string) {
    const { link, name } = await this.db.platform(actor.userId, async (tx) => {
      await this.findAdmin(tx, clinicId, membershipId);
      const { name } = await this.read(tx, clinicId);
      return { link: await this.inviter.renew(tx, actor, clinicId, membershipId), name };
    });
    return this.mailer.deliver(link, name);
  }

  /** The link works once, for one hour. With e-mail configured it goes to the admin only. */
  async issueAdminPasswordReset(actor: Actor, clinicId: string, membershipId: string) {
    const link = await this.db.platform(actor.userId, async (tx) => {
      const admin = await this.findAdmin(tx, clinicId, membershipId);
      if (admin.status !== 'ACTIVE') throw AppError.conflict('NOT_ACTIVE', 'This admin has not joined the clinic yet.');
      if (admin.user.isSuperAdmin) throw AppError.forbidden('FORBIDDEN', `${BRAND.admin} passwords cannot be reset here.`);
      await this.audit.record(tx, actor, {
        action: 'auth.password_reset_issued', entityType: 'user', entityId: admin.userId, tenantId: clinicId,
        metadata: { name: admin.displayName },
      });
      return this.identity.issuePasswordReset(tx, admin.userId);
    });
    return this.mailer.deliver(link);
  }

  private async read(tx: Tx, id: string) {
    const clinic = await tx.clinic.findUnique({
      where: { id },
      include: {
        _count: { select: { branches: true, memberships: { where: { status: 'ACTIVE' } } } },
        memberships: {
          where: { roles: { has: 'CLINIC_ADMIN' } },
          orderBy: { createdAt: 'asc' },
          select: { id: true, displayName: true, status: true, joinedAt: true, user: { select: { email: true, lastLoginAt: true } } },
        },
      },
    });
    if (!clinic) throw AppError.notFound('Clinic');
    const { _count, memberships, ...rest } = clinic;
    return {
      ...rest,
      branchCount: _count.branches,
      staffCount: _count.memberships,
      admins: memberships.map(({ user, ...m }) => ({ ...m, email: user.email, lastLoginAt: user.lastLoginAt })),
    };
  }

  private async findAdmin(tx: Tx, tenantId: string, id: string) {
    const admin = await tx.membership.findFirst({
      where: { id, tenantId, roles: { has: 'CLINIC_ADMIN' } }, include: { user: { select: { isSuperAdmin: true } } },
    });
    if (!admin) throw AppError.notFound('Clinic admin');
    return admin;
  }

  private async invalidateStaff(actor: Actor, tenantId: string): Promise<void> {
    const members = await this.db.platform(actor.userId, (tx) =>
      tx.membership.findMany({ where: { tenantId }, select: { userId: true } }));
    await this.principals.invalidate(...members.map((m) => m.userId));
  }
}
