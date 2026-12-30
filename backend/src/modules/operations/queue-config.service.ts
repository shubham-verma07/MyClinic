import { createHash, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { ClinicContext } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import { DbService, type Tx } from '../../database/db.service.js';
import type { QueueResetPolicy, QueueSessionStatus, TvDisplayTheme } from '../../generated/prisma/enums.js';
import { AuditService } from '../audit/audit.service.js';
import { actorAccessOf, assertBranchAllowed } from '../appointments/appointment-visibility.js';
import { timezoneOf } from '../scheduling/rules.js';
import { localDay } from '../scheduling/time.js';
import { QueueEventsService } from './queue-events.service.js';

export interface EffectiveQueueConfig {
  id: string | null;
  branchId: string | null;
  tokenPrefix: string;
  numberPadding: number;
  resetPolicy: QueueResetPolicy;
  defaultConsultationMinutes: number;
  useObservedDuration: boolean;
  minObservedSamples: number;
  operatingHoursStart: string;
  operatingHoursEnd: string;
  syncAppointmentOnComplete: boolean;
  patientAccessEnabled: boolean;
  tvShowNextCount: number;
  tvShowDoctorNames: boolean;
  tvAudioEnabled: boolean;
  tvRotationSeconds: number;
  tvTheme: TvDisplayTheme;
  tvAnnouncementText: string | null;
}

export const QUEUE_CONFIG_DEFAULTS: EffectiveQueueConfig = {
  id: null,
  branchId: null,
  tokenPrefix: 'T',
  numberPadding: 3,
  resetPolicy: 'DAILY',
  defaultConsultationMinutes: 15,
  useObservedDuration: true,
  minObservedSamples: 5,
  operatingHoursStart: '09:00',
  operatingHoursEnd: '20:00',
  syncAppointmentOnComplete: true,
  patientAccessEnabled: true,
  tvShowNextCount: 5,
  tvShowDoctorNames: true,
  tvAudioEnabled: false,
  tvRotationSeconds: 10,
  tvTheme: 'CLINICAL_DARK',
  tvAnnouncementText: null,
};

export interface UpdateQueueSettingsInput {
  branchId?: string | null;
  tokenPrefix?: string;
  numberPadding?: number;
  resetPolicy?: QueueResetPolicy;
  defaultConsultationMinutes?: number;
  useObservedDuration?: boolean;
  minObservedSamples?: number;
  operatingHoursStart?: string;
  operatingHoursEnd?: string;
  syncAppointmentOnComplete?: boolean;
  patientAccessEnabled?: boolean;
  tvShowNextCount?: number;
  tvShowDoctorNames?: boolean;
  tvAudioEnabled?: boolean;
  tvRotationSeconds?: number;
  tvTheme?: TvDisplayTheme;
  tvAnnouncementText?: string | null;
  doctorRooms?: {
    branchId: string;
    doctorProfileId: string;
    consultationRoom: string;
    tokenPrefix?: string | null;
    isActive?: boolean;
  }[];
}

export interface CreateDisplayTokenInput {
  label: string;
  branchId?: string | null;
  doctorProfileId?: string | null;
  expiresInDays?: number | null;
}

export interface SetSessionStatusInput {
  branchId: string;
  doctorId: string;
  date?: string;
  status: QueueSessionStatus;
  consultationRoom?: string | null;
}

export function hashOpaqueToken(raw: string): string {
  return createHash('sha256').update(raw.trim()).digest('hex');
}

export function generateOpaqueToken(bytes = 24): { raw: string; hash: string } {
  const raw = randomBytes(bytes).toString('base64url');
  return { raw, hash: hashOpaqueToken(raw) };
}

export async function effectiveQueueConfigTx(
  tx: Tx,
  tenantId: string,
  branchId?: string | null,
): Promise<EffectiveQueueConfig> {
  const rows = await tx.queueConfig.findMany({
    where: {
      tenantId,
      OR: branchId ? [{ branchId: null }, { branchId }] : [{ branchId: null }],
    },
  });
  const base = rows.find((r) => r.branchId === null);
  const override = branchId ? rows.find((r) => r.branchId === branchId) : undefined;
  const pick = override ?? base;
  if (!pick) return { ...QUEUE_CONFIG_DEFAULTS, branchId: branchId ?? null };
  return {
    id: pick.id,
    branchId: pick.branchId,
    tokenPrefix: pick.tokenPrefix,
    numberPadding: pick.numberPadding,
    resetPolicy: pick.resetPolicy,
    defaultConsultationMinutes: pick.defaultConsultationMinutes,
    useObservedDuration: pick.useObservedDuration,
    minObservedSamples: pick.minObservedSamples,
    operatingHoursStart: pick.operatingHoursStart,
    operatingHoursEnd: pick.operatingHoursEnd,
    syncAppointmentOnComplete: pick.syncAppointmentOnComplete,
    patientAccessEnabled: pick.patientAccessEnabled,
    tvShowNextCount: pick.tvShowNextCount,
    tvShowDoctorNames: pick.tvShowDoctorNames,
    tvAudioEnabled: pick.tvAudioEnabled,
    tvRotationSeconds: pick.tvRotationSeconds,
    tvTheme: pick.tvTheme,
    tvAnnouncementText: pick.tvAnnouncementText,
  };
}

@Injectable()
export class QueueConfigService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly events: QueueEventsService,
  ) {}

  async getSettings(ctx: ClinicContext, branchId?: string) {
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      if (branchId) assertBranchAllowed(access, branchId);
      const [timezone, effective, overrides, doctorRooms, displayTokens] = await Promise.all([
        timezoneOf(tx, ctx.tenantId),
        effectiveQueueConfigTx(tx, ctx.tenantId, branchId),
        tx.queueConfig.findMany({
          where: { tenantId: ctx.tenantId, ...(access.branchIds ? { branchId: { in: access.branchIds } } : {}) },
          orderBy: { updatedAt: 'desc' },
        }),
        tx.queueDoctorRoom.findMany({
          where: { tenantId: ctx.tenantId, ...(access.branchIds ? { branchId: { in: access.branchIds } } : {}) },
          include: {
            branch: { select: { id: true, name: true } },
            doctorProfile: { select: { id: true, specialization: true, consultationMinutes: true, membership: { select: { displayName: true } } } },
          },
          orderBy: [{ branch: { name: 'asc' } }],
        }),
        tx.queueDisplayToken.findMany({
          where: { tenantId: ctx.tenantId, ...(access.branchIds ? { OR: [{ branchId: null }, { branchId: { in: access.branchIds } }] } : {}) },
          select: {
            id: true,
            label: true,
            branchId: true,
            doctorProfileId: true,
            isActive: true,
            expiresAt: true,
            lastUsedAt: true,
            revokedAt: true,
            createdAt: true,
            branch: { select: { id: true, name: true } },
            doctorProfile: { select: { id: true, membership: { select: { displayName: true } } } },
          },
          orderBy: { createdAt: 'desc' },
        }),
      ]);
      return {
        timezone,
        effective,
        overrides,
        doctorRooms: doctorRooms.map((r) => ({
          id: r.id,
          branchId: r.branchId,
          branchName: r.branch.name,
          doctorProfileId: r.doctorProfileId,
          doctorName: r.doctorProfile.membership.displayName,
          specialization: r.doctorProfile.specialization,
          consultationMinutes: r.doctorProfile.consultationMinutes,
          consultationRoom: r.consultationRoom,
          tokenPrefix: r.tokenPrefix,
          isActive: r.isActive,
        })),
        displayTokens,
      };
    });
  }

  async updateSettings(ctx: ClinicContext, input: UpdateQueueSettingsInput) {
    const branchId = input.branchId ?? null;
    await this.db.tenant(ctx, async (tx) => {
      if (branchId) {
        const br = await tx.branch.findFirst({ where: { id: branchId, tenantId: ctx.tenantId }, select: { id: true } });
        if (!br) throw AppError.notFound('Branch');
      }
      if (
        input.operatingHoursStart !== undefined
        && input.operatingHoursEnd !== undefined
        && input.operatingHoursEnd <= input.operatingHoursStart
      ) {
        throw AppError.badRequest('INVALID_OPERATING_HOURS', 'Operating hours end time must be after start time.');
      }

      const existing = await tx.queueConfig.findFirst({
        where: { tenantId: ctx.tenantId, branchId },
        select: { id: true },
      });
      const data = {
        ...(input.tokenPrefix !== undefined ? { tokenPrefix: input.tokenPrefix.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '') || 'T' } : {}),
        ...(input.numberPadding !== undefined ? { numberPadding: input.numberPadding } : {}),
        ...(input.resetPolicy !== undefined ? { resetPolicy: input.resetPolicy } : {}),
        ...(input.defaultConsultationMinutes !== undefined ? { defaultConsultationMinutes: input.defaultConsultationMinutes } : {}),
        ...(input.useObservedDuration !== undefined ? { useObservedDuration: input.useObservedDuration } : {}),
        ...(input.minObservedSamples !== undefined ? { minObservedSamples: input.minObservedSamples } : {}),
        ...(input.operatingHoursStart !== undefined ? { operatingHoursStart: input.operatingHoursStart } : {}),
        ...(input.operatingHoursEnd !== undefined ? { operatingHoursEnd: input.operatingHoursEnd } : {}),
        ...(input.syncAppointmentOnComplete !== undefined ? { syncAppointmentOnComplete: input.syncAppointmentOnComplete } : {}),
        ...(input.patientAccessEnabled !== undefined ? { patientAccessEnabled: input.patientAccessEnabled } : {}),
        ...(input.tvShowNextCount !== undefined ? { tvShowNextCount: input.tvShowNextCount } : {}),
        ...(input.tvShowDoctorNames !== undefined ? { tvShowDoctorNames: input.tvShowDoctorNames } : {}),
        ...(input.tvAudioEnabled !== undefined ? { tvAudioEnabled: input.tvAudioEnabled } : {}),
        ...(input.tvRotationSeconds !== undefined ? { tvRotationSeconds: input.tvRotationSeconds } : {}),
        ...(input.tvTheme !== undefined ? { tvTheme: input.tvTheme } : {}),
        ...(input.tvAnnouncementText !== undefined ? { tvAnnouncementText: input.tvAnnouncementText?.trim() || null } : {}),
      };

      const saved = existing
        ? await tx.queueConfig.update({ where: { id: existing.id }, data })
        : await tx.queueConfig.create({ data: { tenantId: ctx.tenantId, branchId, ...data } });

      if (input.doctorRooms?.length) {
        for (const room of input.doctorRooms) {
          const [br, doc] = await Promise.all([
            tx.branch.findFirst({ where: { id: room.branchId, tenantId: ctx.tenantId }, select: { id: true } }),
            tx.doctorProfile.findFirst({ where: { id: room.doctorProfileId, tenantId: ctx.tenantId }, select: { id: true } }),
          ]);
          if (!br) throw AppError.notFound('Branch');
          if (!doc) throw AppError.notFound('Doctor');
          const prefixClean = room.tokenPrefix?.trim()
            ? room.tokenPrefix.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '') || null
            : null;
          await tx.queueDoctorRoom.upsert({
            where: {
              tenantId_branchId_doctorProfileId: {
                tenantId: ctx.tenantId,
                branchId: room.branchId,
                doctorProfileId: room.doctorProfileId,
              },
            },
            create: {
              tenantId: ctx.tenantId,
              branchId: room.branchId,
              doctorProfileId: room.doctorProfileId,
              consultationRoom: room.consultationRoom.trim(),
              tokenPrefix: prefixClean,
              isActive: room.isActive ?? true,
            },
            update: {
              consultationRoom: room.consultationRoom.trim(),
              tokenPrefix: prefixClean,
              isActive: room.isActive ?? true,
            },
          });
        }
      }

      await this.audit.record(tx, ctx, {
        action: 'queue.config_updated',
        entityType: 'queue_config',
        entityId: saved.id,
        tenantId: ctx.tenantId,
        metadata: { branchId, fields: Object.keys(data), roomsUpdated: input.doctorRooms?.length ?? 0 },
      });
    });

    this.events.emit({
      tenantId: ctx.tenantId,
      branchId: branchId ?? '',
      doctorProfileId: '',
      queueEntryId: '',
      event: 'queue.config_updated',
    });
    return this.getSettings(ctx, branchId ?? undefined);
  }

  async setSessionStatus(ctx: ClinicContext, input: SetSessionStatusInput) {
    const now = new Date();
    const session = await this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      assertBranchAllowed(access, input.branchId);
      const readsAll = access.roles.includes('CLINIC_ADMIN') || access.roles.includes('RECEPTIONIST');
      if (!readsAll) {
        const ownDoc = await tx.doctorProfile.findFirst({ where: { tenantId: ctx.tenantId, membershipId: access.membershipId }, select: { id: true } });
        if (ownDoc?.id !== input.doctorId) {
          throw AppError.forbidden('QUEUE_FORBIDDEN', 'You can only update your own queue session.');
        }
      }
      const [br, doc] = await Promise.all([
        tx.branch.findFirst({ where: { id: input.branchId, tenantId: ctx.tenantId }, select: { id: true } }),
        tx.doctorProfile.findFirst({ where: { id: input.doctorId, tenantId: ctx.tenantId }, select: { id: true } }),
      ]);
      if (!br) throw AppError.notFound('Branch');
      if (!doc) throw AppError.notFound('Doctor');
      const timezone = await timezoneOf(tx, ctx.tenantId);
      const dateKey = (input.date ?? localDay(now, timezone)).replaceAll('-', '');

      const saved = await tx.queueSession.upsert({
        where: {
          tenantId_branchId_doctorProfileId_dateKey: {
            tenantId: ctx.tenantId,
            branchId: input.branchId,
            doctorProfileId: input.doctorId,
            dateKey,
          },
        },
        create: {
          tenantId: ctx.tenantId,
          branchId: input.branchId,
          doctorProfileId: input.doctorId,
          dateKey,
          status: input.status,
          consultationRoom: input.consultationRoom?.trim() || null,
          openedAt: now,
          closedAt: input.status === 'CLOSED' ? now : null,
          updatedBy: ctx.membershipId,
        },
        update: {
          status: input.status,
          ...(input.consultationRoom !== undefined ? { consultationRoom: input.consultationRoom?.trim() || null } : {}),
          ...(input.status === 'CLOSED' ? { closedAt: now } : { closedAt: null }),
          updatedBy: ctx.membershipId,
        },
      });
      await this.audit.record(tx, ctx, {
        action: 'queue.session_updated',
        entityType: 'queue_session',
        entityId: saved.id,
        tenantId: ctx.tenantId,
        metadata: { status: input.status, dateKey },
      });
      return saved;
    });

    this.events.emit({
      tenantId: ctx.tenantId,
      branchId: session.branchId,
      doctorProfileId: session.doctorProfileId,
      queueEntryId: session.id,
      event: 'queue.session_updated',
    });
    return session;
  }

  async createDisplayToken(ctx: ClinicContext, input: CreateDisplayTokenInput) {
    const { raw, hash } = generateOpaqueToken(24);
    const expiresAt = input.expiresInDays ? new Date(Date.now() + input.expiresInDays * 86_400_000) : null;
    const saved = await this.db.tenant(ctx, async (tx) => {
      if (input.branchId) {
        const br = await tx.branch.findFirst({ where: { id: input.branchId, tenantId: ctx.tenantId }, select: { id: true } });
        if (!br) throw AppError.notFound('Branch');
      }
      if (input.doctorProfileId) {
        const doc = await tx.doctorProfile.findFirst({ where: { id: input.doctorProfileId, tenantId: ctx.tenantId }, select: { id: true } });
        if (!doc) throw AppError.notFound('Doctor');
      }
      const created = await tx.queueDisplayToken.create({
        data: {
          tenantId: ctx.tenantId,
          branchId: input.branchId ?? null,
          doctorProfileId: input.doctorProfileId ?? null,
          label: input.label.trim(),
          tokenHash: hash,
          expiresAt,
          createdBy: ctx.membershipId,
        },
        select: { id: true, label: true, branchId: true, doctorProfileId: true, isActive: true, expiresAt: true, createdAt: true },
      });
      await this.audit.record(tx, ctx, {
        action: 'queue.display_token_created',
        entityType: 'queue_display_token',
        entityId: created.id,
        tenantId: ctx.tenantId,
        metadata: { label: created.label, branchId: created.branchId, doctorProfileId: created.doctorProfileId },
      });
      return created;
    });
    return { ...saved, token: raw, path: `/tv/${raw}` };
  }

  async revokeDisplayToken(ctx: ClinicContext, id: string) {
    const now = new Date();
    return this.db.tenant(ctx, async (tx) => {
      const existing = await tx.queueDisplayToken.findFirst({ where: { id, tenantId: ctx.tenantId }, select: { id: true, label: true } });
      if (!existing) throw AppError.notFound('Display token');
      await tx.queueDisplayToken.update({
        where: { id: existing.id },
        data: { isActive: false, revokedAt: now },
      });
      await this.audit.record(tx, ctx, {
        action: 'queue.display_token_revoked',
        entityType: 'queue_display_token',
        entityId: existing.id,
        tenantId: ctx.tenantId,
        metadata: { label: existing.label },
      });
      return { revoked: true, id: existing.id };
    });
  }

  async resolveTrackingToken(rawToken: string) {
    const cleaned = rawToken?.trim();
    if (!cleaned || cleaned.length < 16 || cleaned.length > 128) return null;
    const hash = hashOpaqueToken(cleaned);
    const rows = await this.db.auth((tx) =>
      tx.$queryRaw<{ tenant_id: string; queue_entry_id: string; branch_id: string; doctor_profile_id: string; date_key: string }[]>`
        SELECT tenant_id, queue_entry_id, branch_id, doctor_profile_id, date_key
        FROM app.lookup_queue_tracking_token(${hash})
      `,
    );
    const hit = rows[0];
    if (!hit) return null;
    return {
      tenantId: hit.tenant_id,
      queueEntryId: hit.queue_entry_id,
      branchId: hit.branch_id,
      doctorProfileId: hit.doctor_profile_id,
      dateKey: hit.date_key,
    };
  }

  async resolveDisplayToken(rawToken: string) {
    const cleaned = rawToken?.trim();
    if (!cleaned || cleaned.length < 16 || cleaned.length > 128) return null;
    const hash = hashOpaqueToken(cleaned);
    const rows = await this.db.auth((tx) =>
      tx.$queryRaw<{ id: string; tenant_id: string; branch_id: string | null; doctor_profile_id: string | null; is_active: boolean; expires_at: Date | null }[]>`
        SELECT id, tenant_id, branch_id, doctor_profile_id, is_active, expires_at
        FROM app.lookup_queue_display_token(${hash})
      `,
    );
    const hit = rows[0];
    if (!hit) return null;
    return {
      id: hit.id,
      tenantId: hit.tenant_id,
      branchId: hit.branch_id,
      doctorProfileId: hit.doctor_profile_id,
      isActive: hit.is_active,
      expiresAt: hit.expires_at,
    };
  }
}
