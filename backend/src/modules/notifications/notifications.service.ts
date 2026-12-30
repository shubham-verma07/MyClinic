import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ClinicContext, Principal } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import { toPage, toSkipTake } from '../../common/pagination.js';
import type { Env } from '../../config/env.js';
import { CryptoService } from '../../crypto/crypto.service.js';
import { DbService } from '../../database/db.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { NotificationDeliveryStatus, TemplateApprovalStatus } from '../../generated/prisma/enums.js';
import { AuditService } from '../audit/audit.service.js';
import { normalizeWhatsappPhone, phoneLast4 } from '../whatsapp/whatsapp.security.js';
import { AutomationService } from './automation.service.js';
import { SAMPLE_TEMPLATE_VARIABLES, type TemplateVariableMap } from './notification-events.js';
import { NotificationEventsService } from './notification-events.service.js';
import type {
  ActivateTemplateDto,
  ConfigureProviderDto,
  CreateAutomationRuleDto,
  CreateTemplateDto,
  DeliveryLogQuery,
  EscalationQuery,
  NotificationListQuery,
  PreviewTemplateDto,
  ResolveEscalationDto,
  TemplateQuery,
  UpdateAutomationRuleDto,
  UpdateNotificationPreferencesDto,
  UpdateTemplateDto,
} from './notifications.dto.js';
import { assertSafeSmsUrl } from './providers/sms.adapter.js';
import { renderTemplate, validateTemplateContent } from './providers/template-renderer.js';

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function verifyHmacHex(rawBody: Buffer | undefined, signatureHeader: string | undefined, secret: string): boolean {
  if (!rawBody || !signatureHeader || !secret) return false;
  const cleaned = signatureHeader.replace(/^sha256=/i, '').trim();
  if (!/^[0-9a-f]{64}$/i.test(cleaned)) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  const provided = Buffer.from(cleaned, 'hex');
  return expected.length === provided.length && timingSafeEqual(expected, provided);
}

@Injectable()
export class NotificationsService {
  constructor(
    private readonly db: DbService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    private readonly automation: AutomationService,
    private readonly events: NotificationEventsService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  // ---------------------------------------------------------------------------
  // In-app Notification Center (clinic staff OR Super Admin platform scope)
  // ---------------------------------------------------------------------------

  private resolveClinicScope(principal: Principal, clinicHeader?: string): string | null {
    if (!clinicHeader) {
      if (!principal.isSuperAdmin) {
        throw AppError.badRequest('CLINIC_REQUIRED', 'Specify X-Clinic-Id to read clinic notifications.');
      }
      if (this.config.get('SUPER_ADMIN_MFA', { infer: true }) === 'required' && !principal.mfaVerified) {
        throw AppError.forbidden('MFA_REQUIRED', 'Set up and verify two-step sign-in before using platform notifications.');
      }
      return null;
    }
    const normalized = clinicHeader.trim().toLowerCase();
    const member = principal.memberships.find((m) => m.tenantId.toLowerCase() === normalized && m.clinicStatus === 'ACTIVE');
    if (!member) {
      throw AppError.forbidden('CLINIC_ACCESS_DENIED', 'You do not have active access to this clinic.');
    }
    return member.tenantId;
  }

  async listInApp(principal: Principal, clinicHeader: string | undefined, q: NotificationListQuery) {
    const tenantId = this.resolveClinicScope(principal, clinicHeader);
    const where: Prisma.NotificationWhereInput = {
      recipientUserId: principal.userId,
      tenantId,
      ...(q.unreadOnly === 'true' ? { isRead: false } : {}),
      ...(q.severity ? { severity: q.severity } : {}),
      ...(q.eventType ? { eventType: { startsWith: q.eventType } } : {}),
    };

    const run = async (tx: Parameters<Parameters<DbService['platform']>[1]>[0]) => {
      const total = await tx.notification.count({ where });
      const rows = await tx.notification.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        ...toSkipTake(q),
        select: {
          id: true,
          tenantId: true,
          appointmentId: true,
          doctorProfileId: true,
          eventType: true,
          severity: true,
          title: true,
          body: true,
          linkPath: true,
          isRead: true,
          readAt: true,
          createdAt: true,
        },
      });
      return toPage(rows, total, q);
    };

