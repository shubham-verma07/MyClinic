import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppError } from '../../../../common/errors.js';
import type { Env } from '../../../../config/env.js';
import { CryptoService } from '../../../../crypto/crypto.service.js';
import type { TenantCipher } from '../../../../crypto/tenant-cipher.js';
import { DbService } from '../../../../database/db.service.js';
import type { BookingNotificationSync, BookingReply } from '../../whatsapp-booking.service.js';
import { COPY } from '../../whatsapp-copy.js';
import { WhatsappConversationService } from '../../services/whatsapp-conversation.service.js';
import { sanitizeMessagePreview, WhatsappMessageService } from '../../services/whatsapp-message.service.js';
import { classifyInboundCommand, phoneLast4, sanitizeWhatsappError } from '../../whatsapp.security.js';
import { OpenWaClient } from './openwa.client.js';
import { mapSessionToIntegrationStatus, parseOpenWaWebhook, toOpenWaChatId, verifyOpenWaSignature } from './openwa.mapper.js';
import { OpenWaProvider } from './openwa.provider.js';

interface LookedUpOpenWaSession {
  id: string | null;
  tenant_id: string;
  openwa_session_id: string;
  status: string;
}

@Injectable()
export class OpenWaWebhookService {
  private readonly logger = new Logger('OpenWaWebhookService');

  constructor(
    private readonly db: DbService,
    private readonly crypto: CryptoService,
    private readonly config: ConfigService<Env, true>,
    private readonly client: OpenWaClient,
    private readonly provider: OpenWaProvider,
    private readonly messages: WhatsappMessageService,
    private readonly conversations: WhatsappConversationService,
  ) {}

