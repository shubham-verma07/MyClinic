import { Injectable } from '@nestjs/common';
import { AppError } from '../../../../common/errors.js';
import { WhatsappSessionService } from '../../services/whatsapp-session.service.js';
import type {
  ParsedProviderWebhook,
  SendMessageResult,
  SendTemplateMessageInput,
  SendTextMessageInput,
  SessionStatusResult,
  WebhookValidationInput,
  WebhookValidationResult,
  WhatsappProvider,
} from '../whatsapp-provider.interface.js';
import { OpenWaClient } from './openwa.client.js';
import { parseOpenWaWebhook, toOpenWaChatId, verifyOpenWaSignature } from './openwa.mapper.js';

/** Formats a plain-text WhatsApp message from a template code + variables when no pre-rendered body is supplied. */
export function renderOpenWaFallbackText(template: string, variables: Record<string, string>): string {
  const orderedValues = Object.entries(variables)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, v]) => v.trim())
    .filter(Boolean);
  if (orderedValues.length === 0) return template;
  return `${template.replace(/[._]+/g, ' ')}: ${orderedValues.join(' — ')}`;
}

/**
 * Active self-hosted OpenWA provider implementation (`WHATSAPP_PROVIDER=openwa`).
 */
@Injectable()
export class OpenWaProvider implements WhatsappProvider {
  readonly kind = 'openwa' as const;

  constructor(
    private readonly client: OpenWaClient,
    private readonly sessions: WhatsappSessionService,
  ) {}

  initialize(tenantId: string): Promise<SessionStatusResult> {
    return this.sessions.initializeSession(tenantId);
  }

  async sendTextMessage(input: SendTextMessageInput): Promise<SendMessageResult> {
    const chatId = toOpenWaChatId(input.to);
    if (!chatId) {
      throw AppError.badRequest('INVALID_PHONE', 'Invalid recipient phone number for WhatsApp.');
    }
    const sessionId = input.sessionId ?? (await this.sessions.resolveSessionForSend(input.tenantId)).sessionId;
    const sent = await this.client.sendText(sessionId, chatId, input.body);
    return {
      providerMessageId: sent.messageId,
      acceptedAt: sent.timestamp ? new Date(sent.timestamp * 1000) : new Date(),
    };
  }

  sendTemplateMessage(input: SendTemplateMessageInput): Promise<SendMessageResult> {
    const text = input.renderedText?.trim() || renderOpenWaFallbackText(input.template, input.variables);
    return this.sendTextMessage({
      tenantId: input.tenantId,
      sessionId: input.sessionId,
      to: input.to,
      body: text,
      idempotencyKey: input.idempotencyKey,
    });
  }

  processIncomingMessage(payload: unknown): ParsedProviderWebhook {
    return parseOpenWaWebhook(payload);
  }

  getSessionStatus(tenantId: string): Promise<SessionStatusResult> {
    return this.sessions.getStatus(tenantId);
  }

  disconnectSession(tenantId: string, options?: { logout?: boolean }): Promise<void> {
    return this.sessions.disconnect(tenantId, { logout: options?.logout });
  }

  validateWebhook(input: WebhookValidationInput): WebhookValidationResult {
    const valid = verifyOpenWaSignature(input.rawBody, input.signatureHeader, input.secret);
    return valid
      ? { valid: true }
      : { valid: false, reason: 'Invalid OpenWA X-OpenWA-Signature HMAC-SHA256 signature.' };
  }
}
