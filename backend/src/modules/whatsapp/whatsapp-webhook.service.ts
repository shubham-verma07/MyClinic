import { timingSafeEqual } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppError } from '../../common/errors.js';
import type { Env } from '../../config/env.js';
import { CryptoService } from '../../crypto/crypto.service.js';
import { DbService } from '../../database/db.service.js';
import type { NotificationDeliveryStatus, WhatsappMessageStatus } from '../../generated/prisma/enums.js';
import { WhatsappBookingService } from './whatsapp-booking.service.js';
import { WhatsappClient } from './whatsapp.client.js';
import {
  classifyInboundCommand,
  hashVerifyToken,
  parseWhatsappWebhook,
  phoneLast4,
  sanitizeWhatsappError,
  verifyMetaSignature,
} from './whatsapp.security.js';

interface LookedUpAccount {
  id: string | null;
  tenant_id: string;
  waba_id: string;
  phone_number_id: string;
  status: string;
  api_version: string;
}

@Injectable()
export class WhatsappWebhookService {
  private readonly logger = new Logger('WhatsappWebhookService');

  constructor(
    private readonly db: DbService,
    private readonly crypto: CryptoService,
    private readonly client: WhatsappClient,
    private readonly config: ConfigService<Env, true>,
    private readonly booking: WhatsappBookingService,
  ) {}

  private getPlatformEnvConfig() {
    if (this.config.get('WHATSAPP_PROVIDER', { infer: true }) !== 'meta') return null;
    const phoneNumberId = this.config.get('WHATSAPP_PHONE_NUMBER_ID', { infer: true });
    const wabaId = this.config.get('WHATSAPP_BUSINESS_ACCOUNT_ID', { infer: true }) ?? '';
    const appSecret = this.config.get('WHATSAPP_APP_SECRET', { infer: true });
    const verifyToken = this.config.get('WHATSAPP_WEBHOOK_VERIFY_TOKEN', { infer: true });
    const accessToken = this.config.get('WHATSAPP_ACCESS_TOKEN', { infer: true }) ?? null;
    const apiVersion = this.config.get('WHATSAPP_API_VERSION', { infer: true }) || 'v25.0';
    const defaultClinicId = this.config.get('WHATSAPP_DEFAULT_CLINIC_ID', { infer: true });
    if (!phoneNumberId || !appSecret) return null;
    return { phoneNumberId, wabaId, appSecret, verifyToken, accessToken, apiVersion, defaultClinicId };
  }

  /**
   * Meta GET webhook verification challenge.
   * Returns HTTP 403 for missing parameters, invalid hub.mode, or unrecognized verify tokens.
   */
  async verifyChallenge(mode?: string, token?: string, challenge?: string): Promise<string> {
    if (this.config.get('WHATSAPP_PROVIDER', { infer: true }) === 'openwa') {
      throw AppError.conflict('META_PROVIDER_INACTIVE', 'Meta webhook verification is inactive while WHATSAPP_PROVIDER=openwa.');
    }
    if (mode !== 'subscribe' || !token || !challenge) {
      throw AppError.forbidden('INVALID_WEBHOOK', 'Invalid WhatsApp webhook verification parameters.');
    }
    const tokenHash = hashVerifyToken(token);
    const matches = await this.db.auth((tx) => tx.$queryRaw<{ id: string; tenant_id: string }[]>`
      SELECT id, tenant_id FROM app.lookup_whatsapp_verify_token(${tokenHash}::char(64))`);
    if (matches.length === 0) {
      const envVerifyToken = this.config.get('WHATSAPP_PROVIDER', { infer: true }) === 'meta'
        ? this.config.get('WHATSAPP_WEBHOOK_VERIFY_TOKEN', { infer: true })
        : undefined;
      if (envVerifyToken) {
        const expectedHash = Buffer.from(hashVerifyToken(envVerifyToken), 'hex');
        const actualHash = Buffer.from(tokenHash, 'hex');
        if (expectedHash.length === actualHash.length && timingSafeEqual(expectedHash, actualHash)) {
          return challenge;
        }
      }
      throw AppError.forbidden('INVALID_WEBHOOK', 'Webhook verify token was not recognized.');
    }
    const match = matches[0];
    await this.db.tenant({ tenantId: match.tenant_id, userId: '' }, (tx) => tx.whatsappAccount.update({
      where: { id: match.id },
      data: { webhookVerifiedAt: new Date() },
    }));
    return challenge;
  }

