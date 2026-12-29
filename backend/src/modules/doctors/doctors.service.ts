import { Inject, Injectable } from '@nestjs/common';
import type { ClinicContext } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import { toPage, toSkipTake } from '../../common/pagination.js';
import { DbService, type Tx } from '../../database/db.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { AuditService } from '../audit/audit.service.js';
import { ENTITLEMENTS, type Entitlements } from '../billing/billing.port.js';
import { planDay, statusAt } from '../scheduling/engine.js';
import { loadRules, lockDoctor, todayOf } from '../scheduling/rules.js';
import { chooseBranches, findDoctor, visibilityOf } from '../scheduling/visibility.js';
import { StaffService } from '../staff/staff.service.js';
import type { CreateDoctorDto, DoctorQuery, UpdateDoctorDto } from './doctors.dto.js';

const doctorSelect = {
  id: true, membershipId: true, specialization: true, qualification: true, registrationNumber: true, description: true, consultationMinutes: true,
  bufferMinutes: true, slotIntervalMinutes: true, isActive: true, createdAt: true, photo: { select: { updatedAt: true } },
  membership: {
    select: {
      displayName: true, phone: true, status: true, user: { select: { email: true } },
      branches: { select: { branch: { select: { id: true, name: true, isActive: true } } } },
    },
  },
} satisfies Prisma.DoctorProfileSelect;

/**
 * A doctor is a staff member with the DOCTOR role and a profile. Name, contact, branches and
 * access therefore go through StaffService, so both screens keep the same rules.
 */
@Injectable()
export class DoctorsService {
  constructor(
    private readonly db: DbService,
    private readonly staff: StaffService,
    private readonly audit: AuditService,
    @Inject(ENTITLEMENTS) private readonly entitlements: Entitlements,
  ) {}

  list(ctx: ClinicContext, q: DoctorQuery) {
    const search = q.search?.trim();
    return this.db.tenant(ctx, async (tx) => {
      const visibility = await visibilityOf(tx, ctx);
      const branchIds = q.branchId && chooseBranches(visibility, q.branchId);
      const where: Prisma.DoctorProfileWhereInput = {
        AND: [
          visibility.where,
          branchIds ? { membership: { branches: { some: { branchId: { in: branchIds } } } } } : {},
          search ? {
            OR: [
              { membership: { displayName: { contains: search, mode: 'insensitive' } } }, { membership: { user: { email: { contains: search.toLowerCase() } } } },
              { registrationNumber: { contains: search, mode: 'insensitive' } },
            ],
          } : {},
        ],
        specialization: q.specialization ? { equals: q.specialization, mode: 'insensitive' } : undefined,
        isActive: q.status && q.status === 'ACTIVE',
      };
      const total = await tx.doctorProfile.count({ where });
      const rows = await tx.doctorProfile.findMany({ where, select: { id: true }, orderBy: [{ membership: { displayName: 'asc' } }, { id: 'asc' }], ...toSkipTake(q) });
      // For the filter: every specialization in use, not only those on this page
      const known = await tx.doctorProfile.findMany({
        where: { AND: [visibility.where, { specialization: { not: null } }] }, distinct: ['specialization'], select: { specialization: true },
        orderBy: { specialization: 'asc' }, take: 200,
      });
      return { ...toPage(await this.read(tx, ctx, rows.map((r) => r.id)), total, q), specializations: known.map((k) => k.specialization) };
    });
  }

  get(ctx: ClinicContext, id: string) {
    return this.db.tenant(ctx, (tx) => this.one(tx, ctx, id));
  }

  own(ctx: ClinicContext) {
    return this.db.tenant(ctx, async (tx) => {
      const row = await tx.doctorProfile.findFirst({
        where: { tenantId: ctx.tenantId, membershipId: ctx.membershipId, membership: { roles: { has: 'DOCTOR' } } }, select: { id: true },
      });
      if (!row) throw AppError.notFound('Doctor profile');
      return this.one(tx, ctx, row.id);
    });
  }

  async create(ctx: ClinicContext, dto: CreateDoctorDto) {
    const { membershipId, email, displayName, phone, branchIds, ...doctorProfile } = dto;
    if (membershipId) {
      if (email) throw AppError.badRequest('ONE_PERSON', 'Choose a staff member or enter an email address, not both.');
      const member = await this.staff.get(ctx, membershipId);
      if (member.roles.includes('DOCTOR')) throw AppError.conflict('ALREADY_DOCTOR', `${member.displayName} is already a doctor here.`);
      await this.staff.update(ctx, membershipId, { roles: [...member.roles, 'DOCTOR'], displayName, phone, branchIds, doctorProfile });
      return { doctor: await this.byMembership(ctx, membershipId), invitation: null };
    }
    if (!email || !displayName) throw AppError.badRequest('PERSON_REQUIRED', "Choose a staff member, or enter the doctor's name and email address.");
    const { staff, invitation } = await this.staff.invite(ctx, { email, displayName, phone, roles: ['DOCTOR'], branchIds, doctorProfile });
    return { doctor: await this.byMembership(ctx, staff.id), invitation };
  }