  async handleWebhook(params: {
    rawBody?: Buffer;
    signatureHeader?: string;
    payload: unknown;
  }): Promise<{ processedMessages: number; processedStatuses: number; processedSessions: number }> {
    if (this.config.get('WHATSAPP_PROVIDER', { infer: true }) !== 'openwa') {
      throw AppError.conflict('OPENWA_PROVIDER_INACTIVE', 'OpenWA webhook received while WHATSAPP_PROVIDER is not openwa.');
    }

    const envelope = params.payload && typeof params.payload === 'object'
      ? (params.payload as Record<string, unknown>)
      : {};
    const rawSessionId = typeof envelope.sessionId === 'string' ? envelope.sessionId.trim() : '';
    const eventName = typeof envelope.event === 'string' ? envelope.event : '';
    if (!rawSessionId || !eventName) {
      throw AppError.unauthorized('INVALID_WEBHOOK', 'Missing OpenWA event or sessionId.');
    }

    const account = await this.verifyAndResolveSession(rawSessionId, params.rawBody, params.signatureHeader);
    const scope = { tenantId: account.tenant_id, userId: '' };
    const now = new Date();

    if (account.id) {
      await this.db.tenant(scope, (tx) =>
        tx.whatsappAccount.update({
          where: { id: account.id! },
          data: { lastWebhookAt: now, lastWebhookError: null },
        }),
      ).catch(() => undefined);
    }

    if (eventName === 'test') {
      return { processedMessages: 0, processedStatuses: 0, processedSessions: 0 };
    }

    const resolvedPayload = await this.resolveLidSender(account.openwa_session_id, envelope);
    const parsed = parseOpenWaWebhook(resolvedPayload);
    let processedMessages = 0;
    let processedStatuses = 0;
    let processedSessions = 0;

    // 1. Session lifecycle events
    for (const sessionEvent of parsed.sessions) {
      if (!account.id) continue;
      const integrationStatus = mapSessionToIntegrationStatus(sessionEvent.status);
      await this.db.tenant(scope, (tx) =>
        tx.whatsappAccount.update({
          where: { id: account.id! },
          data: {
            status: integrationStatus,
            ...(sessionEvent.phone ? { displayPhone: sessionEvent.phone.slice(0, 20) } : {}),
            ...(sessionEvent.status === 'CONNECTED' ? { connectedAt: now, disconnectedAt: null, lastError: null } : {}),
            ...(sessionEvent.status === 'DISCONNECTED'
              ? { disconnectedAt: now, ...(sessionEvent.reason ? { lastError: sanitizeWhatsappError(sessionEvent.reason) } : {}) }
              : {}),
          },
        }),
      );
      processedSessions += 1;
    }

    // 2. Outbound delivery acknowledgements & failures (strictly monotonic)
    for (const status of parsed.statuses) {
      const updated = await this.db.tenant(scope, (tx) =>
        this.messages.applyMonotonicStatus(tx, {
          tenantId: account.tenant_id,
          provider: 'openwa',
          providerMessageId: status.providerMessageId,
          status: status.status,
          errorCode: status.errorCode,
          errorMessage: status.errorMessage,
          now,
        }),
      );
      if (updated) processedStatuses += 1;
    }

    // 3. Inbound patient messages (text and interactive replies)
    for (const msg of parsed.messages) {
      const cipher = await this.crypto.forTenant(scope);
      const phoneIndex = cipher.lookup('patients.phone_encrypted', msg.from);
      const command = classifyInboundCommand(msg.text);

      const inbound = await this.db.tenant(scope, async (tx) => {
        try {
          await tx.notificationWebhookEvent.create({
            data: {
              tenantId: account.tenant_id,
              channel: 'WHATSAPP',
              provider: 'openwa',
              externalEventId: `msg:${msg.providerMessageId}`,
              eventStatus: 'RECEIVED',
              processedAt: now,
            },
          });
        } catch (err) {
          if ((err as { code?: string }).code === 'P2002') return { duplicate: true as const };
          throw err;
        }

        const matchingPatients = await tx.patient.findMany({
          where: { tenantId: account.tenant_id, phoneIndex, erasedAt: null, isActive: true },
          select: { id: true, mergedIntoId: true, preferredLanguage: true },
        });
        const patient = matchingPatients.find((p) => !p.mergedIntoId) ?? matchingPatients[0] ?? null;

        const thread = await this.messages.upsertConversationThread(tx, {
          tenantId: account.tenant_id,
          accountId: account.id,
          patientId: patient?.id ?? null,
          phoneIndex,
          phone: msg.from,
          cipher,
          direction: 'INBOUND',
          preview: sanitizeMessagePreview(msg.text, `Command: ${command}`),
          incrementUnread: true,
          now,
        });

        const msgRowId = randomUUID();
        const bodyEncrypted = msg.text
          ? cipher.encrypt('whatsapp_messages.body_encrypted', msgRowId, msg.text.slice(0, 4096))
          : null;

        try {
          await tx.whatsappMessage.create({
            data: {
              id: msgRowId,
              tenantId: account.tenant_id,
              accountId: account.id,
              conversationId: thread.id,
              patientId: patient?.id ?? null,
              providerMessageId: msg.providerMessageId,
              direction: 'INBOUND',
              messageType: msg.type === 'interactive' ? 'INTERACTIVE' : 'TEXT',
              phoneIndex,
              phoneLast4: phoneLast4(msg.from),
              summary: `Command: ${command}`,
              bodyEncrypted,
              isRead: false,
              status: 'DELIVERED',
            },
          });
        } catch (err) {
          if ((err as { code?: string }).code === 'P2002') return { duplicate: true as const };
          throw err;
        }

        if (account.id) {
          await tx.whatsappAccount.update({
            where: { id: account.id },
            data: { lastMessageAt: now },
          });
        }

        if (command === 'STOP') {
          if (matchingPatients.length > 0) {
            await tx.consentRecord.createMany({
              data: matchingPatients.map((p) => ({
                tenantId: account.tenant_id,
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
              tenantId: account.tenant_id,
              channel: 'WHATSAPP',
              addressIndex: phoneIndex,
              addressLast4: phoneLast4(msg.from),
              reason: 'STOP',
              source: 'openwa_webhook',
            }],
            skipDuplicates: true,
          });
          await tx.whatsappConversation.updateMany({
            where: { tenantId: account.tenant_id, phoneIndex },
            data: { state: 'IDLE', data: {} },
          });
          const [clinic, convLang, waAccount] = await Promise.all([
            tx.clinic.findUnique({
              where: { id: account.tenant_id },
              select: { name: true },
            }),
            tx.whatsappConversation.findUnique({
              where: { id: thread.id },
              select: { language: true },
            }),
            account.id
              ? tx.whatsappAccount.findUnique({ where: { id: account.id }, select: { defaultLanguage: true } })
              : Promise.resolve(null),
          ]);
          const stopLang: 'en' | 'hi' = convLang?.language === 'hi'
            || patient?.preferredLanguage === 'hi'
            || (!convLang?.language && !patient?.preferredLanguage && waAccount?.defaultLanguage === 'hi')
            ? 'hi'
            : 'en';
          return {
            duplicate: false as const,
            conversationId: thread.id,
            automationPaused: thread.automationPaused,
            ownerType: thread.ownerType,
            stopReply: {
              reply: COPY.optOutConfirmed(stopLang, clinic?.name ?? 'our clinic'),
              patientId: patient?.id ?? null,
              summary: 'Opt-out confirmation (STOP)',
            },
          };
        }

        return {
          duplicate: false as const,
          conversationId: thread.id,
          automationPaused: thread.automationPaused,
          ownerType: thread.ownerType,
          stopReply: null,
        };
      });

      if (inbound.duplicate) continue;
      processedMessages += 1;

      if (inbound.stopReply) {
        this.scheduleReply(
          account,
          phoneIndex,
          msg.from,
          inbound.stopReply.patientId,
          inbound.stopReply.reply,
          inbound.stopReply.summary,
          cipher,
          inbound.conversationId,
        );
        continue;
      }

      if (inbound.automationPaused || inbound.ownerType === 'HUMAN') {
        continue;
      }

      try {
        const bookingReply = await this.conversations.handleInboundMessage({
          tenantId: account.tenant_id,
          accountId: account.id,
          fromPhone: msg.from,
          phoneIndex,
          text: msg.text,
          selectedOptionId: msg.selectedOptionId,
          providerMessageId: msg.providerMessageId,
        });
        if (bookingReply) {
          this.scheduleReply(
            account,
            phoneIndex,
            msg.from,
            bookingReply.patientId,
            bookingReply.reply,
            bookingReply.summary,
            cipher,
            inbound.conversationId,
            bookingReply.appointmentId,
            bookingReply,
          );
        }
      } catch (err) {
        this.logger.error(`OpenWA booking handler failed: ${sanitizeWhatsappError((err as Error).message || 'handler_error')}`);
      }
    }

    // 4. Legacy poll vote migration: never emits a poll — replies with fresh numbered menu.
    for (const vote of parsed.pollVotes ?? []) {
      const cipher = await this.crypto.forTenant(scope);
      const phoneIndex = cipher.lookup('patients.phone_encrypted', vote.from);
      const inbound = await this.db.tenant(scope, async (tx) => {
        try {
          await tx.notificationWebhookEvent.create({
            data: {
              tenantId: account.tenant_id,
              channel: 'WHATSAPP',
              provider: 'openwa',
              externalEventId: `pollvote:${vote.pollMessageId}:${vote.timestampMs}`.slice(0, 180),
              eventStatus: 'RECEIVED',
              processedAt: now,
            },
          });
        } catch (err) {
          if ((err as { code?: string }).code === 'P2002') return { duplicate: true as const };
          throw err;
        }
        const conv = await tx.whatsappConversation.findUnique({
          where: { tenantId_phoneIndex: { tenantId: account.tenant_id, phoneIndex } },
          select: { id: true, automationPaused: true, ownerType: true },
        });
        return {
          duplicate: false as const,
          conversationId: conv?.id ?? null,
          automationPaused: (conv?.automationPaused ?? false) || conv?.ownerType === 'HUMAN',
        };
      });
      if (inbound.duplicate || inbound.automationPaused) continue;
      processedMessages += 1;

      const reply = await this.conversations.handleLegacyPollVote({
        tenantId: account.tenant_id,
        accountId: account.id,
        fromPhone: vote.from,
        phoneIndex,
        pollMessageId: vote.pollMessageId,
        now,
      });
      if (reply) {
        this.scheduleReply(
          account,
          phoneIndex,
          vote.from,
          reply.patientId,
          reply.reply,
          reply.summary,
          cipher,
          inbound.conversationId ?? undefined,
          reply.appointmentId,
          reply,
        );
      }
    }

    return { processedMessages, processedStatuses, processedSessions };
  }

  private async resolveLidSender(sessionId: string, envelope: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (envelope.event !== 'message.received' && envelope.event !== 'poll.vote') return envelope;
    const data = envelope.data && typeof envelope.data === 'object'
      ? (envelope.data as Record<string, unknown>)
      : null;
    if (!data) return envelope;
    if (envelope.event === 'message.received') {
      if (data.fromMe || data.isGroup || data.isStatusBroadcast) return envelope;
      const rawSender = typeof data.from === 'string' ? data.from.trim()
        : typeof data.chatId === 'string' ? data.chatId.trim() : '';
      if (!rawSender.endsWith('@lid')) return envelope;
      try {
        const phoneDigits = await this.client.resolveContactPhone(sessionId, rawSender);
        const digitsOnly = phoneDigits?.replace(/\D/g, '') ?? '';
        if (!digitsOnly) return envelope;
        return { ...envelope, data: { ...data, from: `${digitsOnly}@c.us`, chatId: `${digitsOnly}@c.us` } };
      } catch (err) {
        this.logger.warn(`Failed to resolve OpenWA @lid sender: ${sanitizeWhatsappError((err as Error).message || 'resolve_error')}`);
        return envelope;
      }
    }
    const rawVoter = typeof data.voterId === 'string' ? data.voterId.trim()
      : typeof data.chatId === 'string' ? data.chatId.trim() : '';
    if (!rawVoter.endsWith('@lid')) return envelope;
    try {
      const phoneDigits = await this.client.resolveContactPhone(sessionId, rawVoter);
      const digitsOnly = phoneDigits?.replace(/\D/g, '') ?? '';
      if (!digitsOnly) return envelope;
      return { ...envelope, data: { ...data, voterId: `${digitsOnly}@c.us`, chatId: `${digitsOnly}@c.us` } };
    } catch (err) {
      this.logger.warn(`Failed to resolve OpenWA poll.vote @lid sender: ${sanitizeWhatsappError((err as Error).message || 'resolve_error')}`);
      return envelope;
    }
  }

  private async verifyAndResolveSession(
    sessionId: string,
    rawBody: Buffer | undefined,
    signatureHeader: string | undefined,
  ): Promise<LookedUpOpenWaSession> {
    const found = await this.db.auth((tx) => tx.$queryRaw<(Omit<LookedUpOpenWaSession, 'id'> & { id: string })[]>`
      SELECT id, tenant_id, openwa_session_id, status
      FROM app.lookup_openwa_session(${sessionId})`);

    const envSecret = this.config.get('OPENWA_WEBHOOK_SECRET', { infer: true })?.trim();

    if (found.length === 0) {
      const configuredSession = this.config.get('OPENWA_SESSION_ID', { infer: true })?.trim();
      if (!envSecret || (configuredSession && configuredSession !== sessionId)) {
        throw AppError.unauthorized('INVALID_WEBHOOK', 'Unknown OpenWA session ID.');
      }
      if (!verifyOpenWaSignature(rawBody, signatureHeader, envSecret)) {
        throw AppError.unauthorized('INVALID_SIGNATURE', 'Invalid OpenWA webhook signature.');
      }
      const tenantId = await this.resolveDefaultClinicId(this.config.get('OPENWA_DEFAULT_CLINIC_ID', { infer: true }));
      if (!tenantId) {
        throw AppError.unauthorized('INVALID_WEBHOOK', 'No ACTIVE clinic available to route OpenWA webhook.');
      }
      return { id: null, tenant_id: tenantId, openwa_session_id: sessionId, status: 'CONNECTED' };
    }

    const row = found[0];
    const scope = { tenantId: row.tenant_id, userId: '' };
    const cipher = await this.crypto.forTenant(scope);
    const secrets = await this.db.tenant(scope, (tx) => tx.whatsappAccount.findUnique({
      where: { id: row.id },
      select: { webhookSecretEncrypted: true },
    }));

    const clinicSecret = secrets?.webhookSecretEncrypted
      ? cipher.decrypt('whatsapp_accounts.webhook_secret_encrypted', row.id, secrets.webhookSecretEncrypted)
      : envSecret;

    if (!clinicSecret || !verifyOpenWaSignature(rawBody, signatureHeader, clinicSecret)) {
      await this.db.tenant(scope, (tx) =>
        tx.whatsappAccount.update({
          where: { id: row.id },
          data: { lastWebhookError: 'Webhook signature verification failed.' },
        }),
      ).catch(() => undefined);
      throw AppError.unauthorized('INVALID_SIGNATURE', 'Invalid OpenWA webhook signature.');
    }

    return row;
  }

  private scheduleReply(
    account: LookedUpOpenWaSession,
    phoneIndex: string,
    toPhone: string,
    patientId: string | null,
    body: string,
    summary: string,
    cipher: TenantCipher,
    conversationId?: string,
    appointmentId?: string,
    bookingReply?: BookingReply,
  ): void {
    const chatId = toOpenWaChatId(toPhone);
    if (!chatId || !this.client.isConfigured()) return;
    void this.sendAndLogReply(account, phoneIndex, toPhone, patientId, body, summary, cipher, conversationId, appointmentId, bookingReply);
  }

  /**
   * Dispatches replies through the provider abstraction (`sendInteractiveButtons`, `sendInteractiveList`,
   * or `sendTextMessage`). NEVER calls `sendPoll()` / `sendPollMessage()` for booking or menus.
   */
  private async sendAndLogReply(
    account: LookedUpOpenWaSession,
    phoneIndex: string,
    toPhone: string,
    patientId: string | null,
    body: string,
    summary: string,
    cipher: TenantCipher,
    conversationId?: string,
    appointmentId?: string,
    bookingReply?: BookingReply,
  ): Promise<void> {
    try {
      const interactive = bookingReply?.interactive;
      let sent: { providerMessageId: string; deliveredAs?: string };
      if (interactive && interactive.kind === 'buttons' && interactive.options.length > 0) {
        sent = await this.provider.sendInteractiveButtons({
          tenantId: account.tenant_id,
          sessionId: account.openwa_session_id,
          to: toPhone,
          header: interactive.header,
          body: interactive.body,
          footer: interactive.footer,
          buttons: interactive.options,
        });
      } else if (interactive && interactive.kind === 'list' && interactive.options.length > 0) {
        sent = await this.provider.sendInteractiveList({
          tenantId: account.tenant_id,
          sessionId: account.openwa_session_id,
          to: toPhone,
          header: interactive.header,
          body: interactive.body,
          footer: interactive.footer,
          buttonLabel: interactive.buttonLabel,
          options: interactive.options,
        });
      } else {
        sent = await this.provider.sendTextMessage({
          tenantId: account.tenant_id,
          sessionId: account.openwa_session_id,
          to: toPhone,
          body,
        });
      }

      await this.messages.logOutbound({
        tenantId: account.tenant_id,
        accountId: account.id,
        conversationId,
        patientId,
        appointmentId,
        providerMessageId: sent.providerMessageId,
        messageType: sent.deliveredAs === 'interactive_buttons' || sent.deliveredAs === 'interactive_list'
          ? 'INTERACTIVE'
          : 'TEXT',
        phoneIndex,
        toPhone,
        summary,
        body,
        cipher,
        status: 'SENT',
      });

      if (bookingReply?.notificationSync && patientId) {
        await this.recordDirectDelivery(
          account.tenant_id,
          patientId,
          toPhone,
          bookingReply.language,
          sent.providerMessageId,
          bookingReply.notificationSync,
        );
      }
    } catch (err) {
      const errorText = sanitizeWhatsappError((err as Error).message || 'send_failed');
      this.logger.warn(`OpenWA outbound reply failed: ${errorText}`);
      await this.messages.logOutbound({
        tenantId: account.tenant_id,
        accountId: account.id,
        conversationId,
        patientId,
        appointmentId,
        messageType: 'TEXT',
        phoneIndex,
        toPhone,
        summary,
        body,
        cipher,
        status: 'FAILED',
        errorCode: 'SEND_FAILED',
        errorMessage: errorText,
      }).catch(() => undefined);
    }
  }

  /**
   * Records a successful in-band self-service WhatsApp acknowledgement in `notification_deliveries`
   * with status `ACCEPTED` (never `DELIVERED` until webhook ACK) and the `statusLogId` idempotency key
   * so the outbox sweep tracks real delivery status without sending a duplicate WhatsApp message.
   */
  private async recordDirectDelivery(
    tenantId: string,
    patientId: string,
    toPhone: string,
    language: 'en' | 'hi',
    providerMessageId: string,
    sync: BookingNotificationSync,
  ): Promise<void> {
    if (!sync.statusLogId) return;
    const now = new Date();
    const last4 = phoneLast4(toPhone);
    const idempotencyKey = `wa-direct:${sync.appointmentId}:${sync.eventType}:${sync.statusLogId}`.slice(0, 180);
    await this.db.tenant({ tenantId, userId: '' }, (tx) =>
      tx.notificationDelivery.createMany({
        data: [{
          tenantId,
          appointmentId: sync.appointmentId,
          patientId,
          channel: 'WHATSAPP',
          eventType: sync.eventType,
          language,
          recipientType: 'PATIENT',
          recipientMasked: last4 ? `••••${last4}` : '••••',
          status: 'ACCEPTED',
          providerName: 'openwa',
          providerMessageId,
          attemptCount: 1,
          acceptedAt: now,
          scheduledFor: now,
          idempotencyKey,
          metadata: { statusLogId: sync.statusLogId, sentInBand: true },
        }],
        skipDuplicates: true,
      }),
    ).catch(() => undefined);
  }

  private async resolveDefaultClinicId(configuredId?: string): Promise<string | null> {
    if (configuredId) {
      const found = await this.db.platform('', (tx) =>
        tx.clinic.findFirst({ where: { id: configuredId, status: 'ACTIVE' }, select: { id: true } }),
      );
      if (found) return found.id;
    }
    const active = await this.db.platform('', (tx) =>
      tx.clinic.findMany({ where: { status: 'ACTIVE' }, orderBy: { createdAt: 'asc' }, take: 2, select: { id: true } }),
    );
    return active[0]?.id ?? null;
  }
}
