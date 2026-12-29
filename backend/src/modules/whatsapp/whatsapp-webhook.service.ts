import { Injectable, Logger } from '@nestjs/common';
import { AppError } from '../../common/errors.js';
import { CryptoService } from '../../crypto/crypto.service.js';
import { DbService } from '../../database/db.service.js';
import type { NotificationDeliveryStatus, WhatsappMessageStatus } from '../../generated/prisma/enums.js';
import { isConsented } from '../privacy/consent.js';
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
  id: string;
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
  ) {}

  async verifyChallenge(mode?: string, token?: string, challenge?: string): Promise<string> {
    if (mode !== 'subscribe' || !token || !challenge) {
      throw AppError.unauthorized('INVALID_WEBHOOK', 'Invalid WhatsApp webhook verification parameters.');
    }
    const tokenHash = hashVerifyToken(token);
    const matches = await this.db.auth((tx) => tx.$queryRaw<{ id: string; tenant_id: string }[]>`
      SELECT id, tenant_id FROM app.lookup_whatsapp_verify_token(${tokenHash}::char(64))`);
    if (matches.length === 0) {
      throw AppError.unauthorized('INVALID_WEBHOOK', 'Webhook verify token was not recognized.');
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

    // Verify signature for every referenced account BEFORE writing or reading tenant data.
    const verifiedAccounts = new Map<string, { account: LookedUpAccount; accessToken: string | null }>();
    for (const phoneNumberId of phoneNumberIds) {
      const found = await this.db.auth((tx) => tx.$queryRaw<LookedUpAccount[]>`
        SELECT id, tenant_id, waba_id, phone_number_id, status, api_version
        FROM app.lookup_whatsapp_account(${phoneNumberId})`);
      if (found.length === 0) {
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
      const ctx = verifiedAccounts.get(status.phoneNumberId);
      if (!ctx) continue;
      const scope = { tenantId: ctx.account.tenant_id, userId: '' };
      const now = new Date();
      await this.db.tenant(scope, async (tx) => {
        try {
          await tx.notificationWebhookEvent.create({
            data: {
              tenantId: ctx.account.tenant_id,
              channel: 'WHATSAPP',
              provider: 'whatsapp_cloud_api',
              externalEventId: `${status.providerMessageId}:${status.status}`,
              eventStatus: status.status,
              processedAt: now,
            },
          });
        } catch (err) {
          if ((err as { code?: string }).code === 'P2002') {
            return;
          }
          throw err;
        }
        const allowedWa: WhatsappMessageStatus[] =
          status.status === 'SENT' ? ['QUEUED', 'SENT']
            : status.status === 'DELIVERED' ? ['QUEUED', 'SENT', 'DELIVERED']
              : status.status === 'READ' ? ['QUEUED', 'SENT', 'DELIVERED', 'READ']
                : ['QUEUED', 'SENT', 'FAILED'];
        await tx.whatsappMessage.updateMany({
          where: { tenantId: ctx.account.tenant_id, providerMessageId: status.providerMessageId, status: { in: allowedWa } },
          data: {
            status: status.status,
            ...(status.errorCode ? { errorCode: status.errorCode } : {}),
            ...(status.errorMessage ? { errorMessage: status.errorMessage } : {}),
          },
        });
        const allowedDel: NotificationDeliveryStatus[] =
          status.status === 'SENT' ? ['QUEUED', 'ACCEPTED', 'SENT']
            : status.status === 'DELIVERED' ? ['QUEUED', 'ACCEPTED', 'SENT', 'DELIVERED']
              : status.status === 'READ' ? ['QUEUED', 'ACCEPTED', 'SENT', 'DELIVERED', 'READ']
                : ['QUEUED', 'ACCEPTED', 'SENT', 'FAILED'];
        await tx.notificationDelivery.updateMany({
          where: {
            tenantId: ctx.account.tenant_id,
            channel: 'WHATSAPP',
            providerMessageId: status.providerMessageId,
            status: { in: allowedDel },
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
      });
      processedStatuses += 1;
    }

    for (const msg of parsed.messages) {
      const ctx = verifiedAccounts.get(msg.phoneNumberId);
      if (!ctx) continue;
      const scope = { tenantId: ctx.account.tenant_id, userId: '' };
      const cipher = await this.crypto.forTenant(scope);
      const phoneIndex = cipher.lookup('patients.phone_encrypted', msg.from);
      const command = classifyInboundCommand(msg.text);

      const outcome = await this.db.tenant(scope, async (tx) => {
        const existing = await tx.whatsappMessage.findFirst({
          where: { tenantId: ctx.account.tenant_id, providerMessageId: msg.providerMessageId },
          select: { id: true },
        });
        if (existing) return null;

        const matchingPatients = await tx.patient.findMany({
          where: { tenantId: ctx.account.tenant_id, phoneIndex, erasedAt: null, isActive: true },
          select: { id: true, fullName: true },
        });
        const patient = matchingPatients[0] ?? null;
        const clinic = await tx.clinic.findUnique({
          where: { id: ctx.account.tenant_id },
          select: { name: true, timezone: true },
        });

        try {
          await tx.whatsappMessage.create({
            data: {
              tenantId: ctx.account.tenant_id,
              accountId: ctx.account.id,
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
          if ((err as { code?: string }).code === 'P2002') return null;
          throw err;
        }
        await tx.whatsappAccount.update({
          where: { id: ctx.account.id },
          data: { lastMessageAt: new Date() },
        });

        if (command === 'STOP') {
          if (matchingPatients.length > 0) {
            await tx.consentRecord.createMany({
              data: matchingPatients.map((p) => ({
                tenantId: ctx.account.tenant_id,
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
              tenantId: ctx.account.tenant_id,
              channel: 'WHATSAPP',
              addressIndex: phoneIndex,
              addressLast4: phoneLast4(msg.from),
              reason: 'STOP',
              source: 'whatsapp_webhook',
            }],
            skipDuplicates: true,
          });
          return {
            reply: `You have been opted out of appointment messages from ${clinic?.name ?? 'our clinic'}. You can contact the reception desk anytime.`,
            patientId: patient?.id ?? null,
          };
        }

        if (!patient) {
          return null;
        }
        const consented = await isConsented(tx, ctx.account.tenant_id, patient.id, 'APPOINTMENT_MESSAGES');
        if (!consented) return null;

        if (command === 'STATUS') {
          const upcoming = await tx.appointment.findMany({
            where: {
              tenantId: ctx.account.tenant_id,
              patientId: patient.id,
              startsAt: { gte: new Date() },
              status: { in: ['PENDING_APPROVAL', 'CONFIRMED', 'RESCHEDULE_REQUESTED'] },
            },
            orderBy: { startsAt: 'asc' },
            take: 3,
            select: {
              appointmentNumber: true,
              startsAt: true,
              status: true,
              doctorProfile: { select: { membership: { select: { displayName: true } } } },
            },
          });
          if (upcoming.length === 0) {
            return {
              reply: `You have no upcoming appointments at ${clinic?.name ?? 'the clinic'}. Reply HELP for options.`,
              patientId: patient.id,
            };
          }
          const tz = clinic?.timezone ?? 'Asia/Kolkata';
          const lines = upcoming.map((a) => {
            const when = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: tz }).format(a.startsAt);
            return `• ${a.appointmentNumber} — ${when} with ${a.doctorProfile.membership.displayName} (${a.status})`;
          });
          return {
            reply: `Upcoming appointments at ${clinic?.name ?? 'the clinic'}:\n${lines.join('\n')}\nReply STOP to opt out.`,
            patientId: patient.id,
          };
        }

        if (command === 'BOOK' || command === 'CANCEL' || command === 'HELP') {
          return {
            reply: `${clinic?.name ?? 'Clinic'} Desk:\n• Reply STATUS to view upcoming appointments\n• Reply STOP to opt out of WhatsApp messages\nTo book or cancel an appointment, please call the clinic reception desk.`,
            patientId: patient.id,
          };
        }

        return null;
      });

      if (outcome && ctx.accessToken && ctx.account.status === 'CONNECTED') {
        try {
          const sent = await this.client.sendText({
            apiVersion: ctx.account.api_version,
            phoneNumberId: ctx.account.phone_number_id,
            accessToken: ctx.accessToken,
            to: msg.from,
            body: outcome.reply,
          });
          await this.db.tenant(scope, (tx) => tx.whatsappMessage.create({
            data: {
              tenantId: ctx.account.tenant_id,
              accountId: ctx.account.id,
              patientId: outcome.patientId,
              providerMessageId: sent.providerMessageId,
              direction: 'OUTBOUND',
              messageType: 'TEXT',
              phoneIndex,
              phoneLast4: phoneLast4(msg.from),
              summary: `Auto-reply for ${command}`,
              status: 'SENT',
            },
          }));
        } catch (err) {
          // Do not fail webhook acknowledgement on auto-reply network errors.
          this.logger.warn(`WhatsApp auto-reply failed for ${command}: ${sanitizeWhatsappError((err as Error).message || 'send_failed')}`);
        }
      }
      processedMessages += 1;
    }

    return { processedMessages, processedStatuses };
  }
}
