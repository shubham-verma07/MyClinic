import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { ClinicContext } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import { toPage, toSkipTake, type PageQuery } from '../../common/pagination.js';
import { normalizeValidPhone } from '../../common/validators.js';
import { CryptoService } from '../../crypto/crypto.service.js';
import type { TenantCipher } from '../../crypto/tenant-cipher.js';
import { DbService, type Tx } from '../../database/db.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { PatientAccessAction } from '../../generated/prisma/enums.js';
import { AuditService } from '../audit/audit.service.js';
import { OCCUPYING } from '../scheduling/rules.js';
import { toDate, toDay } from '../scheduling/time.js';
import { compareConsentNewestFirst, consentScopeIds, currentConsents } from './consent.js';
import type {
  CreatePatientDto, MergePatientDto, PatientAppointmentBucket, PatientAppointmentsQuery, PatientQuery,
  PatientSearchQuery, RecordConsentDto, UpdatePatientDto,
} from './privacy.dto.js';

const PHONE = 'patients.phone_encrypted';
type PatientRow = Prisma.PatientGetPayload<object>;

/** Patient identity and consent. Every read and write leaves an entry in patient_access_logs. */
@Injectable()
export class PatientsService {
  constructor(
    private readonly db: DbService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
  ) {}

  async list(ctx: ClinicContext, q: PatientQuery) {
    const cipher = await this.crypto.forTenant(ctx);
    const where: Prisma.PatientWhereInput = {
      tenantId: ctx.tenantId,
      erasedAt: null,
      mergedIntoId: null,
      isActive: q.isActive,
      fullName: q.search ? { contains: q.search.trim(), mode: 'insensitive' } : undefined,
      phoneIndex: q.phone ? cipher.lookup(PHONE, q.phone) : undefined,
    };
    return this.db.tenant(ctx, async (tx) => {
      const total = await tx.patient.count({ where });
      const rows = await tx.patient.findMany({ where, orderBy: [{ fullName: 'asc' }, { id: 'asc' }], ...toSkipTake(q) });
      if (rows.length > 0) await this.log(tx, ctx, 'LIST', ...rows.map((r) => r.id));
      // Lists show the last digits only; opening one patient shows the number and is logged as such.
      return toPage(rows.map((r) => toPatient(r, cipher, true)), total, q);
    });
  }

  async search(ctx: ClinicContext, q: PatientSearchQuery) {
    const term = q.q?.trim() ?? '';
    const normalizedPhone = term ? normalizeValidPhone(term) : null;
    if (!normalizedPhone && term.length < 2) return { items: [] };
    const cipher = await this.crypto.forTenant(ctx);
    const where: Prisma.PatientWhereInput = {
      tenantId: ctx.tenantId,
      erasedAt: null,
      mergedIntoId: null,
      ...(normalizedPhone
        ? { phoneIndex: cipher.lookup(PHONE, normalizedPhone) }
        : { fullName: { contains: term, mode: 'insensitive' } }),
    };
    return this.db.tenant(ctx, async (tx) => {
      const rows = await tx.patient.findMany({
        where,
        orderBy: [{ fullName: 'asc' }, { id: 'asc' }],
        take: q.limit,
      });
      if (rows.length > 0) await this.log(tx, ctx, 'LIST', ...rows.map((r) => r.id));
      return {
        items: rows.map((r) => ({
          id: r.id,
          fullName: r.fullName,
          phone: maskPhone(decryptPhone(r, cipher)),
          isActive: r.isActive,
          isMinor: r.isMinor,
          createdAt: r.createdAt,
        })),
      };
    });
  }

