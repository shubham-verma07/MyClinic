import { randomBytes, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ClinicContext } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import { toPage, toSkipTake } from '../../common/pagination.js';
import type { Env } from '../../config/env.js';
import { buildWhatsappWebhookUrl } from '../../config/urls.js';
import { CryptoService } from '../../crypto/crypto.service.js';
import { DbService } from '../../database/db.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { AuditService } from '../audit/audit.service.js';
import { computeOutboxBackoffMs } from '../appointments/appointments-worker.js';
import type { WhatsappMessenger } from '../integrations/whatsapp/whatsapp.port.js';
import {
  DEFAULT_AUTOMATION_RULES,
  type AutomationAction,
} from '../notifications/notification-events.js';
import { getConsentState, isConsented } from '../privacy/consent.js';
import { OpenWaClient } from './providers/openwa/openwa.client.js';
import { toOpenWaChatId } from './providers/openwa/openwa.mapper.js';
import { OpenWaProvider, renderOpenWaFallbackText } from './providers/openwa/openwa.provider.js';
import { sanitizeMessagePreview, WhatsappMessageService } from './services/whatsapp-message.service.js';
import { WhatsappSessionService } from './services/whatsapp-session.service.js';
import { WhatsappApiError, WhatsappClient } from './whatsapp.client.js';
import type {
  AddConversationNoteDto, AssignConversationDto, ConfigureWhatsappDto, ConversationOwnershipActionDto,
  SendWhatsappReplyDto, SendWhatsappTestDto, UpdateWhatsappAutomationDto, UpdateWhatsappConversationDto,
  WhatsappConversationQuery, WhatsappMessageQuery,
} from './whatsapp.dto.js';
import {
  DEFAULT_CONVERSATION_EXPIRY_MINUTES,
  DEFAULT_INACTIVITY_WARNING_MINUTES,
  DEFAULT_RESUME_WINDOW_MINUTES,
  isResumableState,
  loadActiveBranchesInfo,
  loadBranchDoctorsInfo,
} from './whatsapp-phase-a.js';
import { hashVerifyToken, normalizeWhatsappPhone, phoneLast4, sanitizeWhatsappError } from './whatsapp.security.js';

const BATCH = 50;
const STALE_LOCK_MS = 5 * 60_000;

export interface WhatsappWorkerResult {
  sent: number;
  skippedNoConsent: number;
  failed: number;
  dead: number;
}

@Injectable()
export class WhatsappService implements WhatsappMessenger {
  constructor(
    private readonly db: DbService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    private readonly client: WhatsappClient,
    private readonly openwaClient: OpenWaClient,
    private readonly config: ConfigService<Env, true>,
    private readonly openwaProvider: OpenWaProvider,
    private readonly sessions: WhatsappSessionService,
    private readonly messageService: WhatsappMessageService,
  ) {}

  get activeProvider(): 'openwa' | 'meta' | 'none' {
    return this.config.get('WHATSAPP_PROVIDER', { infer: true });
  }

  private getPlatformEnvConfig() {
    if (this.config.get('WHATSAPP_PROVIDER', { infer: true }) !== 'meta') return null;
    const accessToken = this.config.get('WHATSAPP_ACCESS_TOKEN', { infer: true });
    const phoneNumberId = this.config.get('WHATSAPP_PHONE_NUMBER_ID', { infer: true });
    const wabaId = this.config.get('WHATSAPP_BUSINESS_ACCOUNT_ID', { infer: true });
    const apiVersion = this.config.get('WHATSAPP_API_VERSION', { infer: true }) || 'v25.0';
    const appSecret = this.config.get('WHATSAPP_APP_SECRET', { infer: true });
    const verifyToken = this.config.get('WHATSAPP_WEBHOOK_VERIFY_TOKEN', { infer: true });
    if (!accessToken || !phoneNumberId || !wabaId) return null;
    return { accessToken, phoneNumberId, wabaId, apiVersion, appSecret, verifyToken };
  }

  private async getAutomationSummary(ctx: ClinicContext) {
    return this.db.tenant(ctx, async (tx) => {
      const [
        account,
        privacyNotice,
        confirmRule,
        pendingCount,
        skippedNoConsentCount,
        failedCount,
        lastSentDelivery,
        lastFailedDelivery,
        lastSentWaMsg,
        lastFailedWaMsg,
      ] = await Promise.all([
        tx.whatsappAccount.findFirst({
          where: { tenantId: ctx.tenantId },
          orderBy: { createdAt: 'asc' },
          select: {
            defaultLanguage: true,
            interactiveBookingEnabled: true,
            inactivityWarningMinutes: true,
            conversationExpiryMinutes: true,
            resumeWindowMinutes: true,
          },
        }),
        tx.privacyNotice.findFirst({
          where: { tenantId: ctx.tenantId },
          select: { id: true },
        }),
        tx.notificationRule.findFirst({
          where: { tenantId: ctx.tenantId, code: 'appt_confirmed' },
          select: { enabled: true, actions: true },
        }),
        tx.notificationDelivery.count({
          where: { tenantId: ctx.tenantId, channel: 'WHATSAPP', status: 'QUEUED' },
        }),
        tx.notificationDelivery.count({
          where: { tenantId: ctx.tenantId, channel: 'WHATSAPP', status: 'SKIPPED', failureCode: 'NO_MESSAGE_CONSENT' },
        }),
        tx.notificationDelivery.count({
          where: { tenantId: ctx.tenantId, channel: 'WHATSAPP', status: 'FAILED' },
        }),
        tx.notificationDelivery.findFirst({
          where: { tenantId: ctx.tenantId, channel: 'WHATSAPP', status: { in: ['ACCEPTED', 'SENT', 'DELIVERED', 'READ'] } },
          orderBy: [{ updatedAt: 'desc' }],
          select: { acceptedAt: true, sentAt: true, deliveredAt: true, updatedAt: true },
        }),
        tx.notificationDelivery.findFirst({
          where: { tenantId: ctx.tenantId, channel: 'WHATSAPP', status: { in: ['FAILED', 'SKIPPED'] } },
          orderBy: [{ updatedAt: 'desc' }],
          select: { updatedAt: true, failureReason: true, failureCode: true },
        }),
        tx.whatsappMessage.findFirst({
          where: { tenantId: ctx.tenantId, direction: 'OUTBOUND', status: { in: ['SENT', 'DELIVERED', 'READ'] } },
          orderBy: [{ createdAt: 'desc' }],
          select: { createdAt: true },
        }),
        tx.whatsappMessage.findFirst({
          where: { tenantId: ctx.tenantId, direction: 'OUTBOUND', status: 'FAILED' },
          orderBy: [{ createdAt: 'desc' }],
          select: { createdAt: true, errorMessage: true },
        }),
      ]);

      let approvalConfirmationEnabled = true;
      let reminder2hEnabled = true;
      let reminderLeadMinutes = 120;
      if (confirmRule) {
        const actions = Array.isArray(confirmRule.actions) ? (confirmRule.actions as unknown as AutomationAction[]) : [];
        const notifyPatient = actions.find((a) => a.type === 'notify_patient');
        const scheduleReminders = actions.find((a) => a.type === 'schedule_reminders');
        approvalConfirmationEnabled = confirmRule.enabled
          && Boolean(notifyPatient && notifyPatient.type === 'notify_patient' && notifyPatient.channels.includes('WHATSAPP'));
        const h2 = scheduleReminders && scheduleReminders.type === 'schedule_reminders'
          ? scheduleReminders.reminders.find((r) => r.kind === 'H2')
          : undefined;
        reminder2hEnabled = confirmRule.enabled && Boolean(h2 && h2.channels.includes('WHATSAPP'));
        if (h2?.offsetMinutes) reminderLeadMinutes = h2.offsetMinutes;
      }

      const lastSentTimes = [
        lastSentDelivery?.deliveredAt ?? lastSentDelivery?.sentAt ?? lastSentDelivery?.acceptedAt ?? lastSentDelivery?.updatedAt ?? null,
        lastSentWaMsg?.createdAt ?? null,
      ].filter((d): d is Date => d !== null);
      const lastSuccessfulMessageAt = lastSentTimes.length > 0
        ? new Date(Math.max(...lastSentTimes.map((d) => d.getTime())))
        : null;

      const failedDeliveryTime = lastFailedDelivery?.updatedAt ?? null;
      const failedWaTime = lastFailedWaMsg?.createdAt ?? null;
      let lastFailedMessageAt: Date | null = null;
      let lastFailedReason: string | null = null;
      if (failedDeliveryTime && (!failedWaTime || failedDeliveryTime >= failedWaTime)) {
        lastFailedMessageAt = failedDeliveryTime;
        lastFailedReason = lastFailedDelivery?.failureReason ?? lastFailedDelivery?.failureCode ?? null;
      } else if (failedWaTime) {
        lastFailedMessageAt = failedWaTime;
        lastFailedReason = lastFailedWaMsg?.errorMessage ?? null;
      }

      return {
        hasPublishedPrivacyNotice: Boolean(privacyNotice),
        defaultLanguage: (account?.defaultLanguage === 'hi' ? 'hi' : 'en') as 'en' | 'hi',
        interactiveBookingEnabled: account?.interactiveBookingEnabled ?? true,
        inactivityWarningMinutes: account?.inactivityWarningMinutes ?? DEFAULT_INACTIVITY_WARNING_MINUTES,
        conversationExpiryMinutes: account?.conversationExpiryMinutes ?? DEFAULT_CONVERSATION_EXPIRY_MINUTES,
        resumeWindowMinutes: account?.resumeWindowMinutes ?? DEFAULT_RESUME_WINDOW_MINUTES,
        approvalConfirmationEnabled,
        reminder2hEnabled,
        reminderLeadMinutes,
        pendingNotificationCount: pendingCount,
        skippedNoConsentCount,
        failedNotificationCount: failedCount,
        lastSuccessfulMessageAt,
        lastFailedMessageAt,
        lastFailedReason: lastFailedReason ? sanitizeWhatsappError(lastFailedReason) : null,
      };
    });
  }

