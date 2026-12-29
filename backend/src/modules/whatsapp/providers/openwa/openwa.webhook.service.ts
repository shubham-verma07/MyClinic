import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppError } from '../../../../common/errors.js';
import type { Env } from '../../../../config/env.js';
import { CryptoService } from '../../../../crypto/crypto.service.js';
import type { TenantCipher } from '../../../../crypto/tenant-cipher.js';
import { DbService } from '../../../../database/db.service.js';
import type { BookingReply } from '../../whatsapp-booking.service.js';
import { COPY } from '../../whatsapp-copy.js';
import { WhatsappConversationService } from '../../services/whatsapp-conversation.service.js';
import { sanitizeMessagePreview, WhatsappMessageService } from '../../services/whatsapp-message.service.js';
import { classifyInboundCommand, phoneLast4, sanitizeWhatsappError } from '../../whatsapp.security.js';
import { OpenWaClient } from './openwa.client.js';
import { mapSessionToIntegrationStatus, parseOpenWaWebhook, toOpenWaChatId, verifyOpenWaSignature } from './openwa.mapper.js';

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

    // 3. Inbound patient messages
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
          select: { id: true, mergedIntoId: true },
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
          const clinic = await tx.clinic.findUnique({
            where: { id: account.tenant_id },
            select: { name: true },
          });
          return {
            duplicate: false as const,
            conversationId: thread.id,
            automationPaused: thread.automationPaused,
            stopReply: {
              reply: COPY.optOutConfirmed('en', clinic?.name ?? 'our clinic'),
              patientId: patient?.id ?? null,
              summary: 'Opt-out confirmation (STOP)',
            },
          };
        }

        return {
          duplicate: false as const,
          conversationId: thread.id,
          automationPaused: thread.automationPaused,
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

      // Staff handover pauses automated bot replies while keeping inbound messages recorded & unread.
      if (inbound.automationPaused) {
        continue;
      }

      try {
        const bookingReply = await this.conversations.handleInboundMessage({
          tenantId: account.tenant_id,
          accountId: account.id,
          fromPhone: msg.from,
          phoneIndex,
          text: msg.text,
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

    // 4. Native interactive WhatsApp poll votes (`poll.vote`)
    for (const vote of parsed.pollVotes ?? []) {
      const cipher = await this.crypto.forTenant(scope);
      const phoneIndex = cipher.lookup('patients.phone_encrypted', vote.from);
      const selectedKey = vote.selectedOptions.join('|').slice(0, 120);

      const inbound = await this.db.tenant(scope, async (tx) => {
        try {
          await tx.notificationWebhookEvent.create({
            data: {
              tenantId: account.tenant_id,
              channel: 'WHATSAPP',
              provider: 'openwa',
              externalEventId: `pollvote:${vote.pollMessageId}:${vote.timestampMs}:${selectedKey}`.slice(0, 180),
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
          select: { id: true, mergedIntoId: true },
        });
        const patient = matchingPatients.find((p) => !p.mergedIntoId) ?? matchingPatients[0] ?? null;

        const thread = await this.messages.upsertConversationThread(tx, {
          tenantId: account.tenant_id,
          accountId: account.id,
          patientId: patient?.id ?? null,
          phoneIndex,
          phone: vote.from,
          cipher,
          direction: 'INBOUND',
          preview: sanitizeMessagePreview(vote.selectedOptions[0], 'Poll selection'),
          incrementUnread: true,
          now,
        });

        const msgRowId = randomUUID();
        const voteText = vote.selectedOptions.join(', ').slice(0, 500);
        await tx.whatsappMessage.create({
          data: {
            id: msgRowId,
            tenantId: account.tenant_id,
            accountId: account.id,
            conversationId: thread.id,
            patientId: patient?.id ?? null,
            providerMessageId: `vote:${vote.pollMessageId}:${vote.timestampMs}`.slice(0, 160),
            direction: 'INBOUND',
            messageType: 'INTERACTIVE',
            phoneIndex,
            phoneLast4: phoneLast4(vote.from),
            summary: `Selected: ${voteText}`.slice(0, 240),
            bodyEncrypted: cipher.encrypt('whatsapp_messages.body_encrypted', msgRowId, voteText),
            isRead: false,
            status: 'DELIVERED',
          },
        }).catch(() => undefined);

        return { duplicate: false as const, conversationId: thread.id, automationPaused: thread.automationPaused };
      });

      if (inbound.duplicate || inbound.automationPaused) continue;
      processedMessages += 1;

      try {
        const bookingReply = await this.conversations.handlePollVote({
          tenantId: account.tenant_id,
          accountId: account.id,
          fromPhone: vote.from,
          phoneIndex,
          pollMessageId: vote.pollMessageId,
          selectedOptions: vote.selectedOptions,
          now,
        });
        if (bookingReply) {
          this.scheduleReply(
            account,
            phoneIndex,
            vote.from,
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
        this.logger.error(`OpenWA poll vote handler failed: ${sanitizeWhatsappError((err as Error).message || 'poll_error')}`);
      }
    }

    return { processedMessages, processedStatuses, processedSessions };
  }

  /**
   * Modern WhatsApp delivers 1:1 inbound messages and poll votes with privacy `@lid` IDs. Resolve them to
   * phone digits through OpenWA's documented `/contacts/{contactId}/phone` endpoint so
   * encryption, blind indexing, consent matching, and replies keep using E.164 phone numbers.
   */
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
        if (!phoneDigits) {
          this.logger.warn('Received OpenWA message from an @lid sender with no resolvable phone number.');
          return envelope;
        }
        const digitsOnly = phoneDigits.replace(/\D/g, '');
        if (!digitsOnly) return envelope;
        return {
          ...envelope,
          data: { ...data, from: `${digitsOnly}@c.us`, chatId: `${digitsOnly}@c.us` },
        };
      } catch (err) {
        this.logger.warn(`Failed to resolve OpenWA @lid sender: ${sanitizeWhatsappError((err as Error).message || 'resolve_error')}`);
        return envelope;
      }
    }

    // poll.vote: resolve voterId / chatId @lid identifiers
    const rawVoter = typeof data.voterId === 'string' ? data.voterId.trim()
      : typeof data.chatId === 'string' ? data.chatId.trim() : '';
    if (!rawVoter.endsWith('@lid')) return envelope;
    try {
      const phoneDigits = await this.client.resolveContactPhone(sessionId, rawVoter);
      const digitsOnly = phoneDigits?.replace(/\D/g, '') ?? '';
      if (!digitsOnly) return envelope;
      return {
        ...envelope,
        data: { ...data, voterId: `${digitsOnly}@c.us`, chatId: `${digitsOnly}@c.us` },
      };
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
    conversationId: string,
    appointmentId?: string,
    bookingReply?: BookingReply,
  ): void {
    const chatId = toOpenWaChatId(toPhone);
    if (!chatId || !this.client.isConfigured()) return;
    void this.sendAndLogReply(account, phoneIndex, toPhone, chatId, patientId, body, summary, cipher, conversationId, appointmentId, bookingReply);
  }

  private async sendAndLogReply(
    account: LookedUpOpenWaSession,
    phoneIndex: string,
    toPhone: string,
    chatId: string,
    patientId: string | null,
    body: string,
    summary: string,
    cipher: TenantCipher,
    conversationId: string,
    appointmentId?: string,
    bookingReply?: BookingReply,
  ): Promise<void> {
    try {
      if (bookingReply?.poll && bookingReply.pollState && bookingReply.poll.options.length >= 2) {
        try {
          const pollSent = await this.client.sendPoll(account.openwa_session_id, {
            chatId,
            name: bookingReply.poll.name,
            options: bookingReply.poll.options.map((o) => o.label),
            allowMultipleAnswers: false,
          });
          await this.conversations.saveActivePoll({
            tenantId: account.tenant_id,
            phoneIndex,
            pollMessageId: pollSent.messageId,
            state: bookingReply.pollState,
            options: bookingReply.poll.options,
          });
          await this.messages.logOutbound({
            tenantId: account.tenant_id,
            accountId: account.id,
            conversationId,
            patientId,
            appointmentId,
            providerMessageId: pollSent.messageId,
            messageType: 'TEXT',
            phoneIndex,
            toPhone,
            summary,
            body: `${bookingReply.poll.name}\n${bookingReply.poll.options.map((o, i) => `${i + 1}. ${o.label}`).join('\n')}`,
            cipher,
            status: 'SENT',
          });
          return;
        } catch (pollErr) {
          this.logger.warn(`OpenWA sendPoll failed, falling back to text menu: ${sanitizeWhatsappError((pollErr as Error).message || 'poll_send_failed')}`);
        }
      }
      const sent = await this.client.sendText(account.openwa_session_id, chatId, body);
      await this.messages.logOutbound({
        tenantId: account.tenant_id,
        accountId: account.id,
        conversationId,
        patientId,
        appointmentId,
        providerMessageId: sent.messageId,
        messageType: 'TEXT',
        phoneIndex,
        toPhone,
        summary,
        body,
        cipher,
        status: 'SENT',
      });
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
