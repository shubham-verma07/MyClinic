import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { BRAND } from '../../common/brand.js';
import type { Actor } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import { toPage, toSkipTake } from '../../common/pagination.js';
import { DbService, type Tx } from '../../database/db.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import type { ClinicStatus } from '../../generated/prisma/enums.js';
import { AuditService } from '../audit/audit.service.js';
import { IdentityService, type IssuedLink } from '../identity/identity.service.js';
import { PrincipalService } from '../identity/principal.service.js';
import { Mailer } from '../mail/mailer.service.js';
import { MembershipInviter } from '../staff/membership-inviter.js';
import type { ClinicAdminDto, ClinicQuery, CreateClinicDto, UpdateClinicDto } from './clinics.dto.js';

const BASE36 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const MAX_CODE_ATTEMPTS = 24;

/** Derives a clinic code (2-10 uppercase alphanumeric chars) from a slug. */
export function deriveClinicCode(slug: string): string {
  return slug.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().padEnd(2, 'X').slice(0, 10);
}

/** Candidate `attempt`: 0 = bare base, 1..15 = base-36 suffix matching migration backfill, 16.. = random. */
function clinicCodeCandidate(base: string, attempt: number): string {
  if (attempt === 0) return base;
  if (attempt >= 16) return `${base.slice(0, 4)}${randomBytes(3).toString('hex').toUpperCase()}`;
  let digits = '';
  let n = attempt;
  while (n > 0) {
    digits = BASE36[n % 36] + digits;
    n = Math.floor(n / 36);
  }
  const suffix = digits.padStart(2, '0');
  return `${base.slice(0, 10 - suffix.length)}${suffix}`;
}

interface DriverCause {
  originalCode?: string;
  originalMessage?: string;
  constraint?: { fields?: string[]; index?: string };
}

function driverCauseOf(e: unknown): DriverCause | undefined {
  if (!(e instanceof Prisma.PrismaClientKnownRequestError)) return undefined;
  return (e.meta as { driverAdapterError?: { cause?: DriverCause } } | undefined)?.driverAdapterError?.cause;
}

export function isUniqueViolationOn(e: unknown, field: 'code' | 'slug'): boolean {
  if (!(e instanceof Prisma.PrismaClientKnownRequestError) || e.code !== 'P2002') return false;
  const meta = (e.meta ?? {}) as Record<string, unknown>;
  const target = meta.target;
  if (Array.isArray(target) && target.some((t) => String(t).toLowerCase() === field)) return true;
  if (typeof target === 'string' && target.toLowerCase().includes(field)) return true;
  const cause = driverCauseOf(e);
  if (cause?.constraint?.fields?.some((f) => f.toLowerCase() === field)) return true;
  if (cause?.constraint?.index?.toLowerCase().includes(`clinics_${field}_key`)) return true;
  const text = `${cause?.originalMessage ?? ''} ${e.message}`.toLowerCase();
  return text.includes(`clinics_${field}_key`) || text.includes(`(\`${field}\`)`) || text.includes(`(${field})`);
}

export function isClinicCodeLockedError(e: unknown): boolean {
  const cause = driverCauseOf(e);
  if (cause?.originalCode === '23001') return true;
  if (e instanceof Prisma.PrismaClientKnownRequestError && (e.meta as { code?: unknown } | undefined)?.code === '23001') {
    return true;
  }
  const msg = `${cause?.originalMessage ?? ''} ${e instanceof Error ? e.message : String(e)}`.toLowerCase();
  return msg.includes('clinic code cannot be changed');
}

export function rethrowClinicCodeError(e: unknown): never {
  if (isClinicCodeLockedError(e)) {
    throw AppError.conflict('CLINIC_CODE_LOCKED', 'Clinic code cannot be changed after appointments exist.');
  }
  if (isUniqueViolationOn(e, 'code')) {
    throw AppError.conflict('CLINIC_CODE_TAKEN', 'Another clinic already uses this clinic code.');
  }
  if (isUniqueViolationOn(e, 'slug')) {
    throw AppError.conflict('SLUG_TAKEN', 'Another clinic already uses this short name.');
  }
  throw e;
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
    const base = deriveClinicCode(data.slug);
    const maxAttempts = data.code !== undefined ? 1 : MAX_CODE_ATTEMPTS;
    let created: { clinic: Awaited<ReturnType<ClinicsService['read']>>; invitation: IssuedLink } | undefined;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const code = data.code ?? clinicCodeCandidate(base, attempt);
      let creatingClinic = true;
      try {
        created = await this.db.platform(actor.userId, async (tx) => {
          if (await tx.clinic.findUnique({ where: { slug: data.slug }, select: { id: true } })) {
            throw AppError.conflict('SLUG_TAKEN', 'Another clinic already uses this short name.');
          }
          if (data.code !== undefined && await tx.clinic.findUnique({ where: { code }, select: { id: true } })) {
            throw AppError.conflict('CLINIC_CODE_TAKEN', 'Another clinic already uses this clinic code.');
          }
          const clinic = await tx.clinic.create({ data: { ...data, code } });
          creatingClinic = false;
          await this.audit.record(tx, actor, {
            action: 'clinic.created', entityType: 'clinic', entityId: clinic.id, tenantId: clinic.id, metadata: { name: clinic.name },
          });
          const { invitation } = await this.inviter.invite(tx, actor, { ...admin, tenantId: clinic.id, roles: ['CLINIC_ADMIN'] });
          return { clinic: await this.read(tx, clinic.id), invitation };
        });
        break;
      } catch (e) {
        if (creatingClinic && data.code === undefined && isUniqueViolationOn(e, 'code') && attempt + 1 < maxAttempts) {
          continue;
        }
        rethrowClinicCodeError(e);
      }
    }
    if (!created) throw AppError.conflict('CLINIC_CODE_TAKEN', 'Could not assign a unique clinic code. Please choose one.');
    return { clinic: created.clinic, invitation: await this.mailer.deliver(created.invitation, created.clinic.name) };
  }

  async update(actor: Actor, id: string, dto: UpdateClinicDto) {
    const clinic = await this.db.platform(actor.userId, async (tx) => {
      // Serializes code updates per clinic; Task 5's booking tx locks the clinic row or handles the race via the trigger.
      await tx.$queryRaw`SELECT id FROM clinics WHERE id = ${id}::uuid FOR UPDATE`;
      await this.read(tx, id);
      await tx.clinic.update({ where: { id }, data: { ...dto } }).catch(rethrowClinicCodeError);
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