  async updateAutomation(ctx: ClinicContext, dto: UpdateWhatsappAutomationDto) {
    await this.db.tenant(ctx, async (tx) => {
      if (
        dto.defaultLanguage !== undefined
        || dto.interactiveBookingEnabled !== undefined
        || dto.inactivityWarningMinutes !== undefined
        || dto.conversationExpiryMinutes !== undefined
        || dto.resumeWindowMinutes !== undefined
      ) {
        const account = await tx.whatsappAccount.findFirst({
          where: { tenantId: ctx.tenantId },
          orderBy: { createdAt: 'asc' },
          select: { id: true },
        });
        if (!account) {
          throw AppError.conflict('WHATSAPP_NOT_CONNECTED', 'Initialize a WhatsApp session before changing automation settings.');
        }
        await tx.whatsappAccount.update({
          where: { id: account.id },
          data: {
            ...(dto.defaultLanguage !== undefined ? { defaultLanguage: dto.defaultLanguage } : {}),
            ...(dto.interactiveBookingEnabled !== undefined ? { interactiveBookingEnabled: dto.interactiveBookingEnabled } : {}),
            ...(dto.inactivityWarningMinutes !== undefined ? { inactivityWarningMinutes: dto.inactivityWarningMinutes } : {}),
            ...(dto.conversationExpiryMinutes !== undefined ? { conversationExpiryMinutes: dto.conversationExpiryMinutes } : {}),
            ...(dto.resumeWindowMinutes !== undefined ? { resumeWindowMinutes: dto.resumeWindowMinutes } : {}),
          },
        });
      }

      if (dto.approvalConfirmationEnabled !== undefined || dto.reminder2hEnabled !== undefined || dto.reminderLeadMinutes !== undefined) {
        const rulesToUpdate = ['appt_confirmed', 'appt_rescheduled', 'appt_date_changed', 'appt_time_changed'];
        for (const ruleCode of rulesToUpdate) {
          let rule = await tx.notificationRule.findFirst({
            where: { tenantId: ctx.tenantId, code: ruleCode },
          });
          if (!rule && ruleCode === 'appt_confirmed') {
            const seed = DEFAULT_AUTOMATION_RULES.find((r) => r.code === 'appt_confirmed');
            if (seed) {
              rule = await tx.notificationRule.create({
                data: {
                  tenantId: ctx.tenantId,
                  code: seed.code,
                  name: seed.name,
                  description: seed.description,
                  eventType: seed.eventType,
                  enabled: seed.enabled,
                  channels: seed.channels,
                  templateCode: seed.templateCode,
                  conditions: seed.conditions as Prisma.InputJsonObject,
                  actions: seed.actions as unknown as Prisma.InputJsonArray,
                },
              });
            }
          }
          if (!rule) continue;
          const rawActions = Array.isArray(rule.actions)
            ? (rule.actions as unknown as AutomationAction[])
            : [];
          const updatedActions = rawActions.map((action) => {
            if (ruleCode === 'appt_confirmed' && action.type === 'notify_patient' && dto.approvalConfirmationEnabled !== undefined) {
              const withoutWa = action.channels.filter((c) => c !== 'WHATSAPP');
              return {
                ...action,
                channels: dto.approvalConfirmationEnabled ? [...withoutWa, 'WHATSAPP'] : withoutWa,
              };
            }
            if (action.type === 'schedule_reminders' && (dto.reminder2hEnabled !== undefined || dto.reminderLeadMinutes !== undefined)) {
              const hasH2 = action.reminders.some((r) => r.kind === 'H2');
              const reminders = hasH2
                ? action.reminders.map((r) => {
                    if (r.kind !== 'H2') return r;
                    const nextChannels = dto.reminder2hEnabled === undefined
                      ? r.channels
                      : dto.reminder2hEnabled
                        ? [...r.channels.filter((c) => c !== 'WHATSAPP'), 'WHATSAPP' as const]
                        : r.channels.filter((c) => c !== 'WHATSAPP');
                    return {
                      ...r,
                      offsetMinutes: dto.reminderLeadMinutes ?? r.offsetMinutes,
                      channels: nextChannels,
                    };
                  })
                : (dto.reminder2hEnabled ?? true)
                  ? [
                      ...action.reminders,
                      {
                        kind: 'H2' as const,
                        offsetMinutes: dto.reminderLeadMinutes ?? 120,
                        channels: ['WHATSAPP' as const, 'EMAIL' as const, 'SMS' as const],
                        templateCode: 'appointment_reminder_2h',
                      },
                    ]
                  : action.reminders;
              return { ...action, reminders };
            }
            return action;
          });
          await tx.notificationRule.update({
            where: { id: rule.id },
            data: {
              ...(ruleCode === 'appt_confirmed' && (dto.approvalConfirmationEnabled === true || dto.reminder2hEnabled === true) ? { enabled: true } : {}),
              actions: updatedActions as unknown as Prisma.InputJsonArray,
            },
          });
        }
      }

      await this.audit.record(tx, ctx, {
        action: 'whatsapp.automation_updated',
        entityType: 'whatsapp_account',
        entityId: ctx.tenantId,
        tenantId: ctx.tenantId,
        metadata: {
          ...(dto.defaultLanguage !== undefined ? { defaultLanguage: dto.defaultLanguage } : {}),
          ...(dto.interactiveBookingEnabled !== undefined ? { interactiveBookingEnabled: dto.interactiveBookingEnabled } : {}),
          ...(dto.approvalConfirmationEnabled !== undefined ? { approvalConfirmationEnabled: dto.approvalConfirmationEnabled } : {}),
          ...(dto.reminder2hEnabled !== undefined ? { reminder2hEnabled: dto.reminder2hEnabled } : {}),
          ...(dto.reminderLeadMinutes !== undefined ? { reminderLeadMinutes: dto.reminderLeadMinutes } : {}),
        },
      });
    });

    return this.getAutomationSummary(ctx);
  }

  async getStatus(ctx: ClinicContext) {
    const activeProvider = this.activeProvider;
    const automation = await this.getAutomationSummary(ctx);
    if (activeProvider === 'openwa') {
      const openwaStatus = await this.sessions.getStatus(ctx.tenantId);
      const webhookUrl = this.sessions.getWebhookUrl();
      const dbAccount = await this.db.tenant(ctx, (tx) =>
        tx.whatsappAccount.findFirst({
          where: { tenantId: ctx.tenantId, provider: 'openwa' },
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            openwaSessionId: true,
            openwaSessionName: true,
            displayPhone: true,
            status: true,
            lastWebhookAt: true,
            lastWebhookError: true,
            lastMessageAt: true,
            lastError: true,
            connectedAt: true,
            disconnectedAt: true,
            updatedAt: true,
          },
        }),
      );
      return {
        activeProvider: 'openwa' as const,
        configured: openwaStatus.configured,
        source: dbAccount ? ('clinic' as const) : ('env' as const),
        webhookUrl,
        automation,
        openwa: {
          ...openwaStatus,
          webhookUrl,
          lastWebhookAt: dbAccount?.lastWebhookAt ?? null,
          lastWebhookError: dbAccount?.lastWebhookError ?? null,
          lastMessageAt: dbAccount?.lastMessageAt ?? null,
          connectedAt: dbAccount?.connectedAt ?? null,
          disconnectedAt: dbAccount?.disconnectedAt ?? null,
        },
        meta: {
          status: 'inactive' as const,
          label: 'Not configured — Coming later',
        },
        account: dbAccount
          ? {
            id: dbAccount.id,
            wabaId: 'openwa',
            phoneNumberId: dbAccount.openwaSessionId ?? '',
            displayPhone: openwaStatus.displayPhone ?? (dbAccount.displayPhone === 'pending' ? 'Pending QR scan' : dbAccount.displayPhone),
            apiVersion: 'openwa-0.42.1',
            status: openwaStatus.integrationStatus,
            hasAccessToken: false,
            hasAppSecret: false,
            hasVerifyToken: false,
            webhookVerifiedAt: dbAccount.lastWebhookAt,
            lastMessageAt: dbAccount.lastMessageAt,
            lastError: openwaStatus.lastError ?? dbAccount.lastError,
            connectedAt: dbAccount.connectedAt,
            disconnectedAt: dbAccount.disconnectedAt,
            updatedAt: dbAccount.updatedAt,
          }
          : null,
      };
    }