  async handleWebhook(params: {
    rawBody?: Buffer;
    signatureHeader?: string;
    payload: unknown;
  }): Promise<{ processedMessages: number; processedStatuses: number }> {
    if (this.config.get('WHATSAPP_PROVIDER', { infer: true }) === 'openwa') {
      throw AppError.conflict('META_PROVIDER_INACTIVE', 'Meta webhook receiver is inactive while WHATSAPP_PROVIDER=openwa.');
    }
    const parsed = parseWhatsappWebhook(params.payload);
    const phoneNumberIds = new Set([
      ...parsed.messages.map((m) => m.phoneNumberId),
      ...parsed.statuses.map((s) => s.phoneNumberId),
    ]);

    if (phoneNumberIds.size === 0) {
      return { processedMessages: 0, processedStatuses: 0 };
    }

    let processedMessages = 0;
    let processedStatuses = 0;

    // Verify X-Hub-Signature-256 for every referenced account BEFORE reading or writing tenant data.
    const platformConfig = this.getPlatformEnvConfig();
    const verifiedAccounts = new Map<string, { account: LookedUpAccount; accessToken: string | null }>();
    for (const phoneNumberId of phoneNumberIds) {
      const found = await this.db.auth((tx) => tx.$queryRaw<(Omit<LookedUpAccount, 'id'> & { id: string })[]>`
        SELECT id, tenant_id, waba_id, phone_number_id, status, api_version
        FROM app.lookup_whatsapp_account(${phoneNumberId})`);
      if (found.length === 0) {
        if (platformConfig && phoneNumberId === platformConfig.phoneNumberId) {
          if (!verifyMetaSignature(params.rawBody, params.signatureHeader, platformConfig.appSecret)) {
            throw AppError.unauthorized('INVALID_SIGNATURE', 'Invalid Meta webhook signature.');
          }
          const tenantId = await this.resolveDefaultClinicId(platformConfig.defaultClinicId);
          if (!tenantId) {
            this.logger.warn('Received valid platform WhatsApp webhook but no ACTIVE clinic exists to route it.');
            continue;
          }
          verifiedAccounts.set(phoneNumberId, {
            account: {
              id: null,
              tenant_id: tenantId,
              waba_id: platformConfig.wabaId,
              phone_number_id: platformConfig.phoneNumberId,
              status: 'CONNECTED',
              api_version: platformConfig.apiVersion,
            },
            accessToken: platformConfig.accessToken,
          });
          continue;
        }
        throw AppError.unauthorized('INVALID_WEBHOOK', 'Unknown WhatsApp phone number ID.');
      }
      const account = found[0];
      const scope = { tenantId: account.tenant_id, userId: '' };
      const cipher = await this.crypto.forTenant(scope);
      const secrets = await this.db.tenant(scope, (tx) => tx.whatsappAccount.findUnique({
        where: { id: account.id },
        select: { appSecretEncrypted: true, accessTokenEncrypted: true },
      }));
      if (!secrets?.appSecretEncrypted) {
        throw AppError.unauthorized('INVALID_WEBHOOK', 'Clinic WhatsApp app secret is not configured.');
      }
      const appSecret = cipher.decrypt('whatsapp_accounts.app_secret_encrypted', account.id, secrets.appSecretEncrypted);
      if (!verifyMetaSignature(params.rawBody, params.signatureHeader, appSecret)) {
        throw AppError.unauthorized('INVALID_SIGNATURE', 'Invalid Meta webhook signature.');
      }
      verifiedAccounts.set(phoneNumberId, {
        account,
        accessToken: secrets.accessTokenEncrypted
          ? cipher.decrypt('whatsapp_accounts.access_token_encrypted', account.id, secrets.accessTokenEncrypted)
          : null,
      });
    }

    for (const status of parsed.statuses) {
      const verifiedAccount = verifiedAccounts.get(status.phoneNumberId);
      if (!verifiedAccount) continue;
      const scope = { tenantId: verifiedAccount.account.tenant_id, userId: '' };
      const now = new Date();
      const recorded = await this.db.tenant(scope, async (tx) => {
        try {
          await tx.notificationWebhookEvent.create({
            data: {
              tenantId: verifiedAccount.account.tenant_id,
              channel: 'WHATSAPP',
              provider: 'whatsapp_cloud_api',
              externalEventId: `status:${status.providerMessageId}:${status.status}`,
              eventStatus: status.status,
              processedAt: now,
            },
          });
        } catch (err) {
          if ((err as { code?: string }).code === 'P2002') {
            return false;
          }
          throw err;
        }
        const allowedWhatsappStatuses: WhatsappMessageStatus[] =
          status.status === 'SENT' ? ['QUEUED', 'SENT']
            : status.status === 'DELIVERED' ? ['QUEUED', 'SENT', 'DELIVERED']
              : status.status === 'READ' ? ['QUEUED', 'SENT', 'DELIVERED', 'READ']
                : ['QUEUED', 'SENT', 'FAILED'];
        await tx.whatsappMessage.updateMany({
          where: {
            tenantId: verifiedAccount.account.tenant_id,
            providerMessageId: status.providerMessageId,
            status: { in: allowedWhatsappStatuses },
          },
          data: {
            status: status.status,
            ...(status.errorCode ? { errorCode: status.errorCode } : {}),
            ...(status.errorMessage ? { errorMessage: status.errorMessage } : {}),
          },
        });
        const allowedDeliveryStatuses: NotificationDeliveryStatus[] =
          status.status === 'SENT' ? ['QUEUED', 'ACCEPTED', 'SENT']
            : status.status === 'DELIVERED' ? ['QUEUED', 'ACCEPTED', 'SENT', 'DELIVERED']
              : status.status === 'READ' ? ['QUEUED', 'ACCEPTED', 'SENT', 'DELIVERED', 'READ']
                : ['QUEUED', 'ACCEPTED', 'SENT', 'FAILED'];
        await tx.notificationDelivery.updateMany({
          where: {
            tenantId: verifiedAccount.account.tenant_id,
            channel: 'WHATSAPP',
            providerMessageId: status.providerMessageId,
            status: { in: allowedDeliveryStatuses },
          },
          data: {
            status: status.status,
            ...(status.status === 'SENT' ? { sentAt: now } : {}),
            ...(status.status === 'DELIVERED' ? { deliveredAt: now } : {}),
            ...(status.status === 'READ' ? { readAt: now } : {}),
            ...(status.errorCode ? { failureCode: status.errorCode } : {}),
            ...(status.errorMessage ? { failureReason: status.errorMessage } : {}),
          },
        });
        return true;
      });
      if (recorded) processedStatuses += 1;
    }

    for (const msg of parsed.messages) {
      const verifiedAccount = verifiedAccounts.get(msg.phoneNumberId);
      if (!verifiedAccount) continue;
      const scope = { tenantId: verifiedAccount.account.tenant_id, userId: '' };
      const cipher = await this.crypto.forTenant(scope);
      const phoneIndex = cipher.lookup('patients.phone_encrypted', msg.from);
      const command = classifyInboundCommand(msg.text);

      // Persist & deduplicate inbound webhook event immediately.
      const inbound = await this.db.tenant(scope, async (tx) => {
        try {
          await tx.notificationWebhookEvent.create({
            data: {
              tenantId: verifiedAccount.account.tenant_id,
              channel: 'WHATSAPP',
              provider: 'whatsapp_cloud_api',
              externalEventId: `msg:${msg.providerMessageId}`,
              eventStatus: 'RECEIVED',
              processedAt: new Date(),
            },
          });
        } catch (err) {
          if ((err as { code?: string }).code === 'P2002') return { duplicate: true as const };
          throw err;
        }

        const matchingPatients = await tx.patient.findMany({
          where: { tenantId: verifiedAccount.account.tenant_id, phoneIndex, erasedAt: null, isActive: true },
          select: { id: true, mergedIntoId: true },
        });
        // Prefer an unmerged record for message/booking linkage, while STOP withdraws across all matches.
        const patient = matchingPatients.find((p) => !p.mergedIntoId) ?? matchingPatients[0] ?? null;

        try {
          await tx.whatsappMessage.create({
            data: {
              tenantId: verifiedAccount.account.tenant_id,
              accountId: verifiedAccount.account.id,
              patientId: patient?.id ?? null,
              providerMessageId: msg.providerMessageId,
              direction: 'INBOUND',
              messageType: msg.type === 'interactive' ? 'INTERACTIVE' : 'TEXT',
              phoneIndex,
              phoneLast4: phoneLast4(msg.from),
              summary: `Command: ${command}`,
              status: 'DELIVERED',
            },
          });
        } catch (err) {
          if ((err as { code?: string }).code === 'P2002') return { duplicate: true as const };
          throw err;
        }

        if (verifiedAccount.account.id) {
          await tx.whatsappAccount.update({
            where: { id: verifiedAccount.account.id },
            data: { lastMessageAt: new Date() },
          });
        }

        // STOP executes synchronously for immediate DPDP opt-out compliance.
        if (command === 'STOP') {
          if (matchingPatients.length > 0) {
            await tx.consentRecord.createMany({
              data: matchingPatients.map((p) => ({
                tenantId: verifiedAccount.account.tenant_id,
                patientId: p.id,
                purpose: 'APPOINTMENT_MESSAGES' as const,
                action: 'WITHDRAWN' as const,
                method: 'WHATSAPP' as const,
                givenBy: 'PATIENT' as const,
              })),
            });
          }
          await tx.notificationSuppression.createMany({
            data: [{
              tenantId: verifiedAccount.account.tenant_id,
              channel: 'WHATSAPP',
              addressIndex: phoneIndex,
              addressLast4: phoneLast4(msg.from),
              reason: 'STOP',
              source: 'whatsapp_webhook',
            }],
            skipDuplicates: true,
          });
          await tx.whatsappConversation.updateMany({
            where: { tenantId: verifiedAccount.account.tenant_id, phoneIndex },
            data: { state: 'IDLE', data: {} },
          });
          const clinic = await tx.clinic.findUnique({
            where: { id: verifiedAccount.account.tenant_id },
            select: { name: true },
          });
          return {
            duplicate: false as const,
            stopReply: {
              reply: `You have been opted out of appointment messages from ${clinic?.name ?? 'our clinic'}. Reply START anytime to opt back in.`,
              patientId: patient?.id ?? null,
              summary: 'Opt-out confirmation (STOP)',
            },
          };
        }

        const conv = await tx.whatsappConversation.findUnique({
          where: { tenantId_phoneIndex: { tenantId: verifiedAccount.account.tenant_id, phoneIndex } },
          select: { automationPaused: true, ownerType: true },
        });
        return {
          duplicate: false as const,
          suppressBot: Boolean(conv?.automationPaused || conv?.ownerType === 'HUMAN'),
          stopReply: null,
        };
      });

      if (inbound.duplicate) continue;
      processedMessages += 1;

      if (inbound.stopReply) {
        this.scheduleReply(
          verifiedAccount,
          phoneIndex,
          msg.from,
          inbound.stopReply.patientId,
          inbound.stopReply.reply,
          inbound.stopReply.summary,
        );
        continue;
      }

      if (inbound.suppressBot) continue;

      // Run DB-backed appointment booking state machine without blocking on Meta outbound HTTP.
      try {
        const bookingReply = await this.booking.handleInboundMessage({
          tenantId: verifiedAccount.account.tenant_id,
          accountId: verifiedAccount.account.id,
          fromPhone: msg.from,
          phoneIndex,
          text: msg.text,
          selectedOptionId: msg.selectedOptionId ?? undefined,
          providerMessageId: msg.providerMessageId,
        });
        if (bookingReply) {
          this.scheduleReply(
            verifiedAccount,
            phoneIndex,
            msg.from,
            bookingReply.patientId,
            bookingReply.reply,
            bookingReply.summary,
            bookingReply.appointmentId,
            bookingReply,
          );
        }
      } catch (err) {
        this.logger.error(`WhatsApp booking handler failed: ${sanitizeWhatsappError((err as Error).message || 'handler_error')}`);
      }
    }

    return { processedMessages, processedStatuses };
  }