  async create(ctx: ClinicContext, dto: CreatePatientDto) {
    const cipher = await this.crypto.forTenant(ctx);
    const id = randomUUID();
    const phoneFields = phoneData(cipher, id, dto.phone);
    return this.db.tenant(ctx, async (tx) => {
      if (phoneFields.phoneIndex && !dto.allowDuplicatePhone) {
        const matches = await tx.patient.findMany({
          where: {
            tenantId: ctx.tenantId,
            phoneIndex: phoneFields.phoneIndex,
            erasedAt: null,
            mergedIntoId: null,
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
          take: 5,
        });
        if (matches.length > 0) {
          throw AppError.conflict('DUPLICATE_PHONE', 'A patient with this phone number already exists.', {
            matches: matches.map((m) => ({
              id: m.id,
              fullName: m.fullName,
              phone: maskPhone(decryptPhone(m, cipher)),
            })),
          });
        }
      }
      const row = await tx.patient.create({
        data: {
          id,
          tenantId: ctx.tenantId,
          fullName: dto.fullName,
          isMinor: dto.isMinor,
          ...profileData(dto),
          ...phoneFields,
        },
      });
      await this.log(tx, ctx, 'CREATE', id);
      return { ...toPatient(row, cipher), consents: [] };
    });
  }

  async get(ctx: ClinicContext, id: string) {
    const cipher = await this.crypto.forTenant(ctx);
    return this.db.tenant(ctx, async (tx) => {
      const row = await this.find(tx, ctx, id);
      const mergedFrom = await tx.patient.findMany({
        where: { tenantId: ctx.tenantId, mergedIntoId: id },
        select: { id: true },
        orderBy: { id: 'asc' },
      });
      await this.log(tx, ctx, 'VIEW', id);
      return {
        ...toPatient(row, cipher),
        mergedFromIds: mergedFrom.map((m) => m.id),
        consents: await currentConsents(tx, ctx.tenantId, id),
      };
    });
  }

  async update(ctx: ClinicContext, id: string, dto: UpdatePatientDto) {
    const cipher = await this.crypto.forTenant(ctx);
    return this.db.tenant(ctx, async (tx) => {
      await this.findActive(tx, ctx, id);
      const row = await tx.patient.update({
        where: { id, tenantId: ctx.tenantId },
        data: {
          fullName: dto.fullName,
          isMinor: dto.isMinor,
          isActive: dto.isActive,
          ...profileData(dto),
          ...phoneData(cipher, id, dto.phone),
        },
      });
      await this.log(tx, ctx, 'UPDATE', id);
      return { ...toPatient(row, cipher), consents: await currentConsents(tx, ctx.tenantId, id) };
    });
  }

  appointments(ctx: ClinicContext, id: string, q: PatientAppointmentsQuery) {
    return this.db.tenant(ctx, async (tx) => {
      await this.find(tx, ctx, id);
      const scopeWhere = await appointmentScopeOf(tx, ctx);
      const { where: bucketWhere, orderBy } = bucketFilter(q.bucket, new Date());
      const where: Prisma.AppointmentWhereInput = {
        AND: [{ tenantId: ctx.tenantId, patientId: id }, scopeWhere, bucketWhere],
      };
      const total = await tx.appointment.count({ where });
      const rows = await tx.appointment.findMany({
        where,
        orderBy,
        ...toSkipTake(q),
        select: {
          id: true,
          appointmentNumber: true,
          status: true,
          source: true,
          appointmentType: true,
          startsAt: true,
          endsAt: true,
          createdAt: true,
          doctorProfile: { select: { id: true, membership: { select: { displayName: true } } } },
          branch: { select: { id: true, name: true } },
        },
      });
      await this.log(tx, ctx, 'VIEW', id);
      return toPage(
        rows.map((r) => ({
          id: r.id,
          appointmentNumber: r.appointmentNumber,
          status: r.status,
          source: r.source,
          appointmentType: r.appointmentType,
          startsAt: r.startsAt,
          endsAt: r.endsAt,
          doctor: { id: r.doctorProfile.id, displayName: r.doctorProfile.membership.displayName },
          branch: { id: r.branch.id, name: r.branch.name },
          createdAt: r.createdAt,
        })),
        total,
        q,
      );
    });
  }

  async merge(ctx: ClinicContext, sourceId: string, dto: MergePatientDto) {
    const { targetPatientId, reason } = dto;
    if (sourceId.toLowerCase() === targetPatientId.toLowerCase()) {
      throw AppError.conflict('SAME_PATIENT', 'Cannot merge a patient record into itself.');
    }
    const cipher = await this.crypto.forTenant(ctx);
    return this.db.tenant(ctx, async (tx) => {
      const [firstId, secondId] = [sourceId, targetPatientId].sort();
      // Lock both rows in deterministic UUID order so concurrent opposing merges cannot deadlock.
      await tx.$queryRaw`
        SELECT id FROM patients
        WHERE tenant_id = ${ctx.tenantId}::uuid AND id IN (${firstId}::uuid, ${secondId}::uuid)
        ORDER BY id
        FOR UPDATE`;
      const [source, target] = await Promise.all([
        this.find(tx, ctx, sourceId),
        this.find(tx, ctx, targetPatientId),
      ]);
      if (source.erasedAt || target.erasedAt) {
        throw AppError.conflict('PATIENT_ERASED', 'Cannot merge an erased patient record.');
      }
      if (source.mergedIntoId || target.mergedIntoId) {
        throw AppError.conflict('PATIENT_MERGED', 'A patient record that has already been merged cannot be merged again.');
      }
      const alreadyAbsorbed = await tx.patient.findFirst({
        where: { tenantId: ctx.tenantId, mergedIntoId: sourceId },
        select: { id: true },
      });
      if (alreadyAbsorbed) {
        throw AppError.conflict('PATIENT_MERGED', 'A patient record that already has merged records cannot be merged into another record.');
      }
      const openErasure = await tx.erasureRequest.findFirst({
        where: { tenantId: ctx.tenantId, patientId: { in: [sourceId, targetPatientId] }, status: 'REQUESTED' },
        select: { id: true },
      });
      if (openErasure) {
        throw AppError.conflict('ERASURE_PENDING', 'Resolve the open erasure request before merging these patient records.');
      }

      const { count: movedAppointments } = await tx.appointment.updateMany({
        where: { tenantId: ctx.tenantId, patientId: sourceId },
        data: { patientId: targetPatientId },
      });
      await tx.patient.update({
        where: { id: sourceId, tenantId: ctx.tenantId },
        data: { isActive: false, mergedIntoId: targetPatientId },
      });
      await this.log(tx, ctx, 'MERGE', sourceId, targetPatientId);
      await this.audit.record(tx, ctx, {
        action: 'patient.merged',
        entityType: 'patient',
        entityId: targetPatientId,
        tenantId: ctx.tenantId,
        metadata: { sourcePatientId: sourceId, targetPatientId, reason, movedAppointments },
      });
      const mergedFrom = await tx.patient.findMany({
        where: { tenantId: ctx.tenantId, mergedIntoId: targetPatientId },
        select: { id: true },
        orderBy: { id: 'asc' },
      });
      return {
        sourcePatientId: sourceId,
        targetPatientId,
        movedAppointments,
        target: {
          ...toPatient(target, cipher),
          mergedFromIds: mergedFrom.map((m) => m.id),
          consents: await currentConsents(tx, ctx.tenantId, targetPatientId),
        },
      };
    });
  }

  recordConsent(ctx: ClinicContext, id: string, dto: RecordConsentDto) {
    const { tenantId } = ctx;
    return this.db.tenant(ctx, async (tx) => {
      const patient = await this.findActive(tx, ctx, id);
      if (dto.givenBy === 'GUARDIAN' && !dto.guardianName) {
        throw AppError.badRequest('GUARDIAN_REQUIRED', "Enter the parent's or guardian's name.");
      }
      if (dto.action === 'GRANTED') {
        if (patient.isMinor && dto.givenBy !== 'GUARDIAN') {
          throw AppError.badRequest('GUARDIAN_REQUIRED', 'Consent for a minor has to come from a parent or guardian.');
        }
        if (!dto.noticeId || !(await tx.privacyNotice.findFirst({ where: { id: dto.noticeId, tenantId }, select: { id: true } }))) {
          throw AppError.badRequest('NOTICE_REQUIRED', 'Choose the privacy notice that was shown to the patient.');
        }
      }
      await tx.consentRecord.create({
        data: {
          tenantId, patientId: id, purpose: dto.purpose, action: dto.action, method: dto.method, givenBy: dto.givenBy,
          noticeId: dto.noticeId, guardianName: dto.givenBy === 'GUARDIAN' ? dto.guardianName : null, recordedBy: ctx.membershipId,
        },
      });
      await this.log(tx, ctx, 'UPDATE', id);
      return currentConsents(tx, tenantId, id);
    });
  }

  consentHistory(ctx: ClinicContext, id: string) {
    return this.db.tenant(ctx, async (tx) => {
      await this.find(tx, ctx, id);
      await this.log(tx, ctx, 'VIEW', id);
      return this.consents(tx, ctx, id);
    });
  }

  /** Everything held about one patient, for an access request. */
  async export(ctx: ClinicContext, id: string) {
    const cipher = await this.crypto.forTenant(ctx);
    return this.db.tenant(ctx, async (tx) => {
      const row = await this.find(tx, ctx, id);
      const appointments = await tx.appointment.findMany({
        where: { tenantId: ctx.tenantId, patientId: id }, orderBy: { startsAt: 'asc' },
        select: { startsAt: true, endsAt: true, status: true, branch: { select: { name: true } } },
      });
      await this.log(tx, ctx, 'EXPORT', id);
      return {
        exportedAt: new Date(), patient: toPatient(row, cipher), consents: await this.consents(tx, ctx, id),
        appointments: appointments.map(({ branch, ...a }) => ({ ...a, branch: branch.name })),
      };
    });
  }

  accessLog(ctx: ClinicContext, id: string, q: PageQuery) {
    const where = { tenantId: ctx.tenantId, patientId: id };
    return this.db.tenant(ctx, async (tx) => {
      await this.find(tx, ctx, id);
      const total = await tx.patientAccessLog.count({ where });
      const rows = await tx.patientAccessLog.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...toSkipTake(q) });
      const staff = await tx.membership.findMany({
        where: { tenantId: ctx.tenantId, id: { in: rows.flatMap((r) => r.membershipId ?? []) } }, select: { id: true, displayName: true },
      });
      const names = new Map(staff.map((s) => [s.id, s.displayName]));
      return toPage(rows.map((r) => ({
        id: r.id, action: r.action, ip: r.ip, createdAt: r.createdAt, by: r.membershipId ? names.get(r.membershipId) : 'Retention job',
      })), total, q);
    });
  }

  requestErasure(ctx: ClinicContext, id: string) {
    const { tenantId } = ctx;
    return this.db.tenant(ctx, async (tx) => {
      // Locked: two requests at once must not both pass the check below.
      await tx.$queryRaw`SELECT id FROM patients WHERE id = ${id}::uuid AND tenant_id = ${tenantId}::uuid FOR UPDATE`;
      await this.findActive(tx, ctx, id);
      if (await tx.erasureRequest.findFirst({ where: { tenantId, patientId: id, status: 'REQUESTED' }, select: { id: true } })) {
        throw AppError.conflict('ERASURE_PENDING', 'An erasure request for this patient is already open.');
      }
      const request = await tx.erasureRequest.create({ data: { tenantId, patientId: id, requestedBy: ctx.membershipId } });
      await this.audit.record(tx, ctx, { action: 'patient.erasure_requested', entityType: 'patient', entityId: id, tenantId });
      return { id: request.id, status: request.status, createdAt: request.createdAt };
    });
  }

  private async consents(tx: Tx, ctx: ClinicContext, patientId: string) {
    const patientIds = await consentScopeIds(tx, ctx.tenantId, patientId);
    const rows = await tx.consentRecord.findMany({
      where: { tenantId: ctx.tenantId, patientId: { in: patientIds } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        id: true,
        purpose: true, action: true, method: true, givenBy: true, guardianName: true, createdAt: true,
        notice: { select: { id: true, language: true, version: true } },
      },
    });
    return rows.sort(compareConsentNewestFirst).map((r) => ({
      purpose: r.purpose, action: r.action, method: r.method, givenBy: r.givenBy, guardianName: r.guardianName,
      createdAt: r.createdAt, notice: r.notice,
    }));
  }

  private async find(tx: Tx, ctx: ClinicContext, id: string): Promise<PatientRow> {
    const row = await tx.patient.findFirst({ where: { id, tenantId: ctx.tenantId } });
    if (!row) throw AppError.notFound('Patient');
    return row;
  }

  private async findActive(tx: Tx, ctx: ClinicContext, id: string): Promise<PatientRow> {
    const row = await this.find(tx, ctx, id);
    if (row.erasedAt) throw AppError.conflict('PATIENT_ERASED', 'The data of this patient was erased.');
    if (row.mergedIntoId) throw AppError.conflict('PATIENT_MERGED', 'This patient record was merged into another record.');
    return row;
  }

  private async log(tx: Tx, ctx: ClinicContext, action: PatientAccessAction, ...patientIds: string[]): Promise<void> {
    await tx.patientAccessLog.createMany({
      data: patientIds.map((patientId) => ({
        tenantId: ctx.tenantId, patientId, membershipId: ctx.membershipId, action, ip: ctx.ip, requestId: ctx.requestId,
      })),
    });
  }
}