    const webhookUrl = buildWhatsappWebhookUrl({
      appPublicUrl: this.config.get('APP_PUBLIC_URL', { infer: true }),
      whatsappWebhookBaseUrl: this.config.get('WHATSAPP_WEBHOOK_BASE_URL', { infer: true }),
      whatsappWebhookPath: this.config.get('WHATSAPP_WEBHOOK_PATH', { infer: true }),
    });
    const platformConfig = this.getPlatformEnvConfig();
    return this.db.tenant(ctx, async (tx) => {
      const account = await tx.whatsappAccount.findFirst({
        where: { tenantId: ctx.tenantId },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          wabaId: true,
          phoneNumberId: true,
          displayPhone: true,
          apiVersion: true,
          status: true,
          webhookVerifiedAt: true,
          lastWebhookAt: true,
          lastWebhookError: true,
          lastMessageAt: true,
          lastError: true,
          connectedAt: true,
          disconnectedAt: true,
          accessTokenEncrypted: true,
          appSecretEncrypted: true,
          verifyTokenHash: true,
          updatedAt: true,
        },
      });
      if (!account) {
        if (platformConfig) {
          return {
            activeProvider,
            configured: true,
            source: 'env' as const,
            webhookUrl,
            automation,
            meta: { status: 'configured' as const, label: 'Configured (.env)' },
            account: {
              id: 'env-default',
              wabaId: platformConfig.wabaId,
              phoneNumberId: platformConfig.phoneNumberId,
              displayPhone: 'Platform default (.env)',
              apiVersion: platformConfig.apiVersion,
              status: 'CONNECTED' as const,
              hasAccessToken: true,
              hasAppSecret: Boolean(platformConfig.appSecret),
              hasVerifyToken: Boolean(platformConfig.verifyToken),
              webhookVerifiedAt: null,
              lastMessageAt: null,
              lastError: null,
              connectedAt: null,
              disconnectedAt: null,
              updatedAt: null,
            },
          };
        }
        return {
          activeProvider,
          configured: false,
          webhookUrl,
          automation,
          meta: {
            status: 'not_configured' as const,
            label: 'Not configured — Coming later',
          },
          account: null,
        };
      }
      return {
        activeProvider,
        configured: Boolean(account.accessTokenEncrypted && account.appSecretEncrypted),
        source: 'clinic' as const,
        webhookUrl,
        automation,
        meta: {
          status: account.accessTokenEncrypted && account.appSecretEncrypted ? ('configured' as const) : ('not_configured' as const),
          label: account.accessTokenEncrypted && account.appSecretEncrypted ? 'Configured (clinic)' : 'Not configured',
        },
        account: {
          id: account.id,
          wabaId: account.wabaId,
          phoneNumberId: account.phoneNumberId,
          displayPhone: account.displayPhone,
          apiVersion: account.apiVersion,
          status: account.status,
          hasAccessToken: Boolean(account.accessTokenEncrypted),
          hasAppSecret: Boolean(account.appSecretEncrypted),
          hasVerifyToken: Boolean(account.verifyTokenHash),
          webhookVerifiedAt: account.webhookVerifiedAt,
          lastMessageAt: account.lastMessageAt,
          lastError: account.lastError,
          connectedAt: account.connectedAt,
          disconnectedAt: account.disconnectedAt,
          updatedAt: account.updatedAt,
        },
      };
    });
  }

  async configure(ctx: ClinicContext, dto: ConfigureWhatsappDto) {
    if (this.activeProvider === 'openwa') {
      throw AppError.conflict(
        'META_PROVIDER_INACTIVE',
        'Meta WhatsApp Business Cloud API is inactive while WHATSAPP_PROVIDER=openwa. Use OpenWA session pairing instead.',
      );
    }
    const normalizedPhone = normalizeWhatsappPhone(dto.displayPhone);
    if (!normalizedPhone) {
      throw AppError.badRequest('INVALID_PHONE', 'Enter a valid WhatsApp business phone number.');
    }
    const cipher = await this.crypto.forTenant(ctx);

    let generatedVerifyToken: string | undefined;
    const rawVerifyToken = dto.verifyToken ?? (dto.rotateVerifyToken ? (generatedVerifyToken = randomBytes(24).toString('base64url')) : undefined);
    const verifyTokenHash = rawVerifyToken ? hashVerifyToken(rawVerifyToken) : undefined;

    try {
      const saved = await this.db.tenant(ctx, async (tx) => {
        const existing = await tx.whatsappAccount.findFirst({
          where: { tenantId: ctx.tenantId },
          orderBy: { createdAt: 'asc' },
          select: { id: true, phoneNumberId: true, accessTokenEncrypted: true, appSecretEncrypted: true, verifyTokenHash: true, connectedAt: true },
        });
        const id = existing?.id ?? randomUUID();
        const accessTokenEncrypted = dto.accessToken
          ? cipher.encrypt('whatsapp_accounts.access_token_encrypted', id, dto.accessToken.trim())
          : undefined;
        const appSecretEncrypted = dto.appSecret
          ? cipher.encrypt('whatsapp_accounts.app_secret_encrypted', id, dto.appSecret.trim())
          : undefined;

        const hasToken = Boolean(accessTokenEncrypted ?? existing?.accessTokenEncrypted);
        const hasSecret = Boolean(appSecretEncrypted ?? existing?.appSecretEncrypted);
        const nextStatus = hasToken && hasSecret ? 'CONNECTED' : 'PENDING';
        const now = new Date();

        const row = existing
          ? await tx.whatsappAccount.update({
            where: { id: existing.id },
            data: {
              wabaId: dto.wabaId.trim(),
              phoneNumberId: dto.phoneNumberId.trim(),
              displayPhone: normalizedPhone,
              ...(dto.apiVersion ? { apiVersion: dto.apiVersion } : {}),
              ...(accessTokenEncrypted ? { accessTokenEncrypted } : {}),
              ...(appSecretEncrypted ? { appSecretEncrypted } : {}),
              ...(verifyTokenHash ? { verifyTokenHash } : {}),
              ...(verifyTokenHash || dto.phoneNumberId.trim() !== existing.phoneNumberId ? { webhookVerifiedAt: null } : {}),
              encryptionKeyVersion: cipher.activeVersion,
              status: nextStatus,
              lastError: null,
              connectedAt: nextStatus === 'CONNECTED' ? (existing.connectedAt ?? now) : existing.connectedAt,
              disconnectedAt: nextStatus === 'CONNECTED' ? null : undefined,
            },
            select: { id: true, status: true, phoneNumberId: true, displayPhone: true, wabaId: true, apiVersion: true },
          })
          : await tx.whatsappAccount.create({
            data: {
              id,
              tenantId: ctx.tenantId,
              wabaId: dto.wabaId.trim(),
              phoneNumberId: dto.phoneNumberId.trim(),
              displayPhone: normalizedPhone,
              apiVersion: dto.apiVersion ?? this.config.get('WHATSAPP_API_VERSION', { infer: true }) ?? 'v25.0',
              accessTokenEncrypted,
              appSecretEncrypted,
              verifyTokenHash,
              encryptionKeyVersion: cipher.activeVersion,
              status: nextStatus,
              connectedAt: nextStatus === 'CONNECTED' ? now : null,
            },
            select: { id: true, status: true, phoneNumberId: true, displayPhone: true, wabaId: true, apiVersion: true },
          });

        await this.audit.record(tx, ctx, {
          action: 'whatsapp.configured',
          entityType: 'whatsapp_account',
          entityId: row.id,
          tenantId: ctx.tenantId,
          metadata: {
            status: row.status,
            phoneNumberId: row.phoneNumberId,
            apiVersion: row.apiVersion,
            rotatedVerifyToken: Boolean(verifyTokenHash),
          },
        });
        return row;
      });
      return {
        ...saved,
        ...(generatedVerifyToken ? { verifyToken: generatedVerifyToken } : {}),
      };
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') {
        throw AppError.conflict('PHONE_NUMBER_ID_TAKEN', 'This WhatsApp Phone Number ID is already connected to another clinic.');
      }
      throw err;
    }
  }

  async disconnect(ctx: ClinicContext): Promise<void> {
    if (this.activeProvider === 'openwa') {
      await this.sessions.disconnect(ctx.tenantId, { logout: false, ctx });
      return;
    }
    await this.db.tenant(ctx, async (tx) => {
      const account = await tx.whatsappAccount.findFirst({ where: { tenantId: ctx.tenantId }, select: { id: true } });
      if (!account) return;
      await tx.whatsappAccount.update({
        where: { id: account.id },
        data: {
          accessTokenEncrypted: null,
          appSecretEncrypted: null,
          verifyTokenHash: null,
          status: 'DISCONNECTED',
          disconnectedAt: new Date(),
          lastError: null,
        },
      });
      await this.audit.record(tx, ctx, {
        action: 'whatsapp.disconnected',
        entityType: 'whatsapp_account',
        entityId: account.id,
        tenantId: ctx.tenantId,
      });
    });
  }

  listMessages(ctx: ClinicContext, q: WhatsappMessageQuery) {
    const where: Prisma.WhatsappMessageWhereInput = {
      tenantId: ctx.tenantId,
      ...(q.direction ? { direction: q.direction } : {}),
      ...(q.status ? { status: q.status } : {}),
    };
    return this.db.tenant(ctx, async (tx) => {
      const total = await tx.whatsappMessage.count({ where });
      const rows = await tx.whatsappMessage.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        ...toSkipTake(q),
        select: {
          id: true,
          patientId: true,
          appointmentId: true,
          providerMessageId: true,
          direction: true,
          messageType: true,
          templateName: true,
          phoneLast4: true,
          summary: true,
          status: true,
          errorCode: true,
          errorMessage: true,
          createdAt: true,
          patient: { select: { fullName: true } },
        },
      });
      return toPage(
        rows.map(({ patient, ...r }) => ({ ...r, patientName: patient?.fullName ?? null })),
        total,
        q,
      );
    });
  }

  listAssignableStaff(ctx: ClinicContext) {
    return this.db.tenant(ctx, (tx) =>
      tx.membership.findMany({
        where: {
          tenantId: ctx.tenantId,
          status: 'ACTIVE',
          OR: [{ roles: { has: 'CLINIC_ADMIN' } }, { roles: { has: 'RECEPTIONIST' } }],
        },
        orderBy: { displayName: 'asc' },
        select: { id: true, displayName: true, roles: true },
      }),
    );
  }

  listConversations(ctx: ClinicContext, q: WhatsappConversationQuery) {
    const search = q.search?.trim();
    const last4Query = search && /^\d{1,4}$/.test(search) ? search : null;
    const where: Prisma.WhatsappConversationWhereInput = {
      tenantId: ctx.tenantId,
      ...(q.status ? { status: q.status } : {}),
      ...(q.ownerType ? { ownerType: q.ownerType } : {}),
      ...(q.unreadOnly === 'true' ? { unreadCount: { gt: 0 } } : {}),
      ...(q.assignedToMe === 'true' ? { assignedMembershipId: ctx.membershipId } : {}),
      ...(q.unassignedOnly === 'true' ? { assignedMembershipId: null } : {}),
      ...(q.waitingOnly === 'true'
        ? { lastMessageDirection: 'INBOUND', status: { notIn: ['RESOLVED', 'CLOSED'] } }
        : {}),
      ...(search
        ? {
          OR: [
            { patient: { fullName: { contains: search, mode: 'insensitive' } } },
            ...(last4Query ? [{ phoneLast4: { contains: last4Query } }] : []),
          ],
        }
        : {}),
    };
    return this.db.tenant(ctx, async (tx) => {
      const total = await tx.whatsappConversation.count({ where });
      const rows = await tx.whatsappConversation.findMany({
        where,
        orderBy: [{ lastMessageAt: 'desc' }, { updatedAt: 'desc' }, { id: 'desc' }],
        ...toSkipTake(q),
        select: {
          id: true,
          patientId: true,
          assignedMembershipId: true,
          phoneLast4: true,
          state: true,
          workflowType: true,
          ownerType: true,
          version: true,
          status: true,
          automationPaused: true,
          unreadCount: true,
          lastMessageAt: true,
          lastInteractionAt: true,
          handoffRequestedAt: true,
          handedBackAt: true,
          resolvedAt: true,
          lastMessageDirection: true,
          lastMessagePreview: true,
          expiresAt: true,
          updatedAt: true,
          patient: { select: { fullName: true, isVerified: true, registrationSource: true, familyRelationship: true } },
        },
      });
      const assigneeIds = rows.flatMap((r) => (r.assignedMembershipId ? [r.assignedMembershipId] : []));
      const assignees = assigneeIds.length > 0
        ? await tx.membership.findMany({
          where: { tenantId: ctx.tenantId, id: { in: assigneeIds } },
          select: { id: true, displayName: true },
        })
        : [];
      const assigneeMap = new Map(assignees.map((a) => [a.id, a.displayName]));
      return toPage(
        rows.map(({ patient, ...r }) => ({
          ...r,
          patientName: patient?.fullName ?? null,
          patientVerified: patient?.isVerified ?? null,
          patientSource: patient?.registrationSource ?? null,
          patientRelationship: patient?.familyRelationship ?? null,
          assignedName: r.assignedMembershipId ? (assigneeMap.get(r.assignedMembershipId) ?? null) : null,
          resumable: isResumableState(r.state) && r.expiresAt > new Date(),
        })),
        total,
        q,
      );
    });
  }

  async getConversationMessages(ctx: ClinicContext, conversationId: string) {
    const cipher = await this.crypto.forTenant(ctx);
    const now = new Date();
    return this.db.tenant(ctx, async (tx) => {
      const conv = await tx.whatsappConversation.findFirst({
        where: { id: conversationId, tenantId: ctx.tenantId },
        select: {
          id: true,
          patientId: true,
          assignedMembershipId: true,
          phoneIndex: true,
          phoneLast4: true,
          state: true,
          workflowType: true,
          ownerType: true,
          version: true,
          status: true,
          automationPaused: true,
          unreadCount: true,
          lastMessageAt: true,
          lastInteractionAt: true,
          handoffRequestedAt: true,
          handedBackAt: true,
          resolvedAt: true,
          warningSentAt: true,
          expiresAt: true,
          data: true,
          patient: { select: { id: true, fullName: true, isVerified: true, registrationSource: true, familyRelationship: true } },
        },
      });
      if (!conv) throw AppError.notFound('Conversation');

      const [messages, suppressed, consentInfo, latestApptRow, assignee, historyRows, upcomingAppts, pastAppts] = await Promise.all([
        tx.whatsappMessage.findMany({
          where: {
            tenantId: ctx.tenantId,
            OR: [{ conversationId: conv.id }, { phoneIndex: conv.phoneIndex }],
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          take: 200,
          select: {
            id: true,
            direction: true,
            messageType: true,
            templateName: true,
            summary: true,
            bodyEncrypted: true,
            senderMembershipId: true,
            status: true,
            errorMessage: true,
            isRead: true,
            createdAt: true,
          },
        }),
        tx.notificationSuppression.findUnique({
          where: { tenantId_channel_addressIndex: { tenantId: ctx.tenantId, channel: 'WHATSAPP', addressIndex: conv.phoneIndex } },
          select: { reason: true },
        }),
        getConsentState(tx, ctx.tenantId, conv.patientId, 'APPOINTMENT_MESSAGES', { phoneIndex: conv.phoneIndex }),
        conv.patientId
          ? tx.appointment.findFirst({
              where: { tenantId: ctx.tenantId, patientId: conv.patientId },
              orderBy: [{ startsAt: 'desc' }, { createdAt: 'desc' }],
              select: {
                id: true,
                appointmentNumber: true,
                status: true,
                startsAt: true,
                branch: { select: { name: true } },
                doctorProfile: { select: { membership: { select: { displayName: true } } } },
                notificationDeliveries: {
                  where: { channel: 'WHATSAPP', recipientType: 'PATIENT' },
                  orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
                  take: 1,
                  select: {
                    eventType: true,
                    status: true,
                    failureCode: true,
                    failureReason: true,
                  },
                },
              },
            })
          : Promise.resolve(null),
        conv.assignedMembershipId
          ? tx.membership.findFirst({ where: { id: conv.assignedMembershipId, tenantId: ctx.tenantId }, select: { displayName: true } })
          : Promise.resolve(null),
        tx.conversationOwnershipHistory.findMany({
          where: { tenantId: ctx.tenantId, conversationId: conv.id },
          orderBy: [{ createdAt: 'desc' }],
          take: 50,
          select: {
            id: true,
            eventType: true,
            fromOwnerType: true,
            toOwnerType: true,
            fromMembershipId: true,
            toMembershipId: true,
            actorMembershipId: true,
            reason: true,
            note: true,
            createdAt: true,
          },
        }),
        conv.patientId
          ? tx.appointment.findMany({
              where: { tenantId: ctx.tenantId, patientId: conv.patientId, endsAt: { gt: now }, status: { in: ['PENDING_APPROVAL', 'CONFIRMED', 'RESCHEDULE_REQUESTED'] } },
              orderBy: { startsAt: 'asc' },
              take: 5,
              select: {
                id: true,
                appointmentNumber: true,
                status: true,
                startsAt: true,
                branch: { select: { name: true } },
                doctorProfile: { select: { membership: { select: { displayName: true } } } },
              },
            })
          : Promise.resolve([]),
        conv.patientId
          ? tx.appointment.findMany({
              where: {
                tenantId: ctx.tenantId,
                patientId: conv.patientId,
                OR: [{ endsAt: { lte: now } }, { status: { in: ['COMPLETED', 'CANCELLED', 'REJECTED', 'NO_SHOW', 'EXPIRED'] } }],
              },
              orderBy: { startsAt: 'desc' },
              take: 5,
              select: {
                id: true,
                appointmentNumber: true,
                status: true,
                startsAt: true,
                branch: { select: { name: true } },
                doctorProfile: { select: { membership: { select: { displayName: true } } } },
              },
            })
          : Promise.resolve([]),
      ]);

      // Opening the conversation marks inbound messages as read.
      if (conv.unreadCount > 0) {
        await tx.whatsappConversation.update({
          where: { id: conv.id },
          data: { unreadCount: 0 },
        });
        await tx.whatsappMessage.updateMany({
          where: { tenantId: ctx.tenantId, conversationId: conv.id, direction: 'INBOUND', isRead: false },
          data: { isRead: true },
        });
      }

      const allMemberIds = [
        ...messages.flatMap((m) => (m.senderMembershipId ? [m.senderMembershipId] : [])),
        ...historyRows.flatMap((h) => [h.actorMembershipId, h.toMembershipId, h.fromMembershipId].filter((x): x is string => Boolean(x))),
      ];
      const memberRows = allMemberIds.length > 0
        ? await tx.membership.findMany({ where: { tenantId: ctx.tenantId, id: { in: [...new Set(allMemberIds)] } }, select: { id: true, displayName: true } })
        : [];
      const memberMap = new Map(memberRows.map((s) => [s.id, s.displayName]));
      const convData = (conv.data && typeof conv.data === 'object' ? conv.data : {}) as { branchName?: string; doctorName?: string };

      return {
        conversation: {
          id: conv.id,
          patientId: conv.patientId,
          patientName: conv.patient?.fullName ?? null,
          patientVerified: conv.patient?.isVerified ?? null,
          patientSource: conv.patient?.registrationSource ?? null,
          patientRelationship: conv.patient?.familyRelationship ?? null,
          phoneLast4: conv.phoneLast4,
          state: conv.state,
          workflowType: conv.workflowType,
          ownerType: conv.ownerType,
          version: conv.version,
          status: conv.status,
          automationPaused: conv.automationPaused,
          assignedMembershipId: conv.assignedMembershipId,
          assignedName: assignee?.displayName ?? null,
          unreadCount: 0,
          resumable: isResumableState(conv.state) && conv.expiresAt > now,
          selectedBranchName: convData.branchName ?? null,
          selectedDoctorName: convData.doctorName ?? null,
          suppressedReason: suppressed?.reason ?? null,
          hasMessageConsent: consentInfo.state === 'GRANTED',
          consentState: consentInfo.state,
          hasPublishedPrivacyNotice: consentInfo.hasPublishedNotice,
          handoffRequestedAt: conv.handoffRequestedAt,
          handedBackAt: conv.handedBackAt,
          resolvedAt: conv.resolvedAt,
          lastInteractionAt: conv.lastInteractionAt,
          expiresAt: conv.expiresAt,
          latestAppointment: latestApptRow
            ? {
                id: latestApptRow.id,
                appointmentNumber: latestApptRow.appointmentNumber,
                status: latestApptRow.status,
                startsAt: latestApptRow.startsAt,
                branchName: latestApptRow.branch.name,
                doctorName: latestApptRow.doctorProfile.membership.displayName,
                lastNotificationEvent: latestApptRow.notificationDeliveries[0]?.eventType ?? null,
                lastNotificationStatus: latestApptRow.notificationDeliveries[0]?.status ?? null,
                lastNotificationFailureCode: latestApptRow.notificationDeliveries[0]?.failureCode ?? null,
                lastNotificationFailureReason: latestApptRow.notificationDeliveries[0]?.failureReason ?? null,
              }
            : null,
          upcomingAppointments: upcomingAppts.map((a) => ({
            id: a.id,
            appointmentNumber: a.appointmentNumber,
            status: a.status,
            startsAt: a.startsAt,
            branchName: a.branch.name,
            doctorName: a.doctorProfile.membership.displayName,
          })),
          previousAppointments: pastAppts.map((a) => ({
            id: a.id,
            appointmentNumber: a.appointmentNumber,
            status: a.status,
            startsAt: a.startsAt,
            branchName: a.branch.name,
            doctorName: a.doctorProfile.membership.displayName,
          })),
          lastMessageAt: conv.lastMessageAt,
        },
        ownershipHistory: historyRows.map((h) => ({
          ...h,
          actorName: h.actorMembershipId ? (memberMap.get(h.actorMembershipId) ?? 'Staff') : 'System',
          toName: h.toMembershipId ? (memberMap.get(h.toMembershipId) ?? null) : null,
          fromName: h.fromMembershipId ? (memberMap.get(h.fromMembershipId) ?? null) : null,
        })),
        messages: messages.map((m) => {
          let body: string | null = null;
          if (m.bodyEncrypted) {
            try {
              body = cipher.decrypt('whatsapp_messages.body_encrypted', m.id, m.bodyEncrypted);
            } catch {
              body = null;
            }
          }
          return {
            id: m.id,
            direction: m.direction,
            messageType: m.messageType,
            templateName: m.templateName,
            summary: m.summary,
            body,
            senderName: m.senderMembershipId ? (memberMap.get(m.senderMembershipId) ?? 'Staff') : null,
            status: m.status,
            errorMessage: m.errorMessage,
            createdAt: m.createdAt,
          };
        }),
      };
    });
  }

  async updateConversation(ctx: ClinicContext, conversationId: string, dto: UpdateWhatsappConversationDto) {
    return this.db.tenant(ctx, async (tx) => {
      const conv = await tx.whatsappConversation.findFirst({
        where: { id: conversationId, tenantId: ctx.tenantId },
        select: { id: true },
      });
      if (!conv) throw AppError.notFound('Conversation');

      if (dto.assignedMembershipId) {
        const member = await tx.membership.findFirst({
          where: {
            id: dto.assignedMembershipId,
            tenantId: ctx.tenantId,
            status: 'ACTIVE',
          },
          select: { id: true },
        });
        if (!member) throw AppError.badRequest('INVALID_ASSIGNEE', 'Assigned staff member must belong to this clinic and be active.');
      }

      const updated = await tx.whatsappConversation.update({
        where: { id: conv.id },
        data: {
          ...(dto.status !== undefined ? { status: dto.status } : {}),
          ...(dto.status === 'RESOLVED' || dto.status === 'CLOSED' ? { resolvedAt: new Date() } : {}),
          ...(dto.status === 'OPEN' ? { resolvedAt: null } : {}),
          ...(dto.automationPaused !== undefined ? { automationPaused: dto.automationPaused, ownerType: dto.automationPaused ? 'HUMAN' : 'BOT' } : {}),
          ...(dto.automationPaused === false ? { handedBackAt: new Date() } : {}),
          ...(dto.assignedMembershipId !== undefined ? { assignedMembershipId: dto.assignedMembershipId } : {}),
          ...(dto.markRead ? { unreadCount: 0 } : {}),
          version: { increment: 1 },
        },
        select: {
          id: true,
          status: true,
          ownerType: true,
          version: true,
          automationPaused: true,
          assignedMembershipId: true,
          unreadCount: true,
        },
      });
      if (dto.markRead) {
        await tx.whatsappMessage.updateMany({
          where: { tenantId: ctx.tenantId, conversationId: conv.id, direction: 'INBOUND', isRead: false },
          data: { isRead: true },
        });
      }
      await this.audit.record(tx, ctx, {
        action: 'whatsapp.conversation_updated',
        entityType: 'whatsapp_conversation',
        entityId: conv.id,
        tenantId: ctx.tenantId,
        metadata: {
          ...(dto.status !== undefined ? { status: dto.status } : {}),
          ...(dto.automationPaused !== undefined ? { automationPaused: dto.automationPaused } : {}),
          ...(dto.assignedMembershipId !== undefined ? { assigned: Boolean(dto.assignedMembershipId) } : {}),
        },
      });
      return updated;
    });
  }

  async replyToConversation(ctx: ClinicContext, conversationId: string, dto: SendWhatsappReplyDto) {
    if (this.activeProvider !== 'openwa') {
      throw AppError.conflict('PROVIDER_NOT_ACTIVE', 'Manual WhatsApp replies require the active OpenWA provider.');
    }
    const cipher = await this.crypto.forTenant(ctx);
    const target = await this.db.tenant(ctx, async (tx) => {
      const conv = await tx.whatsappConversation.findFirst({
        where: { id: conversationId, tenantId: ctx.tenantId },
        select: {
          id: true,
          patientId: true,
          phoneIndex: true,
          phoneEncrypted: true,
          patient: { select: { id: true, phoneEncrypted: true, erasedAt: true } },
        },
      });
      if (!conv) throw AppError.notFound('Conversation');
      if (conv.patient?.erasedAt) {
        throw AppError.conflict('PATIENT_ERASED', 'Cannot message an erased patient record.');
      }
      const suppressed = await tx.notificationSuppression.findUnique({
        where: { tenantId_channel_addressIndex: { tenantId: ctx.tenantId, channel: 'WHATSAPP', addressIndex: conv.phoneIndex } },
        select: { reason: true },
      });
      if (suppressed) {
        throw AppError.conflict('RECIPIENT_SUPPRESSED', `This contact has opted out (${suppressed.reason}). Wait for them to reply START.`);
      }
      let phone: string | null = null;
      if (conv.phoneEncrypted) {
        phone = cipher.decrypt('whatsapp_conversations.phone_encrypted', conv.id, conv.phoneEncrypted);
      } else if (conv.patient?.phoneEncrypted) {
        phone = cipher.decrypt('patients.phone_encrypted', conv.patient.id, conv.patient.phoneEncrypted);
      }
      if (!phone) {
        throw AppError.conflict('PHONE_UNAVAILABLE', 'No encrypted phone number is available to reply to this conversation yet.');
      }
      return { conversationId: conv.id, patientId: conv.patientId, phoneIndex: conv.phoneIndex, phone };
    });

    const chatId = toOpenWaChatId(target.phone);
    if (!chatId) throw AppError.badRequest('INVALID_PHONE', 'Stored conversation phone number is invalid.');
    const { accountId, sessionId } = await this.sessions.resolveSessionForSend(ctx.tenantId);

    const sent = await this.openwaClient.sendText(sessionId, chatId, dto.text);
    const msgId = await this.messageService.logOutbound({
      tenantId: ctx.tenantId,
      accountId,
      conversationId: target.conversationId,
      patientId: target.patientId,
      senderMembershipId: ctx.membershipId,
      providerMessageId: sent.messageId,
      messageType: 'TEXT',
      phoneIndex: target.phoneIndex,
      toPhone: target.phone,
      summary: 'Staff reply',
      body: dto.text,
      cipher,
      status: 'SENT',
    });

    // Replying manually hands the conversation over so the bot pauses until returned.
    await this.db.tenant(ctx, async (tx) => {
      await tx.whatsappConversation.update({
        where: { id: target.conversationId },
        data: {
          status: 'HANDED_OVER',
          ownerType: 'HUMAN',
          automationPaused: true,
          unreadCount: 0,
          version: { increment: 1 },
        },
      });
      await this.audit.record(tx, ctx, {
        action: 'whatsapp.manual_reply_sent',
        entityType: 'whatsapp_conversation',
        entityId: target.conversationId,
        tenantId: ctx.tenantId,
        metadata: { messageId: msgId },
      });
    });

    return { id: msgId, providerMessageId: sent.messageId, status: 'SENT' as const };
  }

  async takeoverConversation(ctx: ClinicContext, conversationId: string, dto: ConversationOwnershipActionDto) {
    const now = new Date();
    return this.db.tenant(ctx, async (tx) => {
      const existing = await tx.whatsappConversation.findFirst({
        where: { id: conversationId, tenantId: ctx.tenantId },
        select: { id: true, version: true, ownerType: true, assignedMembershipId: true },
      });
      if (!existing) throw AppError.notFound('Conversation');
      if (dto.expectedVersion !== undefined && existing.version !== dto.expectedVersion) {
        throw AppError.conflict('CONVERSATION_CONFLICT', 'This conversation was updated by someone else. Refresh and try again.');
      }
      const res = await tx.whatsappConversation.updateMany({
        where: { id: existing.id, tenantId: ctx.tenantId, version: existing.version },
        data: {
          ownerType: 'HUMAN',
          automationPaused: true,
          status: 'HANDED_OVER',
          assignedMembershipId: ctx.membershipId,
          handoffRequestedAt: now,
          version: { increment: 1 },
        },
      });
      if (res.count === 0) {
        throw AppError.conflict('CONVERSATION_CONFLICT', 'This conversation was claimed concurrently. Refresh and try again.');
      }
      await tx.conversationOwnershipHistory.create({
        data: {
          tenantId: ctx.tenantId,
          conversationId: existing.id,
          eventType: 'TAKEOVER',
          fromOwnerType: existing.ownerType,
          toOwnerType: 'HUMAN',
          fromMembershipId: existing.assignedMembershipId,
          toMembershipId: ctx.membershipId,
          actorMembershipId: ctx.membershipId,
          reason: dto.reason?.trim() || 'Staff took over conversation',
        },
      });
      await this.audit.record(tx, ctx, {
        action: 'whatsapp.conversation_takeover',
        entityType: 'whatsapp_conversation',
        entityId: existing.id,
        tenantId: ctx.tenantId,
        metadata: { previousOwner: existing.ownerType },
      });
      return tx.whatsappConversation.findUniqueOrThrow({
        where: { id: existing.id },
        select: { id: true, ownerType: true, status: true, automationPaused: true, assignedMembershipId: true, version: true },
      });
    });
  }

  async handbackConversation(ctx: ClinicContext, conversationId: string, dto: ConversationOwnershipActionDto) {
    const now = new Date();
    return this.db.tenant(ctx, async (tx) => {
      const existing = await tx.whatsappConversation.findFirst({
        where: { id: conversationId, tenantId: ctx.tenantId },
        select: { id: true, version: true, ownerType: true, assignedMembershipId: true, state: true, expiresAt: true },
      });
      if (!existing) throw AppError.notFound('Conversation');
      if (dto.expectedVersion !== undefined && existing.version !== dto.expectedVersion) {
        throw AppError.conflict('CONVERSATION_CONFLICT', 'This conversation was updated by someone else. Refresh and try again.');
      }
      const resumable = isResumableState(existing.state) && existing.expiresAt > now;
      const res = await tx.whatsappConversation.updateMany({
        where: { id: existing.id, tenantId: ctx.tenantId, version: existing.version },
        data: {
          ownerType: 'BOT',
          automationPaused: false,
          status: 'OPEN',
          handedBackAt: now,
          version: { increment: 1 },
        },
      });
      if (res.count === 0) {
        throw AppError.conflict('CONVERSATION_CONFLICT', 'This conversation was updated concurrently. Refresh and try again.');
      }
      await tx.conversationOwnershipHistory.create({
        data: {
          tenantId: ctx.tenantId,
          conversationId: existing.id,
          eventType: 'HANDBACK',
          fromOwnerType: existing.ownerType,
          toOwnerType: 'BOT',
          fromMembershipId: existing.assignedMembershipId,
          toMembershipId: null,
          actorMembershipId: ctx.membershipId,
          reason: dto.reason?.trim() || 'Returned to bot automation',
        },
      });
      await this.audit.record(tx, ctx, {
        action: 'whatsapp.conversation_handback',
        entityType: 'whatsapp_conversation',
        entityId: existing.id,
        tenantId: ctx.tenantId,
        metadata: { resumable, state: existing.state },
      });
      return {
        id: existing.id,
        ownerType: 'BOT' as const,
        status: 'OPEN' as const,
        automationPaused: false,
        resumable,
        version: existing.version + 1,
      };
    });
  }

  async assignConversation(ctx: ClinicContext, conversationId: string, dto: AssignConversationDto) {
    return this.db.tenant(ctx, async (tx) => {
      const existing = await tx.whatsappConversation.findFirst({
        where: { id: conversationId, tenantId: ctx.tenantId },
        select: { id: true, version: true, ownerType: true, assignedMembershipId: true },
      });
      if (!existing) throw AppError.notFound('Conversation');
      if (dto.expectedVersion !== undefined && existing.version !== dto.expectedVersion) {
        throw AppError.conflict('CONVERSATION_CONFLICT', 'This conversation was updated by someone else. Refresh and try again.');
      }
      if (dto.assignedMembershipId) {
        const member = await tx.membership.findFirst({
          where: { id: dto.assignedMembershipId, tenantId: ctx.tenantId, status: 'ACTIVE' },
          select: { id: true },
        });
        if (!member) throw AppError.badRequest('INVALID_ASSIGNEE', 'Assigned staff member must belong to this clinic and be active.');
      }
      const eventType = existing.assignedMembershipId && dto.assignedMembershipId ? 'REASSIGN' : 'ASSIGN';
      const updated = await tx.whatsappConversation.update({
        where: { id: existing.id },
        data: {
          assignedMembershipId: dto.assignedMembershipId,
          ...(dto.assignedMembershipId ? { ownerType: 'HUMAN', automationPaused: true } : {}),
          version: { increment: 1 },
        },
        select: { id: true, assignedMembershipId: true, ownerType: true, status: true, version: true },
      });
      await tx.conversationOwnershipHistory.create({
        data: {
          tenantId: ctx.tenantId,
          conversationId: existing.id,
          eventType,
          fromOwnerType: existing.ownerType,
          toOwnerType: updated.ownerType,
          fromMembershipId: existing.assignedMembershipId,
          toMembershipId: dto.assignedMembershipId,
          actorMembershipId: ctx.membershipId,
          reason: dto.reason?.trim() || null,
        },
      });
      await this.audit.record(tx, ctx, {
        action: 'whatsapp.conversation_assigned',
        entityType: 'whatsapp_conversation',
        entityId: existing.id,
        tenantId: ctx.tenantId,
        metadata: { assigned: Boolean(dto.assignedMembershipId), eventType },
      });
      return updated;
    });
  }

  async addConversationNote(ctx: ClinicContext, conversationId: string, dto: AddConversationNoteDto) {
    return this.db.tenant(ctx, async (tx) => {
      const existing = await tx.whatsappConversation.findFirst({
        where: { id: conversationId, tenantId: ctx.tenantId },
        select: { id: true },
      });
      if (!existing) throw AppError.notFound('Conversation');
      const entry = await tx.conversationOwnershipHistory.create({
        data: {
          tenantId: ctx.tenantId,
          conversationId: existing.id,
          eventType: 'NOTE',
          actorMembershipId: ctx.membershipId,
          note: dto.note.trim().slice(0, 1000),
        },
      });
      await this.audit.record(tx, ctx, {
        action: 'whatsapp.conversation_note_added',
        entityType: 'whatsapp_conversation',
        entityId: existing.id,
        tenantId: ctx.tenantId,
      });
      return entry;
    });
  }

  async inspectConversationResume(ctx: ClinicContext, conversationId: string) {
    const now = new Date();
    return this.db.tenant(ctx, async (tx) => {
      const conv = await tx.whatsappConversation.findFirst({
        where: { id: conversationId, tenantId: ctx.tenantId },
        select: { id: true, state: true, workflowType: true, ownerType: true, expiresAt: true, lastInteractionAt: true, version: true, data: true },
      });
      if (!conv) throw AppError.notFound('Conversation');
      const expired = conv.expiresAt <= now;
      const resumable = !expired && isResumableState(conv.state);
      await this.audit.record(tx, ctx, {
        action: 'whatsapp.conversation_resumed',
        entityType: 'whatsapp_conversation',
        entityId: conv.id,
        tenantId: ctx.tenantId,
        metadata: { resumable, expired, workflowType: conv.workflowType },
      });
      const convData = (conv.data && typeof conv.data === 'object' ? conv.data : {}) as { branchName?: string; doctorName?: string; date?: string };
      return {
        id: conv.id,
        state: conv.state,
        workflowType: conv.workflowType,
        ownerType: conv.ownerType,
        expired,
        resumable,
        expiresAt: conv.expiresAt,
        lastInteractionAt: conv.lastInteractionAt,
        version: conv.version,
        context: {
          branchName: convData.branchName ?? null,
          doctorName: convData.doctorName ?? null,
          date: convData.date ?? null,
        },
      };
    });
  }

  async getPatientAppointmentContext(ctx: ClinicContext, patientId: string) {
    const now = new Date();
    return this.db.tenant(ctx, async (tx) => {
      const patient = await tx.patient.findFirst({
        where: { id: patientId, tenantId: ctx.tenantId, erasedAt: null },
        select: { id: true, fullName: true, familyRelationship: true, isVerified: true, phoneLast4: true },
      });
      if (!patient) throw AppError.notFound('Patient');
      const [upcoming, previous] = await Promise.all([
        tx.appointment.findMany({
          where: { tenantId: ctx.tenantId, patientId, endsAt: { gt: now }, status: { in: ['PENDING_APPROVAL', 'CONFIRMED', 'RESCHEDULE_REQUESTED'] } },
          orderBy: { startsAt: 'asc' },
          take: 20,
          select: {
            id: true,
            appointmentNumber: true,
            status: true,
            startsAt: true,
            endsAt: true,
            branch: { select: { name: true } },
            doctorProfile: { select: { specialization: true, membership: { select: { displayName: true } } } },
          },
        }),
        tx.appointment.findMany({
          where: {
            tenantId: ctx.tenantId,
            patientId,
            OR: [{ endsAt: { lte: now } }, { status: { in: ['COMPLETED', 'CANCELLED', 'REJECTED', 'NO_SHOW', 'EXPIRED'] } }],
          },
          orderBy: { startsAt: 'desc' },
          take: 20,
          select: {
            id: true,
            appointmentNumber: true,
            status: true,
            startsAt: true,
            endsAt: true,
            branch: { select: { name: true } },
            doctorProfile: { select: { specialization: true, membership: { select: { displayName: true } } } },
          },
        }),
      ]);
      return {
        patient,
        upcoming: upcoming.map((a) => ({
          id: a.id,
          appointmentNumber: a.appointmentNumber,
          status: a.status,
          startsAt: a.startsAt,
          endsAt: a.endsAt,
          branchName: a.branch.name,
          doctorName: a.doctorProfile.membership.displayName,
          specialization: a.doctorProfile.specialization,
        })),
        previous: previous.map((a) => ({
          id: a.id,
          appointmentNumber: a.appointmentNumber,
          status: a.status,
          startsAt: a.startsAt,
          endsAt: a.endsAt,
          branchName: a.branch.name,
          doctorName: a.doctorProfile.membership.displayName,
          specialization: a.doctorProfile.specialization,
        })),
      };
    });
  }

  async getClinicInfo(ctx: ClinicContext) {
    const now = new Date();
    return this.db.tenant(ctx, async (tx) => {
      const clinic = await tx.clinic.findUnique({
        where: { id: ctx.tenantId },
        select: { name: true, phone: true, timezone: true, addressLine: true, city: true, state: true, postalCode: true },
      });
      if (!clinic) throw AppError.notFound('Clinic');
      const branches = await loadActiveBranchesInfo(
        tx,
        ctx.tenantId,
        clinic.phone,
        [clinic.addressLine, clinic.city, clinic.state, clinic.postalCode],
        clinic.timezone,
        now,
        'en',
      );
      return {
        clinicName: clinic.name,
        phone: clinic.phone,
        timezone: clinic.timezone,
        branches,
      };
    });
  }

  async getDoctorInfo(ctx: ClinicContext, branchId?: string) {
    return this.db.tenant(ctx, async (tx) => {
      const doctors = await loadBranchDoctorsInfo(tx, ctx.tenantId, branchId ?? null, 'en');
      return { doctors };
    });
  }

  async sendTestMessage(ctx: ClinicContext, dto: SendWhatsappTestDto) {
    const cipher = await this.crypto.forTenant(ctx);
    const patient = await this.db.tenant(ctx, async (tx) => {
      const row = await tx.patient.findFirst({
        where: { id: dto.patientId, tenantId: ctx.tenantId, erasedAt: null },
        select: { id: true, phoneEncrypted: true },
      });
      if (!row) throw AppError.notFound('Patient');
      if (!row.phoneEncrypted) throw AppError.badRequest('PHONE_REQUIRED', 'This patient has no phone number on file.');
      const allowed = await isConsented(tx, ctx.tenantId, row.id, 'APPOINTMENT_MESSAGES');
      if (!allowed) {
        throw AppError.conflict('NO_MESSAGE_CONSENT', 'Patient has not granted APPOINTMENT_MESSAGES consent.');
      }
      return { id: row.id, phone: cipher.decrypt('patients.phone_encrypted', row.id, row.phoneEncrypted) };
    });

    return this.sendTemplate({
      tenantId: ctx.tenantId,
      patientId: patient.id,
      to: patient.phone,
      template: dto.template,
      variables: dto.variables ?? {},
      idempotencyKey: `manual:${dto.patientId}:${Date.now()}`,
    });
  }

  async sendTemplate(message: {
    tenantId: string;
    to: string;
    template: string;
    renderedText?: string;
    variables: Record<string, string>;
    idempotencyKey: string;
    patientId?: string;
    appointmentId?: string;
  }): Promise<{ providerMessageId: string }> {
    const scope = { tenantId: message.tenantId, userId: '' };
    const normalized = normalizeWhatsappPhone(message.to);
    if (!normalized) throw AppError.badRequest('INVALID_PHONE', 'Invalid recipient phone number.');

    const cipher = await this.crypto.forTenant(scope);

    if (this.activeProvider === 'openwa') {
      const phoneIndex = cipher.lookup('patients.phone_encrypted', normalized);
      const { accountId, sessionId } = await this.sessions.resolveSessionForSend(message.tenantId);
      const outboundBody = message.renderedText?.trim() || renderOpenWaFallbackText(message.template, message.variables);
      const preview = sanitizeMessagePreview(outboundBody, `Automated: ${message.template}`);
      const now = new Date();

      const { logId, conversationId } = await this.db.tenant(scope, async (tx) => {
        const suppressed = await tx.notificationSuppression.findUnique({
          where: { tenantId_channel_addressIndex: { tenantId: message.tenantId, channel: 'WHATSAPP', addressIndex: phoneIndex } },
          select: { reason: true },
        });
        if (suppressed) {
          throw AppError.conflict('NO_MESSAGE_CONSENT', `Recipient is suppressed (${suppressed.reason}).`);
        }
        if (message.patientId) {
          const consented = await isConsented(tx, message.tenantId, message.patientId, 'APPOINTMENT_MESSAGES');
          if (!consented) {
            await tx.whatsappMessage.create({
              data: {
                tenantId: message.tenantId,
                accountId,
                patientId: message.patientId,
                appointmentId: message.appointmentId,
                direction: 'OUTBOUND',
                messageType: 'TEXT',
                templateName: message.template,
                phoneIndex,
                phoneLast4: phoneLast4(normalized),
                summary: `Skipped message ${message.template}: no active consent`,
                status: 'SKIPPED_NO_CONSENT',
              },
            });
            throw AppError.conflict('NO_MESSAGE_CONSENT', 'Patient has not granted APPOINTMENT_MESSAGES consent.');
          }
        }
        const thread = await this.messageService.upsertConversationThread(tx, {
          tenantId: message.tenantId,
          accountId,
          patientId: message.patientId ?? null,
          phoneIndex,
          phone: normalized,
          cipher,
          direction: 'OUTBOUND',
          preview,
          incrementUnread: false,
          now,
        });
        const newLogId = randomUUID();
        const bodyEncrypted = cipher.encrypt('whatsapp_messages.body_encrypted', newLogId, outboundBody.slice(0, 4096));
        await tx.whatsappMessage.create({
          data: {
            id: newLogId,
            tenantId: message.tenantId,
            accountId,
            conversationId: thread.id,
            patientId: message.patientId,
            appointmentId: message.appointmentId,
            direction: 'OUTBOUND',
            messageType: message.renderedText ? 'TEXT' : 'TEMPLATE',
            templateName: message.template,
            phoneIndex,
            phoneLast4: phoneLast4(normalized),
            summary: `Automated: ${message.template}`.slice(0, 240),
            bodyEncrypted,
            isRead: true,
            status: 'QUEUED',
          },
        });
        return { logId: newLogId, conversationId: thread.id };
      });
      void conversationId;

      try {
        const sent = await this.openwaProvider.sendTemplateMessage({
          tenantId: message.tenantId,
          sessionId,
          to: normalized,
          template: message.template,
          renderedText: message.renderedText,
          variables: message.variables,
          idempotencyKey: message.idempotencyKey,
        });
        await this.db.tenant(scope, async (tx) => {
          await tx.whatsappMessage.update({
            where: { id: logId },
            data: { status: 'SENT', providerMessageId: sent.providerMessageId },
          });
          if (accountId) {
            await tx.whatsappAccount.update({
              where: { id: accountId },
              data: { lastMessageAt: new Date(), lastError: null },
            });
          }
        });
        return { providerMessageId: sent.providerMessageId };
      } catch (err) {
        const errorCode = (err as { errorCode?: string; code?: string }).errorCode
          ?? (err as { code?: string }).code
          ?? 'SEND_FAILED';
        const errorMessage = sanitizeWhatsappError((err as Error).message || 'OpenWA send failed');
        await this.db.tenant(scope, async (tx) => {
          await tx.whatsappMessage.update({
            where: { id: logId },
            data: { status: 'FAILED', errorCode, errorMessage },
          });
          if (accountId) {
            await tx.whatsappAccount.update({
              where: { id: accountId },
              data: { lastError: errorMessage },
            });
          }
        });
        throw err;
      }
    }

    const platformConfig = this.getPlatformEnvConfig();
    const preparedSend = await this.db.tenant(scope, async (tx) => {
      const account = await tx.whatsappAccount.findFirst({
        where: { tenantId: message.tenantId, status: 'CONNECTED' },
        select: { id: true, phoneNumberId: true, apiVersion: true, accessTokenEncrypted: true },
      });

      const phoneIndex = cipher.lookup('patients.phone_encrypted', normalized);
      const suppressed = await tx.notificationSuppression.findUnique({
        where: { tenantId_channel_addressIndex: { tenantId: message.tenantId, channel: 'WHATSAPP', addressIndex: phoneIndex } },
        select: { reason: true },
      });
      if (suppressed) {
        throw AppError.conflict('NO_MESSAGE_CONSENT', `Recipient is suppressed (${suppressed.reason}).`);
      }

      if (account?.accessTokenEncrypted) {
        if (message.patientId) {
          const consented = await isConsented(tx, message.tenantId, message.patientId, 'APPOINTMENT_MESSAGES');
          if (!consented) {
            await tx.whatsappMessage.create({
              data: {
                tenantId: message.tenantId,
                accountId: account.id,
                patientId: message.patientId,
                appointmentId: message.appointmentId,
                direction: 'OUTBOUND',
                messageType: 'TEMPLATE',
                templateName: message.template,
                phoneIndex,
                phoneLast4: phoneLast4(normalized),
                summary: `Skipped template ${message.template}: no active consent`,
                status: 'SKIPPED_NO_CONSENT',
              },
            });
            throw AppError.conflict('NO_MESSAGE_CONSENT', 'Patient has not granted APPOINTMENT_MESSAGES consent.');
          }
        }

        const logRow = await tx.whatsappMessage.create({
          data: {
            tenantId: message.tenantId,
            accountId: account.id,
            patientId: message.patientId,
            appointmentId: message.appointmentId,
            direction: 'OUTBOUND',
            messageType: 'TEMPLATE',
            templateName: message.template,
            phoneIndex,
            phoneLast4: phoneLast4(normalized),
            summary: `Template: ${message.template}`,
            status: 'QUEUED',
          },
          select: { id: true },
        });
        return {
          accountId: account.id,
          phoneNumberId: account.phoneNumberId,
          apiVersion: account.apiVersion,
          accessToken: cipher.decrypt('whatsapp_accounts.access_token_encrypted', account.id, account.accessTokenEncrypted),
          logId: logRow.id,
        };
      }

      if (platformConfig) {
        if (message.patientId) {
          const consented = await isConsented(tx, message.tenantId, message.patientId, 'APPOINTMENT_MESSAGES');
          if (!consented) {
            await tx.whatsappMessage.create({
              data: {
                tenantId: message.tenantId,
                accountId: null,
                patientId: message.patientId,
                appointmentId: message.appointmentId,
                direction: 'OUTBOUND',
                messageType: 'TEMPLATE',
                templateName: message.template,
                phoneIndex,
                phoneLast4: phoneLast4(normalized),
                summary: `Skipped template ${message.template}: no active consent`,
                status: 'SKIPPED_NO_CONSENT',
              },
            });
            throw AppError.conflict('NO_MESSAGE_CONSENT', 'Patient has not granted APPOINTMENT_MESSAGES consent.');
          }
        }
        const logRow = await tx.whatsappMessage.create({
          data: {
            tenantId: message.tenantId,
            accountId: null,
            patientId: message.patientId,
            appointmentId: message.appointmentId,
            direction: 'OUTBOUND',
            messageType: 'TEMPLATE',
            templateName: message.template,
            phoneIndex,
            phoneLast4: phoneLast4(normalized),
            summary: `Template: ${message.template}`,
            status: 'QUEUED',
          },
          select: { id: true },
        });
        return {
          accountId: null as string | null,
          phoneNumberId: platformConfig.phoneNumberId,
          apiVersion: platformConfig.apiVersion,
          accessToken: platformConfig.accessToken,
          logId: logRow.id as string | null,
        };
      }

      throw AppError.conflict('WHATSAPP_NOT_CONNECTED', 'WhatsApp Business Cloud API is not connected for this clinic.');
    });

    try {
      const result = await this.client.sendTemplate({
        apiVersion: preparedSend.apiVersion,
        phoneNumberId: preparedSend.phoneNumberId,
        accessToken: preparedSend.accessToken,
        to: normalized,
        template: message.template,
        variables: message.variables,
      });
      if (preparedSend.logId) {
        await this.db.tenant(scope, async (tx) => {
          await tx.whatsappMessage.update({
            where: { id: preparedSend.logId! },
            data: { status: 'SENT', providerMessageId: result.providerMessageId },
          });
          if (preparedSend.accountId) {
            await tx.whatsappAccount.update({
              where: { id: preparedSend.accountId },
              data: { lastMessageAt: new Date(), lastError: null },
            });
          }
        });
      }
      return result;
    } catch (err) {
      const errorCode = err instanceof WhatsappApiError ? err.errorCode : 'SEND_FAILED';
      const errorMessage = sanitizeWhatsappError((err as Error).message || 'WhatsApp send failed');
      if (preparedSend.logId) {
        await this.db.tenant(scope, async (tx) => {
          await tx.whatsappMessage.update({
            where: { id: preparedSend.logId! },
            data: { status: 'FAILED', errorCode, errorMessage },
          });
          if (preparedSend.accountId) {
            await tx.whatsappAccount.update({
              where: { id: preparedSend.accountId },
              data: { lastError: errorMessage },
            });
          }
        });
      }
      throw err;
    }
  }
}