  async update(ctx: ClinicContext, id: string, dto: UpdateDoctorDto) {
    const { displayName, phone, branchIds, ...doctorProfile } = dto;
    const { membershipId } = await this.db.tenant(ctx, (tx) => findDoctor(tx, ctx, id));
    const changesProfile = Object.values(doctorProfile).some((v) => v !== undefined);
    await this.staff.update(ctx, membershipId, { displayName, phone, branchIds, doctorProfile: changesProfile ? doctorProfile : undefined });
    return this.get(ctx, id);
  }

  /** Deactivated: no new appointments. The person can still sign in, and existing appointments stay. */
  async setActive(ctx: ClinicContext, id: string, isActive: boolean) {
    const { tenantId } = ctx;
    const limits = isActive ? await this.entitlements.limitsFor(tenantId) : null;
    return this.db.tenant(ctx, async (tx) => {
      if (isActive && limits?.maxDoctors !== null && limits?.maxDoctors !== undefined) {
        await tx.$queryRaw`SELECT id FROM clinics WHERE id = ${tenantId}::uuid FOR UPDATE`;
      }
      const doctor = await findDoctor(tx, ctx, id);
      await lockDoctor(tx, tenantId, id);
      if (isActive && !doctor.isActive && limits && limits.maxDoctors !== null) {
        const activeDoctors = await tx.doctorProfile.count({ where: { tenantId, isActive: true } });
        if (activeDoctors >= limits.maxDoctors) {
          throw AppError.conflict('PLAN_LIMIT_REACHED', `Your current plan allows up to ${limits.maxDoctors} active doctors.`);
        }
      }
      const { count } = await tx.doctorProfile.updateMany({ where: { id, tenantId, isActive: !isActive }, data: { isActive } });
      if (count > 0) {
        await this.audit.record(tx, ctx, {
          action: isActive ? 'doctor.activated' : 'doctor.deactivated', entityType: 'doctor', entityId: id, tenantId,
          metadata: { name: doctor.membership.displayName },
        });
      }
      return this.one(tx, ctx, id);
    });
  }

  photo(ctx: ClinicContext, id: string) {
    return this.db.tenant(ctx, async (tx) => {
      await findDoctor(tx, ctx, id);
      const photo = await tx.doctorPhoto.findFirst({ where: { doctorProfileId: id, tenantId: ctx.tenantId } });
      if (!photo) throw AppError.notFound('Photo');
      return photo;
    });
  }

  async setPhoto(ctx: ClinicContext, id: string, body: unknown): Promise<void> {
    const { tenantId } = ctx;
    const contentType = Buffer.isBuffer(body) ? imageType(body) : null;
    if (!contentType) throw AppError.badRequest('NOT_AN_IMAGE', 'Choose a JPEG, PNG or WebP picture.');
    const data = { contentType, bytes: new Uint8Array(body as Buffer) };
    await this.db.tenant(ctx, async (tx) => {
      const doctor = await findDoctor(tx, ctx, id);
      await tx.doctorPhoto.upsert({ where: { doctorProfileId: id, tenantId }, create: { ...data, doctorProfileId: id, tenantId }, update: data });
      await this.audit.record(tx, ctx, {
        action: 'doctor.photo_changed', entityType: 'doctor', entityId: id, tenantId, metadata: { name: doctor.membership.displayName },
      });
    });
  }

  async removePhoto(ctx: ClinicContext, id: string): Promise<void> {
    const { tenantId } = ctx;
    await this.db.tenant(ctx, async (tx) => {
      const doctor = await findDoctor(tx, ctx, id);
      const { count } = await tx.doctorPhoto.deleteMany({ where: { doctorProfileId: id, tenantId } });
      if (count === 0) throw AppError.notFound('Photo');
      await this.audit.record(tx, ctx, {
        action: 'doctor.photo_removed', entityType: 'doctor', entityId: id, tenantId, metadata: { name: doctor.membership.displayName },
      });
    });
  }

  private byMembership(ctx: ClinicContext, membershipId: string) {
    return this.db.tenant(ctx, async (tx) => {
      const { id } = await tx.doctorProfile.findFirstOrThrow({ where: { tenantId: ctx.tenantId, membershipId }, select: { id: true } });
      return this.one(tx, ctx, id);
    });
  }

  private async one(tx: Tx, ctx: ClinicContext, id: string) {
    await findDoctor(tx, ctx, id);
    return (await this.read(tx, ctx, [id]))[0];
  }

  /** `ids` must come from a query that already respects visibility. Keeps their order. */
  private async read(tx: Tx, ctx: ClinicContext, ids: string[]) {
    if (ids.length === 0) return [];
    const { tenantId } = ctx;
    const now = new Date();
    const today = await todayOf(tx, tenantId);
    const rows = await tx.doctorProfile.findMany({ where: { tenantId, id: { in: ids } }, select: doctorSelect });
    const rules = await loadRules(tx, tenantId, ids, today, today);
    return ids.map((id) => {
      const { membership: m, photo, ...profile } = rows.find((r) => r.id === id)!;
      return {
        ...profile, displayName: m.displayName, email: m.user.email, phone: m.phone, access: m.status,
        branches: m.branches.map((b) => b.branch), photoUpdatedAt: photo?.updatedAt ?? null,
        /** Right now, by the clinic's clock */
        availability: statusAt(planDay(rules.get(id)!, today), now),
      };
    });
  }
}

/** Decides by content: the declared type is only a claim, and the browser will trust what we send back. */
export function imageType(b: Buffer): string | null {
  if (b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}
