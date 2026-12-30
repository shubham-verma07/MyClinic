import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { TenantCipher } from '../../../crypto/tenant-cipher.js';
import { DbService, type Tx } from '../../../database/db.service.js';
import type { NotificationDeliveryStatus, WhatsappMessageStatus } from '../../../generated/prisma/enums.js';
import { phoneLast4, sanitizeWhatsappError } from '../whatsapp.security.js';

const CONVERSATION_TTL_MS = 15 * 60_000;

export function sanitizeMessagePreview(text: string | null | undefined, fallback: string): string {
  const source = (text ?? '').replace(/\s+/g, ' ').trim();
  const safe = source ? sanitizeWhatsappError(source) : fallback;
  return safe.slice(0, 160);
}

@Injectable()
export class WhatsappMessageService {
  constructor(private readonly db: DbService) {}

  /** Ensures a conversation thread exists and updates its inbox metadata without leaking plaintext phone numbers. */
  async upsertConversationThread(
    tx: Tx,
    params: {
      tenantId: string;
      accountId: string | null;
      patientId: string | null;
      phoneIndex: string;
      phone: string;
      cipher: TenantCipher;
      direction: 'INBOUND' | 'OUTBOUND';
      preview: string;
      incrementUnread?: boolean;
      now?: Date;
    },
  ): Promise<{ id: string; automationPaused: boolean; ownerType: string; status: string }> {
    const now = params.now ?? new Date();
    const existing = await tx.whatsappConversation.findUnique({
      where: { tenantId_phoneIndex: { tenantId: params.tenantId, phoneIndex: params.phoneIndex } },
      select: { id: true, status: true, automationPaused: true, patientId: true, phoneEncrypted: true },
    });
    const last4 = phoneLast4(params.phone);
    const preview = params.preview.slice(0, 160);
    if (existing) {
      const updated = await tx.whatsappConversation.update({
        where: { id: existing.id },
        data: {
          accountId: params.accountId ?? undefined,
          patientId: params.patientId ?? existing.patientId,
          phoneLast4: last4,
          ...(!existing.phoneEncrypted
            ? { phoneEncrypted: params.cipher.encrypt('whatsapp_conversations.phone_encrypted', existing.id, params.phone) }
            : {}),
          ...(params.direction === 'INBOUND' && existing.status === 'CLOSED' ? { status: 'OPEN' } : {}),
          ...(params.incrementUnread ? { unreadCount: { increment: 1 } } : {}),
          lastMessageAt: now,
          lastMessageDirection: params.direction,
          lastMessagePreview: preview,
        },
        select: { id: true, automationPaused: true, ownerType: true, status: true },
      });
      return updated;
    }
    const newId = randomUUID();
    return tx.whatsappConversation.create({
      data: {
        id: newId,
        tenantId: params.tenantId,
        accountId: params.accountId,
        patientId: params.patientId,
        phoneIndex: params.phoneIndex,
        phoneEncrypted: params.cipher.encrypt('whatsapp_conversations.phone_encrypted', newId, params.phone),
        phoneLast4: last4,
        state: 'IDLE',
        status: 'OPEN',
        automationPaused: false,
        unreadCount: params.incrementUnread ? 1 : 0,
        lastMessageAt: now,
        lastMessageDirection: params.direction,
        lastMessagePreview: preview,
        data: {},
        expiresAt: new Date(now.getTime() + CONVERSATION_TTL_MS),
      },
      select: { id: true, automationPaused: true, ownerType: true, status: true },
    });
  }

