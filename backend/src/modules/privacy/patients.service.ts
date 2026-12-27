import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { ClinicContext } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import { toPage, toSkipTake, type PageQuery } from '../../common/pagination.js';
import { CryptoService } from '../../crypto/crypto.service.js';
import type { TenantCipher } from '../../crypto/tenant-cipher.js';
import { DbService, type Tx } from '../../database/db.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { PatientAccessAction } from '../../generated/prisma/enums.js';
import { AuditService } from '../audit/audit.service.js';
import { currentConsents } from './consent.js';
import type { CreatePatientDto, PatientQuery, RecordConsentDto, UpdatePatientDto } from './privacy.dto.js';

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
      tenantId: ctx.tenantId, erasedAt: null,
      fullName: q.search ? { contains: q.search.trim(), mode: 'insensitive' } : undefined,
      phoneIndex: q.phone ? cipher.lookup(PHONE, q.phone) : undefined,
    };
    return this.db.tenant(ctx, async (tx) => {
      const total = await tx.patient.count({ where });
      const rows = await tx.patient.findMany({ where, orderBy: [{ fullName: 'asc' }, { id: 'asc' }], ...toSkipTake(q) });
      await this.log(tx, ctx, 'LIST', ...rows.map((r) => r.id));
      // Lists show the last digits only; opening one patient shows the number and is logged as such.
      return toPage(rows.map((r) => toPatient(r, cipher, true)), total, q);
    });
  }

  async create(ctx: ClinicContext, dto: CreatePatientDto) {
    const cipher = await this.crypto.forTenant(ctx);
    const id = randomUUID();
    return this.db.tenant(ctx, async (tx) => {
      const row = await tx.patient.create({
        data: { id, tenantId: ctx.tenantId, fullName: dto.fullName, isMinor: dto.isMinor, ...phoneData(cipher, id, dto.phone) },
      });
      await this.log(tx, ctx, 'CREATE', id);
      return { ...toPatient(row, cipher), consents: [] };
    });
  }

  async get(ctx: ClinicContext, id: string) {
    const cipher = await this.crypto.forTenant(ctx);
    return this.db.tenant(ctx, async (tx) => {
      const row = await this.find(tx, ctx, id);
      await this.log(tx, ctx, 'VIEW', id);
      return { ...toPatient(row, cipher), consents: await currentConsents(tx, ctx.tenantId, id) };
    });
  }

  async update(ctx: ClinicContext, id: string, dto: UpdatePatientDto) {
    const cipher = await this.crypto.forTenant(ctx);
    return this.db.tenant(ctx, async (tx) => {
      await this.findActive(tx, ctx, id);
      const row = await tx.patient.update({
        where: { id, tenantId: ctx.tenantId },
        data: { fullName: dto.fullName, isMinor: dto.isMinor, ...phoneData(cipher, id, dto.phone) },
      });
      await this.log(tx, ctx, 'UPDATE', id);
      return { ...toPatient(row, cipher), consents: await currentConsents(tx, ctx.tenantId, id) };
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

  private consents(tx: Tx, ctx: ClinicContext, patientId: string) {
    return tx.consentRecord.findMany({
      where: { tenantId: ctx.tenantId, patientId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        purpose: true, action: true, method: true, givenBy: true, guardianName: true, createdAt: true,
        notice: { select: { id: true, language: true, version: true } },
      },
    });
  }

  private async find(tx: Tx, ctx: ClinicContext, id: string): Promise<PatientRow> {
    const row = await tx.patient.findFirst({ where: { id, tenantId: ctx.tenantId } });
    if (!row) throw AppError.notFound('Patient');
    return row;
  }

  private async findActive(tx: Tx, ctx: ClinicContext, id: string): Promise<PatientRow> {
    const row = await this.find(tx, ctx, id);
    if (row.erasedAt) throw AppError.conflict('PATIENT_ERASED', 'The data of this patient was erased.');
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

function toPatient(row: PatientRow, cipher: TenantCipher, masked = false) {
  const phone = row.phoneEncrypted && cipher.decrypt(PHONE, row.id, row.phoneEncrypted);
  return {
    id: row.id, fullName: row.fullName, isMinor: row.isMinor, erasedAt: row.erasedAt, createdAt: row.createdAt,
    phone: phone && masked ? `••••${phone.slice(-4)}` : phone,
  };
}

function phoneData(cipher: TenantCipher, id: string, phone: string | null | undefined) {
  if (phone === undefined) return {};
  if (phone === null) return { phoneEncrypted: null, phoneIndex: null };
  return { phoneEncrypted: cipher.encrypt(PHONE, id, phone), phoneIndex: cipher.lookup(PHONE, phone) };
}