    return tenantId
      ? this.db.tenant({ tenantId, userId: principal.userId }, run)
      : this.db.platform(principal.userId, run);
  }

  async unreadCount(principal: Principal, clinicHeader: string | undefined): Promise<{ count: number }> {
    const tenantId = this.resolveClinicScope(principal, clinicHeader);
    const where: Prisma.NotificationWhereInput = {
      recipientUserId: principal.userId,
      tenantId,
      isRead: false,
    };
    const count = tenantId
      ? await this.db.tenant({ tenantId, userId: principal.userId }, (tx) => tx.notification.count({ where }))
      : await this.db.platform(principal.userId, (tx) => tx.notification.count({ where }));
    return { count };
  }

  async markRead(principal: Principal, clinicHeader: string | undefined, id: string): Promise<{ id: string; isRead: true; readAt: Date }> {
    const tenantId = this.resolveClinicScope(principal, clinicHeader);
    const now = new Date();
    const run = async (tx: Parameters<Parameters<DbService['platform']>[1]>[0]) => {
      const updated = await tx.notification.updateMany({
        where: { id, tenantId, recipientUserId: principal.userId },
        data: { isRead: true, readAt: now },
      });
      if (updated.count === 0) throw AppError.notFound('Notification');
      return { id, isRead: true as const, readAt: now };
    };
    return tenantId
      ? this.db.tenant({ tenantId, userId: principal.userId }, run)
      : this.db.platform(principal.userId, run);
  }

  async markAllRead(principal: Principal, clinicHeader: string | undefined): Promise<{ updated: number }> {
    const tenantId = this.resolveClinicScope(principal, clinicHeader);
    const now = new Date();
    const run = async (tx: Parameters<Parameters<DbService['platform']>[1]>[0]) => {
      const res = await tx.notification.updateMany({
        where: { tenantId, recipientUserId: principal.userId, isRead: false },
        data: { isRead: true, readAt: now },
      });
      return { updated: res.count };
    };
    return tenantId
      ? this.db.tenant({ tenantId, userId: principal.userId }, run)
      : this.db.platform(principal.userId, run);
  }

  // ---------------------------------------------------------------------------
  // Communication Preferences
  // ---------------------------------------------------------------------------

  async getPreferences(ctx: ClinicContext, patientId?: string) {
    if (patientId && !ctx.permissions.includes('patient:manage')) {
      throw AppError.forbidden('PATIENT_PREFERENCES_FORBIDDEN', 'Only clinic admins and receptionists can view patient preferences.');
    }
    return this.db.tenant(ctx, async (tx) => {
      const row = patientId
        ? await tx.notificationPreference.findFirst({
            where: { tenantId: ctx.tenantId, subjectType: 'PATIENT', patientId },
          })
        : await tx.notificationPreference.findFirst({
            where: { tenantId: ctx.tenantId, subjectType: 'USER', userId: ctx.userId },
          });
      if (row) return row;
      return {
        id: null,
        tenantId: ctx.tenantId,
        subjectType: patientId ? 'PATIENT' : 'USER',
        userId: patientId ? null : ctx.userId,
        patientId: patientId ?? null,
        inAppEnabled: true,
        emailEnabled: true,
        whatsappEnabled: true,
        smsEnabled: true,
        quietHoursStart: null,
        quietHoursEnd: null,
        locale: 'en',
      };
    });
  }

  async updatePreferences(ctx: ClinicContext, dto: UpdateNotificationPreferencesDto) {
    const isPatient = Boolean(dto.patientId);
    if (isPatient && !ctx.permissions.includes('patient:manage')) {
      throw AppError.forbidden('PATIENT_PREFERENCES_FORBIDDEN', 'Only clinic admins and receptionists can update patient preferences.');
    }
    return this.db.tenant(ctx, async (tx) => {
      if (dto.patientId) {
        const patient = await tx.patient.findFirst({ where: { id: dto.patientId, tenantId: ctx.tenantId }, select: { id: true } });
        if (!patient) throw AppError.notFound('Patient');
      }
      const existing = dto.patientId
        ? await tx.notificationPreference.findFirst({
            where: { tenantId: ctx.tenantId, subjectType: 'PATIENT', patientId: dto.patientId },
            select: { id: true },
          })
        : await tx.notificationPreference.findFirst({
            where: { tenantId: ctx.tenantId, subjectType: 'USER', userId: ctx.userId },
            select: { id: true },
          });
      const data = {
        ...(dto.inAppEnabled !== undefined ? { inAppEnabled: dto.inAppEnabled } : {}),
        ...(dto.emailEnabled !== undefined ? { emailEnabled: dto.emailEnabled } : {}),
        ...(dto.whatsappEnabled !== undefined ? { whatsappEnabled: dto.whatsappEnabled } : {}),
        ...(dto.smsEnabled !== undefined ? { smsEnabled: dto.smsEnabled } : {}),
        ...(dto.quietHoursStart !== undefined ? { quietHoursStart: dto.quietHoursStart } : {}),
        ...(dto.quietHoursEnd !== undefined ? { quietHoursEnd: dto.quietHoursEnd } : {}),
        ...(dto.locale !== undefined ? { locale: dto.locale } : {}),
      };
      const row = existing
        ? await tx.notificationPreference.update({ where: { id: existing.id }, data })
        : await tx.notificationPreference.create({
            data: {
              tenantId: ctx.tenantId,
              subjectType: dto.patientId ? 'PATIENT' : 'USER',
              userId: dto.patientId ? null : ctx.userId,
              patientId: dto.patientId ?? null,
              ...data,
            },
          });
      if (dto.patientId && dto.locale !== undefined) {
        const lower = dto.locale.trim().toLowerCase();
        const normalizedLang = lower.startsWith('hi') ? 'hi' : lower.startsWith('en') ? 'en' : null;
        if (normalizedLang) {
          await tx.patient.update({
            where: { id: dto.patientId },
            data: { preferredLanguage: normalizedLang },
          });
        }
      }
      await this.audit.record(tx, ctx, {
        action: 'notification_preferences.updated',
        entityType: 'notification_preference',
        entityId: row.id,
        tenantId: ctx.tenantId,
        metadata: { subjectType: row.subjectType },
      });
      return row;
    });
  }

  // ---------------------------------------------------------------------------
  // Templates
  // ---------------------------------------------------------------------------

  listTemplates(ctx: ClinicContext, q: TemplateQuery) {
    return this.db.tenant(ctx, async (tx) => {
      await this.automation.ensureDefaults(tx, ctx.tenantId);
      return tx.notificationTemplate.findMany({
        where: {
          tenantId: ctx.tenantId,
          ...(q.channel ? { channel: q.channel } : {}),
          ...(q.eventType ? { eventType: q.eventType } : {}),
          ...(q.approvalStatus ? { approvalStatus: q.approvalStatus } : {}),
          ...(q.language ? { language: q.language } : {}),
        },
        orderBy: [{ channel: 'asc' }, { eventType: 'asc' }, { code: 'asc' }, { language: 'asc' }],
      });
    });
  }

  async createTemplate(ctx: ClinicContext, dto: CreateTemplateDto) {
    const check = validateTemplateContent({
      subject: dto.subject,
      bodyText: dto.bodyText,
      bodyHtml: dto.bodyHtml,
    });
    if (check.issues.length > 0) {
      throw AppError.badRequest('INVALID_TEMPLATE', check.issues.map((i) => i.reason).join(' '));
    }

    const approvalStatus: TemplateApprovalStatus = dto.approvalStatus
      ?? (dto.channel === 'EMAIL' ? 'APPROVED' : 'DRAFT');
    if (approvalStatus === 'APPROVED' && dto.channel === 'WHATSAPP' && !dto.whatsappTemplateName) {
      throw AppError.badRequest('WHATSAPP_TEMPLATE_REQUIRED', 'Link a Meta WhatsApp template name before marking it approved.');
    }

    try {
      return await this.db.tenant(ctx, async (tx) => {
        const row = await tx.notificationTemplate.create({
          data: {
            tenantId: ctx.tenantId,
            channel: dto.channel,
            eventType: dto.eventType,
            code: dto.code,
            name: dto.name,
            language: dto.language ?? 'en',
            subject: dto.subject ?? null,
            bodyText: dto.bodyText,
            bodyHtml: dto.bodyHtml ?? null,
            whatsappTemplateName: dto.whatsappTemplateName ?? null,
            requiredVariables: check.variables,
            approvalStatus,
            isActive: true,
          },
        });
        await this.audit.record(tx, ctx, {
          action: 'notification_template.created',
          entityType: 'notification_template',
          entityId: row.id,
          tenantId: ctx.tenantId,
          metadata: { channel: row.channel, code: row.code, approvalStatus: row.approvalStatus },
        });
        return row;
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') {
        throw AppError.conflict('TEMPLATE_EXISTS', 'A template with this channel, code, and language already exists.');
      }
      throw err;
    }
  }

  async updateTemplate(ctx: ClinicContext, id: string, dto: UpdateTemplateDto) {
    return this.db.tenant(ctx, async (tx) => {
      const existing = await tx.notificationTemplate.findFirst({ where: { id, tenantId: ctx.tenantId } });
      if (!existing) throw AppError.notFound('Template');
      const subject = dto.subject !== undefined ? dto.subject : existing.subject;
      const bodyText = dto.bodyText !== undefined ? dto.bodyText : existing.bodyText;
      const bodyHtml = dto.bodyHtml !== undefined ? dto.bodyHtml : existing.bodyHtml;
      const whatsappTemplateName = dto.whatsappTemplateName !== undefined ? dto.whatsappTemplateName : existing.whatsappTemplateName;
      const check = validateTemplateContent({ subject, bodyText, bodyHtml });
      if (check.issues.length > 0) {
        throw AppError.badRequest('INVALID_TEMPLATE', check.issues.map((i) => i.reason).join(' '));
      }
      const contentChanged = subject !== existing.subject || bodyText !== existing.bodyText || bodyHtml !== existing.bodyHtml;
      const nextApproval: TemplateApprovalStatus = dto.approvalStatus !== undefined
        ? dto.approvalStatus
        : (contentChanged && (existing.channel === 'SMS' || existing.channel === 'WHATSAPP') && existing.approvalStatus === 'APPROVED'
            ? 'DRAFT'
            : existing.approvalStatus);
      if (nextApproval === 'APPROVED' && existing.channel === 'WHATSAPP' && !whatsappTemplateName) {
        throw AppError.badRequest('WHATSAPP_TEMPLATE_REQUIRED', 'Link a Meta WhatsApp template name before marking it approved.');
      }
      const row = await tx.notificationTemplate.update({
        where: { id },
        data: {
          ...(dto.name !== undefined ? { name: dto.name } : {}),
          subject,
          bodyText,
          bodyHtml,
          whatsappTemplateName,
          approvalStatus: nextApproval,
          requiredVariables: check.variables,
        },
      });
      await this.audit.record(tx, ctx, {
        action: 'notification_template.updated',
        entityType: 'notification_template',
        entityId: row.id,
        tenantId: ctx.tenantId,
        metadata: { channel: row.channel, code: row.code, approvalStatus: row.approvalStatus },
      });
      return row;
    });
  }

  async previewTemplate(ctx: ClinicContext, id: string, dto: PreviewTemplateDto) {
    return this.db.tenant(ctx, async (tx) => {
      const tpl = await tx.notificationTemplate.findFirst({ where: { id, tenantId: ctx.tenantId } });
      if (!tpl) throw AppError.notFound('Template');
      const vars: TemplateVariableMap = { ...SAMPLE_TEMPLATE_VARIABLES };
      if (dto.variables) {
        for (const [k, v] of Object.entries(dto.variables)) {
          if (k in SAMPLE_TEMPLATE_VARIABLES && typeof v === 'string') {
            vars[k as keyof TemplateVariableMap] = v.slice(0, 160);
          }
        }
      }
      const rendered = renderTemplate({ subject: tpl.subject, bodyText: tpl.bodyText, bodyHtml: tpl.bodyHtml }, vars);
      return {
        id: tpl.id,
        channel: tpl.channel,
        approvalStatus: tpl.approvalStatus,
        subject: rendered.subject ?? null,
        text: rendered.text,
        html: rendered.html,
        requiredVariables: tpl.requiredVariables,
        missingVariables: rendered.missingVariables,
      };
    });
  }

  async setTemplateActive(ctx: ClinicContext, id: string, active: boolean, dto?: ActivateTemplateDto) {
    return this.db.tenant(ctx, async (tx) => {
      const existing = await tx.notificationTemplate.findFirst({ where: { id, tenantId: ctx.tenantId } });
      if (!existing) throw AppError.notFound('Template');
      let approvalStatus = existing.approvalStatus;
      if (active && dto?.markApproved) {
        if (existing.channel === 'WHATSAPP' && !existing.whatsappTemplateName) {
          throw AppError.badRequest('WHATSAPP_TEMPLATE_REQUIRED', 'Link a Meta WhatsApp template name before marking it approved.');
        }
        approvalStatus = 'APPROVED';
      }
      const row = await tx.notificationTemplate.update({
        where: { id },
        data: { isActive: active, approvalStatus },
      });
      await this.audit.record(tx, ctx, {
        action: active ? 'notification_template.activated' : 'notification_template.deactivated',
        entityType: 'notification_template',
        entityId: row.id,
        tenantId: ctx.tenantId,
        metadata: { code: row.code, approvalStatus: row.approvalStatus },
      });
      return row;
    });
  }

  // ---------------------------------------------------------------------------
  // Automation Rules (declarative JSON only — zero arbitrary code)
  // ---------------------------------------------------------------------------

  listRules(ctx: ClinicContext) {
    return this.db.tenant(ctx, async (tx) => {
      await this.automation.ensureDefaults(tx, ctx.tenantId);
      return tx.notificationRule.findMany({
        where: { tenantId: ctx.tenantId },
        orderBy: [{ eventType: 'asc' }, { code: 'asc' }],
      });
    });
  }

  async createRule(ctx: ClinicContext, dto: CreateAutomationRuleDto) {
    try {
      return await this.db.tenant(ctx, async (tx) => {
        const row = await tx.notificationRule.create({
          data: {
            tenantId: ctx.tenantId,
            code: dto.code,
            name: dto.name,
            description: dto.description ?? null,
            eventType: dto.eventType,
            enabled: dto.enabled ?? true,
            channels: dto.channels,
            templateCode: dto.templateCode ?? null,
            reminderOffsetMinutes: dto.reminderOffsetMinutes ?? null,
            quietHoursStart: dto.quietHoursStart ?? null,
            quietHoursEnd: dto.quietHoursEnd ?? null,
            conditions: (dto.conditions ?? {}) as Prisma.InputJsonObject,
            actions: dto.actions as unknown as Prisma.InputJsonArray,
          },
        });
        await this.audit.record(tx, ctx, {
          action: 'notification_rule.created',
          entityType: 'notification_rule',
          entityId: row.id,
          tenantId: ctx.tenantId,
          metadata: { code: row.code, eventType: row.eventType, enabled: row.enabled },
        });
        return row;
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') {
        throw AppError.conflict('RULE_EXISTS', 'An automation rule with this code already exists.');
      }
      throw err;
    }
  }

  async updateRule(ctx: ClinicContext, id: string, dto: UpdateAutomationRuleDto) {
    return this.db.tenant(ctx, async (tx) => {
      const existing = await tx.notificationRule.findFirst({ where: { id, tenantId: ctx.tenantId } });
      if (!existing) throw AppError.notFound('Automation rule');
      const row = await tx.notificationRule.update({
        where: { id },
        data: {
          ...(dto.name !== undefined ? { name: dto.name } : {}),
          ...(dto.description !== undefined ? { description: dto.description } : {}),
          ...(dto.enabled !== undefined ? { enabled: dto.enabled } : {}),
          ...(dto.channels !== undefined ? { channels: dto.channels } : {}),
          ...(dto.templateCode !== undefined ? { templateCode: dto.templateCode } : {}),
          ...(dto.reminderOffsetMinutes !== undefined ? { reminderOffsetMinutes: dto.reminderOffsetMinutes } : {}),
          ...(dto.quietHoursStart !== undefined ? { quietHoursStart: dto.quietHoursStart } : {}),
          ...(dto.quietHoursEnd !== undefined ? { quietHoursEnd: dto.quietHoursEnd } : {}),
          ...(dto.conditions !== undefined ? { conditions: dto.conditions as Prisma.InputJsonObject } : {}),
          ...(dto.actions !== undefined ? { actions: dto.actions as unknown as Prisma.InputJsonArray } : {}),
        },
      });
      await this.audit.record(tx, ctx, {
        action: 'notification_rule.updated',
        entityType: 'notification_rule',
        entityId: row.id,
        tenantId: ctx.tenantId,
        metadata: { code: row.code, enabled: row.enabled },
      });
      return row;
    });
  }

  async setRuleEnabled(ctx: ClinicContext, id: string, enabled: boolean) {
    return this.db.tenant(ctx, async (tx) => {
      const existing = await tx.notificationRule.findFirst({ where: { id, tenantId: ctx.tenantId } });
      if (!existing) throw AppError.notFound('Automation rule');
      const row = await tx.notificationRule.update({ where: { id }, data: { enabled } });
      await this.audit.record(tx, ctx, {
        action: enabled ? 'notification_rule.enabled' : 'notification_rule.disabled',
        entityType: 'notification_rule',
        entityId: row.id,
        tenantId: ctx.tenantId,
        metadata: { code: row.code },
      });
      return row;
    });
  }

  // ---------------------------------------------------------------------------
  // Deliveries & Summary
  // ---------------------------------------------------------------------------

  listDeliveries(ctx: ClinicContext, q: DeliveryLogQuery) {
    const createdAtFilter = {
      ...(q.from && !Number.isNaN(Date.parse(q.from)) ? { gte: new Date(q.from) } : {}),
      ...(q.to && !Number.isNaN(Date.parse(q.to)) ? { lte: new Date(q.to) } : {}),
    };
    const where: Prisma.NotificationDeliveryWhereInput = {
      tenantId: ctx.tenantId,
      ...(q.channel ? { channel: q.channel } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.failureCategory ? { failureCategory: q.failureCategory } : {}),
      ...(q.provider ? { providerName: q.provider } : {}),
      ...(q.eventType ? { eventType: { startsWith: q.eventType } } : {}),
      ...(q.appointmentId ? { appointmentId: q.appointmentId } : {}),
      ...(q.branchId ? { appointment: { branchId: q.branchId } } : {}),
      ...(Object.keys(createdAtFilter).length > 0 ? { createdAt: createdAtFilter } : {}),
    };
    return this.db.tenant(ctx, async (tx) => {
      const total = await tx.notificationDelivery.count({ where });
      const rows = await tx.notificationDelivery.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        ...toSkipTake(q),
        select: {
          id: true,
          appointmentId: true,
          patientId: true,
          channel: true,
          eventType: true,
          language: true,
          recipientType: true,
          recipientMasked: true,
          status: true,
          providerName: true,
          providerMessageId: true,
          attemptCount: true,
          maxAttempts: true,
          nextRetryAt: true,
          scheduledFor: true,
          acceptedAt: true,
          sentAt: true,
          deliveredAt: true,
          readAt: true,
          failureCategory: true,
          failureCode: true,
          failureReason: true,
          lastErrorAt: true,
          deadLetteredAt: true,
          createdAt: true,
          appointment: { select: { appointmentNumber: true, branchId: true } },
        },
      });
      const patientIds = [...new Set(rows.flatMap((r) => (r.patientId ? [r.patientId] : [])))];
      const patients = patientIds.length > 0
        ? await tx.patient.findMany({
            where: { tenantId: ctx.tenantId, id: { in: patientIds } },
            select: { id: true, fullName: true },
          })
        : [];
      const patientMap = new Map(patients.map((p) => [p.id, p.fullName]));
      return toPage(
        rows.map(({ appointment, ...r }) => ({
          ...r,
          patientName: r.patientId ? (patientMap.get(r.patientId) ?? null) : null,
          appointmentNumber: appointment?.appointmentNumber ?? null,
          branchId: appointment?.branchId ?? null,
        })),
        total,
        q,
      );
    });
  }

  listDeliveryFailures(ctx: ClinicContext, q: DeliveryLogQuery) {
    const createdAtFilter = {
      ...(q.from && !Number.isNaN(Date.parse(q.from)) ? { gte: new Date(q.from) } : {}),
      ...(q.to && !Number.isNaN(Date.parse(q.to)) ? { lte: new Date(q.to) } : {}),
    };
    const where: Prisma.NotificationDeliveryWhereInput = {
      tenantId: ctx.tenantId,
      status: q.status ? q.status : { in: ['FAILED', 'RETRYING', 'EXHAUSTED', 'SKIPPED', 'SUPPRESSED'] },
      ...(q.channel ? { channel: q.channel } : {}),
      ...(q.failureCategory ? { failureCategory: q.failureCategory } : {}),
      ...(q.provider ? { providerName: q.provider } : {}),
      ...(q.eventType ? { eventType: { startsWith: q.eventType } } : {}),
      ...(q.branchId ? { appointment: { branchId: q.branchId } } : {}),
      ...(Object.keys(createdAtFilter).length > 0 ? { createdAt: createdAtFilter } : {}),
    };
    return this.db.tenant(ctx, async (tx) => {
      const total = await tx.notificationDelivery.count({ where });
      const rows = await tx.notificationDelivery.findMany({
        where,
        orderBy: [{ lastErrorAt: 'desc' }, { updatedAt: 'desc' }, { id: 'desc' }],
        ...toSkipTake(q),
        select: {
          id: true,
          appointmentId: true,
          patientId: true,
          channel: true,
          eventType: true,
          recipientMasked: true,
          status: true,
          providerName: true,
          attemptCount: true,
          maxAttempts: true,
          nextRetryAt: true,
          failureCategory: true,
          failureCode: true,
          failureReason: true,
          lastErrorAt: true,
          deadLetteredAt: true,
          createdAt: true,
          appointment: { select: { appointmentNumber: true } },
          attempts: {
            orderBy: { attemptNumber: 'desc' },
            take: 5,
            select: { attemptNumber: true, status: true, failureCategory: true, failureCode: true, failureReason: true, attemptedAt: true },
          },
        },
      });
      const patientIds = [...new Set(rows.flatMap((r) => (r.patientId ? [r.patientId] : [])))];
      const patients = patientIds.length > 0
        ? await tx.patient.findMany({
            where: { tenantId: ctx.tenantId, id: { in: patientIds } },
            select: { id: true, fullName: true },
          })
        : [];
      const patientMap = new Map(patients.map((p) => [p.id, p.fullName]));
      return toPage(
        rows.map(({ appointment, ...r }) => ({
          ...r,
          patientName: r.patientId ? (patientMap.get(r.patientId) ?? null) : null,
          appointmentNumber: appointment?.appointmentNumber ?? null,
        })),
        total,
        q,
      );
    });
  }

  listDeadLetterDeliveries(ctx: ClinicContext, q: DeliveryLogQuery) {
    return this.listDeliveryFailures(ctx, { ...q, status: 'EXHAUSTED' });
  }

  listEscalations(ctx: ClinicContext, q: EscalationQuery) {
    const where: Prisma.MessageEscalationWhereInput = {
      tenantId: ctx.tenantId,
      ...(q.status ? { status: q.status } : {}),
      ...(q.failureCategory ? { failureCategory: q.failureCategory } : {}),
    };
    return this.db.tenant(ctx, async (tx) => {
      const total = await tx.messageEscalation.count({ where });
      const rows = await tx.messageEscalation.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        ...toSkipTake(q),
        include: {
          delivery: {
            select: {
              channel: true,
              recipientMasked: true,
              status: true,
              providerName: true,
              appointment: { select: { appointmentNumber: true } },
            },
          },
        },
      });
      return toPage(
        rows.map(({ delivery, ...esc }) => ({
          ...esc,
          channel: delivery.channel,
          recipientMasked: delivery.recipientMasked,
          deliveryStatus: delivery.status,
          providerName: delivery.providerName,
          appointmentNumber: delivery.appointment?.appointmentNumber ?? null,
        })),
        total,
        q,
      );
    });
  }

  async resolveEscalation(ctx: ClinicContext, id: string, dto: ResolveEscalationDto) {
    const nextStatus = dto.status ?? 'RESOLVED';
    const now = new Date();
    return this.db.tenant(ctx, async (tx) => {
      const existing = await tx.messageEscalation.findFirst({ where: { id, tenantId: ctx.tenantId } });
      if (!existing) throw AppError.notFound('Message escalation');
      const updated = await tx.messageEscalation.update({
        where: { id },
        data: {
          status: nextStatus,
          ...(dto.internalNote !== undefined ? { internalNote: dto.internalNote.trim().slice(0, 1000) || null } : {}),
          ...(nextStatus === 'RESOLVED' ? { resolvedByMembershipId: ctx.membershipId, resolvedAt: now } : {}),
        },
      });
      await this.audit.record(tx, ctx, {
        action: 'notification_escalation.resolved',
        entityType: 'notification_delivery',
        entityId: existing.deliveryId,
        tenantId: ctx.tenantId,
        metadata: { escalationId: id, status: nextStatus },
      });
      return updated;
    });
  }

  getDelivery(ctx: ClinicContext, id: string) {
    return this.db.tenant(ctx, async (tx) => {
      const row = await tx.notificationDelivery.findFirst({
        where: { id, tenantId: ctx.tenantId },
        include: {
          appointment: { select: { appointmentNumber: true, status: true, startsAt: true } },
          attempts: { orderBy: { attemptNumber: 'asc' } },
          escalations: true,
        },
      });
      if (!row) throw AppError.notFound('Notification delivery');
      return row;
    });
  }

  deliverySummary(ctx: ClinicContext) {
    return this.db.tenant(ctx, async (tx) => {
      const [grouped, consentBlocked, openEscalations, providerErrors] = await Promise.all([
        tx.notificationDelivery.groupBy({
          by: ['status'],
          where: { tenantId: ctx.tenantId },
          _count: { _all: true },
        }),
        tx.notificationDelivery.count({
          where: { tenantId: ctx.tenantId, failureCategory: 'CONSENT' },
        }),
        tx.messageEscalation.count({
          where: { tenantId: ctx.tenantId, status: { in: ['OPEN', 'ACKNOWLEDGED'] } },
        }),
        tx.notificationDelivery.count({
          where: { tenantId: ctx.tenantId, status: { in: ['FAILED', 'RETRYING', 'EXHAUSTED'] }, failureCategory: { in: ['TEMPORARY', 'PERMANENT'] } },
        }),
      ]);
      const counts = new Map<NotificationDeliveryStatus, number>(grouped.map((g) => [g.status, g._count._all]));
      const queued = counts.get('QUEUED') ?? 0;
      const accepted = counts.get('ACCEPTED') ?? 0;
      const sent = counts.get('SENT') ?? 0;
      const delivered = (counts.get('DELIVERED') ?? 0) + (counts.get('READ') ?? 0);
      const retrying = counts.get('RETRYING') ?? 0;
      const failed = counts.get('FAILED') ?? 0;
      const exhausted = counts.get('EXHAUSTED') ?? 0;
      const skipped = (counts.get('SKIPPED') ?? 0) + (counts.get('SUPPRESSED') ?? 0) + (counts.get('CANCELLED') ?? 0);
      const attempted = accepted + sent + delivered + failed + retrying + exhausted;
      const deliveryRate = attempted > 0 ? Math.round((delivered / attempted) * 1000) / 10 : 0;
      return {
        totalSent: accepted + sent + delivered,
        delivered,
        failed: failed + exhausted,
        retrying,
        exhausted,
        pending: queued,
        skipped,
        consentBlocked,
        openEscalations,
        providerErrors,
        deliveryRate,
      };
    });
  }

  async retryDelivery(ctx: ClinicContext, id: string) {
    const now = new Date();
    const row = await this.db.tenant(ctx, async (tx) => {
      const existing = await tx.notificationDelivery.findFirst({
        where: { id, tenantId: ctx.tenantId },
        include: { appointment: { select: { branchId: true } } },
      });
      if (!existing) throw AppError.notFound('Notification delivery');
      if (!ctx.permissions.includes('clinic:update')) {
        const membership = await tx.membership.findFirst({
          where: { id: ctx.membershipId, tenantId: ctx.tenantId },
          select: { roles: true, branches: { select: { branchId: true } } },
        });
        const branchIds = membership && !membership.roles.includes('CLINIC_ADMIN') && membership.branches.length > 0
          ? membership.branches.map((b) => b.branchId)
          : undefined;
        if (!existing.appointment || (branchIds && !branchIds.includes(existing.appointment.branchId))) {
          throw AppError.forbidden('DELIVERY_RETRY_FORBIDDEN', 'You can only retry notifications for appointments in your assigned branches.');
        }
      }
      const res = await tx.notificationDelivery.updateMany({
        where: { id, tenantId: ctx.tenantId, status: { in: ['FAILED', 'EXHAUSTED', 'RETRYING'] } },
        data: {
          status: 'QUEUED',
          lockedAt: null,
          nextRetryAt: null,
          deadLetteredAt: null,
          scheduledFor: now,
          failureCategory: null,
          failureCode: null,
          failureReason: null,
          maxAttempts: Math.max(existing.maxAttempts, existing.attemptCount + 1),
        },
      });
      if (res.count === 0) {
        throw AppError.conflict('NOT_RETRYABLE', 'Only failed, retrying, or exhausted deliveries can be retried.');
      }
      const updated = await tx.notificationDelivery.findUniqueOrThrow({ where: { id } });
      await this.audit.record(tx, ctx, {
        action: 'notification_delivery.retried',
        entityType: 'notification_delivery',
        entityId: rowIdOf(updated),
        tenantId: ctx.tenantId,
        metadata: { channel: updated.channel, eventType: updated.eventType },
      });
      return updated;
    });
    this.events.kickDelivery(ctx.tenantId, row.id);
    return row;
  }

  // ---------------------------------------------------------------------------
  // Email / SMS Provider Configuration (WhatsApp uses /api/v1/whatsapp)
  // ---------------------------------------------------------------------------

  listProviders(ctx: ClinicContext) {
    return this.db.tenant(ctx, async (tx) => {
      const [accounts, wa] = await Promise.all([
        tx.notificationProviderAccount.findMany({
          where: { tenantId: ctx.tenantId },
          select: {
            id: true,
            channel: true,
            providerType: true,
            isEnabled: true,
            senderAddress: true,
            dltEntityId: true,
            credentialsEncrypted: true,
            webhookSecretHash: true,
            lastVerifiedAt: true,
            lastError: true,
            updatedAt: true,
          },
        }),
        tx.whatsappAccount.findFirst({
          where: { tenantId: ctx.tenantId },
          select: { id: true, provider: true, status: true, displayPhone: true, openwaSessionId: true, lastWebhookAt: true, lastMessageAt: true, lastError: true },
        }),
      ]);
      return {
        providers: accounts.map(({ credentialsEncrypted, webhookSecretHash, ...a }) => ({
          ...a,
          hasCredentials: Boolean(credentialsEncrypted),
          hasWebhookSecret: Boolean(webhookSecretHash),
        })),
        whatsapp: wa,
        whatsappActiveProvider: this.config.get('WHATSAPP_PROVIDER', { infer: true }),
      };
    });
  }

  async configureProvider(ctx: ClinicContext, channel: 'EMAIL' | 'SMS', dto: ConfigureProviderDto) {
    const cipher = await this.crypto.forTenant(ctx);
    let oneTimeWebhookSecret: string | undefined;

    const saved = await this.db.tenant(ctx, async (tx) => {
      const existing = await tx.notificationProviderAccount.findUnique({
        where: { tenantId_channel: { tenantId: ctx.tenantId, channel } },
      });
      const id = existing?.id ?? randomUUID();

      let currentCreds: Record<string, unknown> = {};
      if (existing?.credentialsEncrypted) {
        try {
          currentCreds = JSON.parse(
            cipher.decrypt('notification_provider_accounts.credentials_encrypted', existing.id, existing.credentialsEncrypted),
          ) as Record<string, unknown>;
        } catch {
          currentCreds = {};
        }
      }

      if (dto.rotateWebhookSecret || (!existing?.webhookSecretHash && dto.isEnabled !== false)) {
        oneTimeWebhookSecret = randomBytes(24).toString('base64url');
        currentCreds.webhookSecret = oneTimeWebhookSecret;
      }

      if (channel === 'EMAIL') {
        if (dto.smtpHost !== undefined) currentCreds.host = dto.smtpHost;
        if (dto.smtpPort !== undefined) currentCreds.port = dto.smtpPort;
        if (dto.smtpSecurity !== undefined) currentCreds.security = dto.smtpSecurity;
        if (dto.smtpUser !== undefined) currentCreds.user = dto.smtpUser;
        if (dto.smtpPassword !== undefined) currentCreds.password = dto.smtpPassword;
        if (dto.fromEmail !== undefined) currentCreds.from = dto.fromEmail;
      } else {
        if (dto.apiUrl !== undefined) {
          try {
            assertSafeSmsUrl(dto.apiUrl, this.config.get('NODE_ENV', { infer: true }));
          } catch (err) {
            throw AppError.badRequest('INVALID_SMS_URL', (err as Error).message);
          }
          currentCreds.apiUrl = dto.apiUrl;
        }
        if (dto.apiKey !== undefined) currentCreds.apiKey = dto.apiKey;
        if (dto.authHeader !== undefined) currentCreds.authHeader = dto.authHeader;
        if (dto.senderAddress !== undefined) currentCreds.senderId = dto.senderAddress;
        if (dto.dltEntityId !== undefined) currentCreds.dltEntityId = dto.dltEntityId;
      }

      const encrypted = cipher.encrypt(
        'notification_provider_accounts.credentials_encrypted',
        id,
        JSON.stringify(currentCreds),
      );
      const webhookSecretHash = oneTimeWebhookSecret
        ? sha256Hex(oneTimeWebhookSecret)
        : existing?.webhookSecretHash ?? null;

      const row = existing
        ? await tx.notificationProviderAccount.update({
            where: { id: existing.id },
            data: {
              providerType: dto.providerType,
              isEnabled: dto.isEnabled ?? true,
              senderAddress: dto.senderAddress ?? dto.fromEmail ?? existing.senderAddress,
              dltEntityId: dto.dltEntityId ?? existing.dltEntityId,
              credentialsEncrypted: encrypted,
              encryptionKeyVersion: cipher.activeVersion,
              webhookSecretHash,
              lastError: null,
            },
            select: { id: true, channel: true, providerType: true, isEnabled: true, senderAddress: true, dltEntityId: true, updatedAt: true },
          })
        : await tx.notificationProviderAccount.create({
            data: {
              id,
              tenantId: ctx.tenantId,
              channel,
              providerType: dto.providerType,
              isEnabled: dto.isEnabled ?? true,
              senderAddress: dto.senderAddress ?? dto.fromEmail ?? null,
              dltEntityId: dto.dltEntityId ?? null,
              credentialsEncrypted: encrypted,
              encryptionKeyVersion: cipher.activeVersion,
              webhookSecretHash,
            },
            select: { id: true, channel: true, providerType: true, isEnabled: true, senderAddress: true, dltEntityId: true, updatedAt: true },
          });

      await this.audit.record(tx, ctx, {
        action: 'notification_provider.configured',
        entityType: 'notification_provider',
        entityId: row.id,
        tenantId: ctx.tenantId,
        metadata: { channel, providerType: row.providerType, isEnabled: row.isEnabled, rotatedWebhookSecret: Boolean(oneTimeWebhookSecret) },
      });
      return row;
    });

    return {
      ...saved,
      hasCredentials: true,
      hasWebhookSecret: Boolean(oneTimeWebhookSecret),
      ...(oneTimeWebhookSecret ? { webhookSecret: oneTimeWebhookSecret } : {}),
    };
  }

  async disableProvider(ctx: ClinicContext, channel: 'EMAIL' | 'SMS'): Promise<void> {
    await this.db.tenant(ctx, async (tx) => {
      const existing = await tx.notificationProviderAccount.findUnique({
        where: { tenantId_channel: { tenantId: ctx.tenantId, channel } },
        select: { id: true },
      });
      if (!existing) return;
      await tx.notificationProviderAccount.update({
        where: { id: existing.id },
        data: { isEnabled: false, credentialsEncrypted: null, webhookSecretHash: null },
      });
      await this.audit.record(tx, ctx, {
        action: 'notification_provider.disabled',
        entityType: 'notification_provider',
        entityId: existing.id,
        tenantId: ctx.tenantId,
        metadata: { channel },
      });
    });
  }

  // ---------------------------------------------------------------------------
  // Signed Email / SMS Delivery Webhooks (never alter appointment state)
  // ---------------------------------------------------------------------------

  async handleProviderWebhook(params: {
    channel: 'EMAIL' | 'SMS';
    tenantId?: string;
    rawBody?: Buffer;
    signatureHeader?: string;
    payload: unknown;
  }): Promise<{ processed: boolean; duplicate?: boolean }> {
    if (!params.tenantId || !/^[0-9a-f-]{36}$/i.test(params.tenantId)) {
      throw AppError.unauthorized('INVALID_WEBHOOK', 'Missing or invalid clinic identifier.');
    }
    const tenantId = params.tenantId;
    const scope = { tenantId, userId: '' };

    const account = await this.db.auth((tx) =>
      tx.$queryRaw<{ id: string; tenant_id: string; provider_type: string; is_enabled: boolean }[]>`
        SELECT id, tenant_id, provider_type, is_enabled
        FROM app.lookup_notification_provider(${tenantId}::uuid, ${params.channel}::"NotificationChannel")
      `,
    );
    if (account.length === 0 || !account[0].is_enabled) {
      throw AppError.unauthorized('INVALID_WEBHOOK', 'Notification provider webhook is not enabled.');
    }

    const cipher = await this.crypto.forTenant(scope);
    const secretRow = await this.db.tenant(scope, (tx) =>
      tx.notificationProviderAccount.findUnique({
        where: { id: account[0].id },
        select: { credentialsEncrypted: true },
      }),
    );
    if (!secretRow?.credentialsEncrypted) {
      throw AppError.unauthorized('INVALID_WEBHOOK', 'Provider webhook secret is not configured.');
    }
    const parsedCreds = JSON.parse(
      cipher.decrypt('notification_provider_accounts.credentials_encrypted', account[0].id, secretRow.credentialsEncrypted),
    ) as { webhookSecret?: string };
    if (!parsedCreds.webhookSecret || !verifyHmacHex(params.rawBody, params.signatureHeader, parsedCreds.webhookSecret)) {
      throw AppError.unauthorized('INVALID_SIGNATURE', 'Invalid webhook signature.');
    }

    const body = (params.payload && typeof params.payload === 'object' ? params.payload : {}) as Record<string, unknown>;
    const externalEventId = typeof body.eventId === 'string' && body.eventId.trim() ? body.eventId.trim().slice(0, 180) : null;
    const messageId = typeof body.messageId === 'string' && body.messageId.trim() ? body.messageId.trim().slice(0, 160) : null;
    const rawStatus = typeof body.status === 'string' ? body.status.toUpperCase() : '';
    const recipient = typeof body.recipient === 'string' ? body.recipient.trim() : undefined;
    const errorCode = typeof body.errorCode === 'string' ? body.errorCode.slice(0, 80) : null;
    const errorReason = typeof body.errorReason === 'string' ? body.errorReason.slice(0, 500) : null;

    if (!externalEventId) {
      throw AppError.badRequest('INVALID_WEBHOOK_PAYLOAD', 'eventId is required.');
    }

    const mappedStatus: NotificationDeliveryStatus | null =
      rawStatus === 'SENT' ? 'SENT'
        : rawStatus === 'DELIVERED' ? 'DELIVERED'
          : rawStatus === 'READ' ? 'READ'
            : rawStatus === 'BOUNCED' || rawStatus === 'COMPLAINED' || rawStatus === 'FAILED' || rawStatus === 'UNDELIVERED' ? 'FAILED'
              : rawStatus === 'STOP' || rawStatus === 'OPT_OUT' ? 'SUPPRESSED'
                : null;
    if (!mappedStatus) {
      return { processed: false };
    }

    const now = new Date();
    const result = await this.db.tenant(scope, async (tx) => {
      try {
        await tx.notificationWebhookEvent.create({
          data: {
            tenantId,
            channel: params.channel,
            provider: account[0].provider_type,
            externalEventId,
            eventStatus: rawStatus.slice(0, 40),
            processedAt: now,
          },
        });
      } catch (err) {
        if ((err as { code?: string }).code === 'P2002') {
          return { processed: true, duplicate: true };
        }
        throw err;
      }

      if (messageId) {
        const allowedFrom: NotificationDeliveryStatus[] =
          mappedStatus === 'SENT' ? ['QUEUED', 'ACCEPTED', 'SENT']
            : mappedStatus === 'DELIVERED' ? ['QUEUED', 'ACCEPTED', 'SENT', 'DELIVERED']
              : mappedStatus === 'READ' ? ['QUEUED', 'ACCEPTED', 'SENT', 'DELIVERED', 'READ']
                : mappedStatus === 'FAILED' ? ['QUEUED', 'ACCEPTED', 'SENT', 'FAILED']
                  : ['QUEUED', 'ACCEPTED', 'SENT', 'SUPPRESSED'];
        await tx.notificationDelivery.updateMany({
          where: {
            tenantId,
            channel: params.channel,
            providerMessageId: messageId,
            status: { in: allowedFrom },
          },
          data: {
            status: mappedStatus,
            ...(mappedStatus === 'SENT' ? { sentAt: now } : {}),
            ...(mappedStatus === 'DELIVERED' ? { deliveredAt: now } : {}),
            ...(mappedStatus === 'READ' ? { readAt: now } : {}),
            ...(mappedStatus === 'FAILED' ? { failureCode: errorCode ?? rawStatus, failureReason: errorReason ?? `Provider reported ${rawStatus}` } : {}),
          },
        });
      }

      if (recipient && (rawStatus === 'BOUNCED' || rawStatus === 'COMPLAINED' || rawStatus === 'STOP' || rawStatus === 'OPT_OUT')) {
        if (params.channel === 'EMAIL') {
          const email = recipient.toLowerCase();
          await tx.notificationSuppression.createMany({
            data: [{
              tenantId,
              channel: 'EMAIL',
              addressIndex: cipher.lookup('integration_secrets.value_encrypted', `email:${email}`),
              addressLast4: email.split('@')[1]?.slice(0, 16) ?? null,
              reason: rawStatus,
              source: 'webhook',
            }],
            skipDuplicates: true,
          });
        } else {
          const norm = normalizeWhatsappPhone(recipient);
          if (norm) {
            await tx.notificationSuppression.createMany({
              data: [{
                tenantId,
                channel: 'SMS',
                addressIndex: cipher.lookup('patients.phone_encrypted', norm),
                addressLast4: phoneLast4(norm),
                reason: rawStatus,
                source: 'webhook',
              }],
              skipDuplicates: true,
            });
          }
        }
      }

      return { processed: true, duplicate: false };
    });

    return result;
  }
}

const rowIdOf = (r: { id: string }) => r.id;