  /** Applies strictly monotonic delivery status updates to both ledgers inside an existing transaction. */
  async applyMonotonicStatus(
    tx: Tx,
    params: {
      tenantId: string;
      provider: string;
      providerMessageId: string;
      status: 'SENT' | 'DELIVERED' | 'READ' | 'FAILED';
      errorCode?: string | null;
      errorMessage?: string | null;
      now?: Date;
    },
  ): Promise<boolean> {
    const now = params.now ?? new Date();
    try {
      await tx.notificationWebhookEvent.create({
        data: {
          tenantId: params.tenantId,
          channel: 'WHATSAPP',
          provider: params.provider,
          externalEventId: `status:${params.providerMessageId}:${params.status}`,
          eventStatus: params.status,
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
      params.status === 'SENT' ? ['QUEUED', 'SENT']
        : params.status === 'DELIVERED' ? ['QUEUED', 'SENT', 'DELIVERED']
          : params.status === 'READ' ? ['QUEUED', 'SENT', 'DELIVERED', 'READ']
            : ['QUEUED', 'SENT', 'FAILED'];

    await tx.whatsappMessage.updateMany({
      where: {
        tenantId: params.tenantId,
        providerMessageId: params.providerMessageId,
        status: { in: allowedWhatsappStatuses },
      },
      data: {
        status: params.status,
        ...(params.errorCode ? { errorCode: params.errorCode } : {}),
        ...(params.errorMessage ? { errorMessage: sanitizeWhatsappError(params.errorMessage) } : {}),
      },
    });

    const allowedDeliveryStatuses: NotificationDeliveryStatus[] =
      params.status === 'SENT' ? ['QUEUED', 'ACCEPTED', 'SENT']
        : params.status === 'DELIVERED' ? ['QUEUED', 'ACCEPTED', 'SENT', 'DELIVERED']
          : params.status === 'READ' ? ['QUEUED', 'ACCEPTED', 'SENT', 'DELIVERED', 'READ']
            : ['QUEUED', 'ACCEPTED', 'SENT', 'FAILED'];

    await tx.notificationDelivery.updateMany({
      where: {
        tenantId: params.tenantId,
        channel: 'WHATSAPP',
        providerMessageId: params.providerMessageId,
        status: { in: allowedDeliveryStatuses },
      },
      data: {
        status: params.status,
        ...(params.status === 'SENT' ? { sentAt: now } : {}),
        ...(params.status === 'DELIVERED' ? { deliveredAt: now } : {}),
        ...(params.status === 'READ' ? { readAt: now } : {}),
        ...(params.errorCode ? { failureCode: params.errorCode } : {}),
        ...(params.errorMessage ? { failureReason: sanitizeWhatsappError(params.errorMessage) } : {}),
      },
    });

    return true;
  }

  async logOutbound(params: {
    tenantId: string;
    accountId: string | null;
    conversationId?: string | null;
    patientId: string | null;
    appointmentId?: string;
    senderMembershipId?: string | null;
    providerMessageId?: string;
    messageType: 'TEXT' | 'TEMPLATE' | 'INTERACTIVE';
    templateName?: string;
    phoneIndex: string;
    toPhone: string;
    summary: string;
    body?: string | null;
    cipher?: TenantCipher;
    status: 'SENT' | 'FAILED';
    errorCode?: string;
    errorMessage?: string;
  }): Promise<string> {
    const id = randomUUID();
    const bodyEncrypted = params.body && params.cipher
      ? params.cipher.encrypt('whatsapp_messages.body_encrypted', id, params.body.slice(0, 4096))
      : null;
    const now = new Date();
    await this.db.tenant({ tenantId: params.tenantId, userId: '' }, async (tx) => {
      let conversationId = params.conversationId ?? null;
      if (!conversationId && params.cipher) {
        const thread = await this.upsertConversationThread(tx, {
          tenantId: params.tenantId,
          accountId: params.accountId,
          patientId: params.patientId,
          phoneIndex: params.phoneIndex,
          phone: params.toPhone,
          cipher: params.cipher,
          direction: 'OUTBOUND',
          preview: sanitizeMessagePreview(params.body, params.summary),
          incrementUnread: false,
          now,
        });
        conversationId = thread.id;
      } else if (conversationId) {
        await tx.whatsappConversation.update({
          where: { id: conversationId },
          data: {
            ...(params.patientId ? { patientId: params.patientId } : {}),
            lastMessageAt: now,
            lastMessageDirection: 'OUTBOUND',
            lastMessagePreview: sanitizeMessagePreview(params.body, params.summary),
          },
        }).catch(() => undefined);
      }
      await tx.whatsappMessage.create({
        data: {
          id,
          tenantId: params.tenantId,
          accountId: params.accountId,
          conversationId,
          patientId: params.patientId,
          appointmentId: params.appointmentId ?? null,
          senderMembershipId: params.senderMembershipId ?? null,
          providerMessageId: params.providerMessageId ?? null,
          direction: 'OUTBOUND',
          messageType: params.messageType,
          templateName: params.templateName ?? null,
          phoneIndex: params.phoneIndex,
          phoneLast4: phoneLast4(params.toPhone),
          summary: params.summary.slice(0, 240),
          bodyEncrypted,
          isRead: true,
          status: params.status,
          errorCode: params.errorCode ?? null,
          errorMessage: params.errorMessage ? sanitizeWhatsappError(params.errorMessage) : null,
        },
      });
    });
    return id;
  }
}