/** Matches scheduling/visibility.ts: admins see all; branch-assigned receptionists are branch-scoped; doctors see only their own. */
async function appointmentScopeOf(tx: Tx, ctx: ClinicContext): Promise<Prisma.AppointmentWhereInput> {
  const { tenantId, membershipId, permissions } = ctx;
  if (permissions.includes('doctor:manage')) return {};
  if (!permissions.includes('appointment:read-all')) return { doctorProfile: { membershipId } };
  const own = await tx.membershipBranch.findMany({ where: { tenantId, membershipId }, select: { branchId: true } });
  if (own.length === 0) return {};
  const branchIds = own.map((b) => b.branchId);
  return { OR: [{ doctorProfile: { membershipId } }, { branchId: { in: branchIds } }] };
}

function bucketFilter(
  bucket: PatientAppointmentBucket,
  now: Date,
): { where: Prisma.AppointmentWhereInput; orderBy: Prisma.AppointmentOrderByWithRelationInput[] } {
  switch (bucket) {
    case 'upcoming':
      return {
        where: { status: { in: OCCUPYING }, endsAt: { gt: now } },
        orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
      };
    case 'cancelled':
      return {
        where: { status: { in: ['CANCELLED', 'REJECTED', 'EXPIRED'] } },
        orderBy: [{ startsAt: 'desc' }, { id: 'desc' }],
      };
    case 'history':
      return {
        where: {
          OR: [
            { status: { in: ['COMPLETED', 'NO_SHOW'] } },
            { status: { in: OCCUPYING }, endsAt: { lte: now } },
          ],
        },
        orderBy: [{ startsAt: 'desc' }, { id: 'desc' }],
      };
    case 'all':
      return {
        where: {},
        orderBy: [{ startsAt: 'desc' }, { id: 'desc' }],
      };
  }
}

