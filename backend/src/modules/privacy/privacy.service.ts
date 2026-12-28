import { Injectable } from '@nestjs/common';
import type { ClinicContext } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import { toPage, toSkipTake } from '../../common/pagination.js';
import { DbService, type Tx } from '../../database/db.service.js';
import { AuditService } from '../audit/audit.service.js';
import { OCCUPYING } from '../scheduling/rules.js';
import type { ErasureQuery, PublishNoticeDto, RetentionDto } from './privacy.dto.js';
import { eraseIdentity, lastActivity, retentionOf } from './retention.js';

const DAY_MS = 86_400_000;

/** Notices, retention rules and decisions about erasure requests. */
@Injectable()
export class PrivacyService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  /** Newest version per language. */
  notices(ctx: ClinicContext) {
    return this.db.tenant(ctx, (tx) => tx.privacyNotice.findMany({
      where: { tenantId: ctx.tenantId }, distinct: ['language'], orderBy: [{ language: 'asc' }, { version: 'desc' }],
      select: { id: true, language: true, version: true, body: true, createdAt: true },
    }));
  }

  publish(ctx: ClinicContext, { language, body }: PublishNoticeDto) {
    const { tenantId } = ctx;
    return this.db.tenant(ctx, async (tx) => {
      await tx.$queryRaw`SELECT id FROM clinics WHERE id = ${tenantId}::uuid FOR UPDATE`;
      const last = await tx.privacyNotice.findFirst({ where: { tenantId, language }, orderBy: { version: 'desc' } });
      const notice = await tx.privacyNotice.create({
        data: { tenantId, language, body, version: (last?.version ?? 0) + 1 },
        select: { id: true, language: true, version: true, body: true, createdAt: true },
      });
      await this.audit.record(tx, ctx, {
        action: 'privacy.notice_published', entityType: 'privacy_notice', entityId: notice.id, tenantId,
        metadata: { language, version: notice.version },
      });
      return notice;
    });
  }

  /** For patients, without sign-in: booking pages and messages link here. */
  async publicNotice(slug: string, language: string) {
    const clinic = await this.db.auth((tx) => tx.clinic.findFirst({ where: { slug, status: 'ACTIVE' }, select: { id: true, name: true } }));
    const notice = clinic && await this.db.tenant({ tenantId: clinic.id, userId: '' }, (tx) => tx.privacyNotice.findFirst({
      where: { tenantId: clinic.id, language }, orderBy: { version: 'desc' },
      select: { id: true, language: true, version: true, body: true, createdAt: true },
    }));
    if (!notice) throw AppError.notFound('Privacy notice');
    return { clinicName: clinic.name, ...notice };
  }

  retention(ctx: ClinicContext) {
    return this.db.tenant(ctx, (tx) => retentionOf(tx, ctx.tenantId));
  }

  setRetention(ctx: ClinicContext, { patientDays, autoErase }: RetentionDto) {
    const { tenantId } = ctx;
    const data = { patientDays, autoErase };
    return this.db.tenant(ctx, async (tx) => {
      await tx.retentionPolicy.upsert({ where: { tenantId }, create: { tenantId, ...data }, update: data });
      await this.audit.record(tx, ctx, {
        action: 'privacy.retention_changed', entityType: 'clinic', entityId: tenantId, tenantId, metadata: data,
      });
      return data;
    });
  }

  erasureRequests(ctx: ClinicContext, q: ErasureQuery) {
    const where = { tenantId: ctx.tenantId, status: q.status };
    return this.db.tenant(ctx, async (tx) => {
      const total = await tx.erasureRequest.count({ where });
      const rows = await tx.erasureRequest.findMany({
        where, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], ...toSkipTake(q),
        select: { id: true, patientId: true, status: true, reason: true, createdAt: true, decidedAt: true, patient: { select: { fullName: true } } },
      });
      return toPage(rows.map(({ patient, ...r }) => ({ ...r, patientName: patient.fullName })), total, q);
    });
  }

  completeErasure(ctx: ClinicContext, id: string, reason?: string) {
    const { tenantId } = ctx;
    return this.db.tenant(ctx, async (tx) => {
      const { patientId } = await this.open(tx, ctx, id);
      const upcoming = await tx.appointment.count({
        where: { tenantId, patientId, endsAt: { gt: new Date() }, status: { in: OCCUPYING } },
      });
      if (upcoming > 0) throw AppError.conflict('UPCOMING_APPOINTMENTS', 'Cancel the upcoming appointments of this patient first.');
      const { patientDays } = await retentionOf(tx, tenantId);
      const keepUntil = new Date((await lastActivity(tx, tenantId, patientId)).getTime() + patientDays * DAY_MS);
      if (keepUntil > new Date() && !reason) {
        throw AppError.conflict('RETENTION_ACTIVE', `Your retention rule keeps this record until ${keepUntil.toISOString().slice(0, 10)}. Give a reason to erase it now.`);
      }
      await eraseIdentity(tx, tenantId, patientId);
      await tx.patientAccessLog.createMany({
        data: { tenantId, patientId, membershipId: ctx.membershipId, action: 'ERASE', ip: ctx.ip, requestId: ctx.requestId },
      });
      await this.decide(tx, ctx, id, 'COMPLETED', reason);
      await this.audit.record(tx, ctx, {
        action: 'patient.erased', entityType: 'patient', entityId: patientId, tenantId, metadata: { beforeRetentionEnd: keepUntil > new Date() },
      });
      return { id, status: 'COMPLETED' as const };
    });
  }

  rejectErasure(ctx: ClinicContext, id: string, reason: string) {
    return this.db.tenant(ctx, async (tx) => {
      const { patientId } = await this.open(tx, ctx, id);
      await this.decide(tx, ctx, id, 'REJECTED', reason);
      await this.audit.record(tx, ctx, {
        action: 'patient.erasure_rejected', entityType: 'patient', entityId: patientId, tenantId: ctx.tenantId,
      });
      return { id, status: 'REJECTED' as const };
    });
  }

  private async open(tx: Tx, ctx: ClinicContext, id: string) {
    const [locked] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM erasure_requests WHERE id = ${id}::uuid AND tenant_id = ${ctx.tenantId}::uuid FOR UPDATE`;
    if (!locked) throw AppError.notFound('Erasure request');
    const request = await tx.erasureRequest.findUniqueOrThrow({ where: { id } });
    if (request.status !== 'REQUESTED') throw AppError.conflict('ALREADY_DECIDED', 'This request was already decided.');
    return request;
  }

  private async decide(tx: Tx, ctx: ClinicContext, id: string, status: 'COMPLETED' | 'REJECTED', reason?: string): Promise<void> {
    await tx.erasureRequest.update({
      where: { id, tenantId: ctx.tenantId }, data: { status, reason, decidedBy: ctx.membershipId, decidedAt: new Date() },
    });
  }
}