/** Dispatches due WHATSAPP outbox rows one clinic at a time under restricted RLS scope. */
export async function runWhatsappWorkerTick(
  db: DbService,
  crypto: CryptoService,
  client: WhatsappClient,
  now = new Date(),
  config?: ConfigService<Env, true>,
): Promise<WhatsappWorkerResult> {
  const clinics = await db.platform('', (tx) => tx.clinic.findMany({ where: { status: 'ACTIVE' }, select: { id: true } }));
  const totals: WhatsappWorkerResult = { sent: 0, skippedNoConsent: 0, failed: 0, dead: 0 };

  for (const clinic of clinics) {
    try {
      const scope = { tenantId: clinic.id, userId: '' };
      const staleBefore = new Date(now.getTime() - STALE_LOCK_MS);
      const jobs = await db.tenant(scope, async (tx) => {
        const rows = await tx.$queryRaw<{
          id: string; template: string; payload: Prisma.JsonValue; dedupe_key: string; attempts: number; max_attempts: number;
        }[]>`
          UPDATE notification_jobs
          SET status = 'PROCESSING', locked_at = ${now}, updated_at = ${now}
          WHERE id IN (
            SELECT id FROM notification_jobs
            WHERE tenant_id = ${clinic.id}::uuid
              AND channel = 'WHATSAPP'
              AND (
                (status IN ('PENDING', 'FAILED') AND run_at <= ${now})
                OR (status = 'PROCESSING' AND locked_at < ${staleBefore})
              )
            ORDER BY run_at ASC, id ASC
            LIMIT ${BATCH}
            FOR UPDATE SKIP LOCKED
          )
          RETURNING id, template, payload, dedupe_key, attempts, max_attempts`;
        return rows;
      });
      if (jobs.length === 0) continue;

      const cipher = await crypto.forTenant(scope);
      const effectiveConfig = config ?? ({
        get: (key: string) => (key === 'WHATSAPP_GRAPH_BASE_URL' ? 'https://graph.facebook.com' : key === 'WHATSAPP_PROVIDER' ? 'none' : undefined),
      } as unknown as ConfigService<Env, true>);
      const noopAudit = { record: async () => undefined } as unknown as AuditService;
      const openwaClient = new OpenWaClient(effectiveConfig);
      const sessionService = new WhatsappSessionService(db, crypto, noopAudit, effectiveConfig, openwaClient);
      const openwaProvider = new OpenWaProvider(openwaClient, sessionService);
      const messageService = new WhatsappMessageService(db);
      const service = new WhatsappService(
        db,
        crypto,
        noopAudit,
        client,
        openwaClient,
        effectiveConfig,
        openwaProvider,
        sessionService,
        messageService,
      );

      for (const job of jobs) {
        const payload = (job.payload && typeof job.payload === 'object' ? job.payload : {}) as Record<string, string>;
        const patientId = payload.patientId;
        try {
          if (!patientId) {
            await db.tenant(scope, (tx) => tx.notificationJob.update({
              where: { id: job.id },
              data: { status: 'SKIPPED', lockedAt: null, lastError: 'Missing patientId for consent verification', processedAt: now },
            }));
            totals.skippedNoConsent += 1;
            continue;
          }
          let to = payload.to;
          if (!to) {
            const patient = await db.tenant(scope, async (tx) => {
              const p = await tx.patient.findFirst({
                where: { id: patientId, tenantId: clinic.id, erasedAt: null },
                select: { id: true, phoneEncrypted: true },
              });
              if (!p?.phoneEncrypted) return null;
              return { consented: await isConsented(tx, clinic.id, p.id, 'APPOINTMENT_MESSAGES'), phone: cipher.decrypt('patients.phone_encrypted', p.id, p.phoneEncrypted) };
            });
            if (!patient || !patient.consented) {
              await db.tenant(scope, (tx) => tx.notificationJob.update({
                where: { id: job.id },
                data: { status: 'SKIPPED', lockedAt: null, lastError: 'Patient missing phone or APPOINTMENT_MESSAGES consent', processedAt: now },
              }));
              totals.skippedNoConsent += 1;
              continue;
            }
            to = patient.phone;
          }
          const variables: Record<string, string> = {};
          for (const [k, v] of Object.entries(payload)) {
            if (k === 'patientId' || k === 'appointmentId' || k === 'to') continue;
            if (typeof v === 'string') variables[k] = v;
          }
          await service.sendTemplate({
            tenantId: clinic.id,
            patientId,
            appointmentId: payload.appointmentId,
            to,
            template: job.template,
            variables,
            idempotencyKey: job.dedupe_key,
          });
          await db.tenant(scope, (tx) => tx.notificationJob.update({
            where: { id: job.id },
            data: { status: 'SENT', lockedAt: null, lastError: null, processedAt: now },
          }));
          totals.sent += 1;
        } catch (err) {
          if ((err as { code?: string }).code === 'NO_MESSAGE_CONSENT') {
            await db.tenant(scope, (tx) => tx.notificationJob.update({
              where: { id: job.id },
              data: { status: 'SKIPPED', lockedAt: null, lastError: 'NO_MESSAGE_CONSENT', processedAt: now },
            }));
            totals.skippedNoConsent += 1;
            continue;
          }
          const attempts = job.attempts + 1;
          const dead = attempts >= job.max_attempts;
          const nextRunAt = new Date(now.getTime() + computeOutboxBackoffMs(attempts));
          const errorText = sanitizeWhatsappError((err as Error).message || 'Delivery failed');
          await db.tenant(scope, (tx) => tx.notificationJob.update({
            where: { id: job.id },
            data: {
              status: dead ? 'DEAD' : 'FAILED',
              attempts,
              lockedAt: null,
              lastError: errorText,
              ...(dead ? {} : { runAt: nextRunAt }),
            },
          }));
          if (dead) totals.dead += 1;
          else totals.failed += 1;
        }
      }
    } catch (err) {
      // Isolate per-clinic failures (e.g. KMS unavailability) so other clinics continue dispatching.
      void err;
    }
  }

  return totals;
}