const decryptPhone = (row: PatientRow, cipher: TenantCipher): string | null =>
  row.phoneEncrypted ? cipher.decrypt(PHONE, row.id, row.phoneEncrypted) : null;

const maskPhone = (phone: string | null): string | null => (phone ? `••••${phone.slice(-4)}` : null);

function profileData(dto: Pick<CreatePatientDto, 'email' | 'dateOfBirth' | 'gender' | 'addressLine' | 'city' | 'state' | 'postalCode'>) {
  return {
    email: dto.email,
    dateOfBirth: dto.dateOfBirth === undefined ? undefined : dto.dateOfBirth === null ? null : toDate(dto.dateOfBirth),
    gender: dto.gender,
    addressLine: dto.addressLine,
    city: dto.city,
    state: dto.state,
    postalCode: dto.postalCode,
  };
}

function toPatient(row: PatientRow, cipher: TenantCipher, masked = false) {
  const phone = decryptPhone(row, cipher);
  return {
    id: row.id,
    fullName: row.fullName,
    phone: masked ? maskPhone(phone) : phone,
    email: row.email,
    dateOfBirth: row.dateOfBirth ? toDay(row.dateOfBirth) : null,
    gender: row.gender,
    addressLine: row.addressLine,
    city: row.city,
    state: row.state,
    postalCode: row.postalCode,
    isMinor: row.isMinor,
    isActive: row.isActive,
    mergedIntoId: row.mergedIntoId,
    erasedAt: row.erasedAt,
    createdAt: row.createdAt,
  };
}

function phoneData(
  cipher: TenantCipher,
  id: string,
  phone: string | null | undefined,
): { phoneEncrypted?: Uint8Array<ArrayBuffer> | null; phoneIndex?: string | null } {
  if (phone === undefined) return {};
  if (phone === null) return { phoneEncrypted: null, phoneIndex: null };
  return { phoneEncrypted: cipher.encrypt(PHONE, id, phone), phoneIndex: cipher.lookup(PHONE, phone) };
}