  private scheduleReply(
    ctx: { account: LookedUpAccount; accessToken: string | null },
    phoneIndex: string,
    toPhone: string,
    patientId: string | null,
    body: string,
    summary: string,
    appointmentId?: string,
    bookingReply?: Awaited<ReturnType<WhatsappBookingService['handleInboundMessage']>>,
  ): void {
    if (!ctx.accessToken || ctx.account.status !== 'CONNECTED') return;
    void this.sendAndLogReply(ctx, phoneIndex, toPhone, patientId, body, summary, appointmentId, bookingReply ?? undefined);
  }

  private async sendAndLogReply(
    ctx: { account: LookedUpAccount; accessToken: string | null },
    phoneIndex: string,
    toPhone: string,
    patientId: string | null,
    body: string,
    summary: string,
    appointmentId?: string,
    bookingReply?: NonNullable<Awaited<ReturnType<WhatsappBookingService['handleInboundMessage']>>>,
  ): Promise<void> {
    if (!ctx.accessToken) return;
    const scope = { tenantId: ctx.account.tenant_id, userId: '' };
    try {
      const interactive = bookingReply?.interactive;
      const sent = interactive?.kind === 'buttons' && interactive.options.length > 0 && interactive.options.length <= 3
        ? await this.client.sendInteractiveButtons({
            apiVersion: ctx.account.api_version,
            phoneNumberId: ctx.account.phone_number_id,
            accessToken: ctx.accessToken,
            to: toPhone,
            header: interactive.header,
            body: interactive.body,
            footer: interactive.footer,
            buttons: interactive.options.map((o) => ({ id: o.id, title: o.title })),
          })
        : interactive?.kind === 'list' && interactive.options.length > 0
          ? await this.client.sendInteractiveList({
              apiVersion: ctx.account.api_version,
              phoneNumberId: ctx.account.phone_number_id,
              accessToken: ctx.accessToken,
              to: toPhone,
              header: interactive.header,
              body: interactive.body,
              footer: interactive.footer,
              buttonLabel: interactive.buttonLabel,
              options: interactive.options.slice(0, 10).map((o) => ({ id: o.id, title: o.title, description: o.description })),
            })
          : await this.client.sendText({
              apiVersion: ctx.account.api_version,
              phoneNumberId: ctx.account.phone_number_id,
              accessToken: ctx.accessToken,
              to: toPhone,
              body,
            });
      await this.db.tenant(scope, (tx) => tx.whatsappMessage.create({
        data: {
          tenantId: ctx.account.tenant_id,
          accountId: ctx.account.id,
          patientId,
          appointmentId: appointmentId ?? null,
          providerMessageId: sent.providerMessageId,
          direction: 'OUTBOUND',
          messageType: interactive ? 'INTERACTIVE' : 'TEXT',
          phoneIndex,
          phoneLast4: phoneLast4(toPhone),
          summary: summary.slice(0, 240),
          status: 'SENT',
        },
      }));
    } catch (err) {
      const errorText = sanitizeWhatsappError((err as Error).message || 'send_failed');
      this.logger.warn(`WhatsApp outbound reply failed: ${errorText}`);
      await this.db.tenant(scope, (tx) => tx.whatsappMessage.create({
        data: {
          tenantId: ctx.account.tenant_id,
          accountId: ctx.account.id,
          patientId,
          appointmentId: appointmentId ?? null,
          direction: 'OUTBOUND',
          messageType: 'TEXT',
          phoneIndex,
          phoneLast4: phoneLast4(toPhone),
          summary: summary.slice(0, 240),
          status: 'FAILED',
          errorCode: 'SEND_FAILED',
          errorMessage: errorText,
        },
      })).catch(() => {});
    }
  }

  private async resolveDefaultClinicId(configuredId?: string): Promise<string | null> {
    if (configuredId) {
      const found = await this.db.platform('', (tx) =>
        tx.clinic.findFirst({ where: { id: configuredId, status: 'ACTIVE' }, select: { id: true } }),
      );
      if (found) return found.id;
      this.logger.warn('WHATSAPP_DEFAULT_CLINIC_ID is not an ACTIVE clinic; falling back to first active clinic.');
    }
    const active = await this.db.platform('', (tx) =>
      tx.clinic.findMany({ where: { status: 'ACTIVE' }, orderBy: { createdAt: 'asc' }, take: 2, select: { id: true } }),
    );
    if (active.length === 0) return null;
    if (active.length > 1) {
      this.logger.warn('Multiple ACTIVE clinics exist without WHATSAPP_DEFAULT_CLINIC_ID; routing platform webhook to earliest active clinic.');
    }
    return active[0].id;
  }
}
