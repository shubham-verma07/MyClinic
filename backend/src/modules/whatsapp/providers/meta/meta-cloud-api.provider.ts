import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppError } from '../../../../common/errors.js';
import type { Env } from '../../../../config/env.js';
import { parseWhatsappWebhook, verifyMetaSignature } from '../../whatsapp.security.js';
import type {
  ParsedProviderWebhook,
  SendInteractiveButtonsInput,
  SendInteractiveListInput,
  SendMessageResult,
  SendPollMessageInput,
  SendTemplateMessageInput,
  SendTextMessageInput,
  SessionStatusResult,
  WebhookValidationInput,
  WebhookValidationResult,
  WhatsappProvider,
  WhatsappProviderCapabilities,
} from '../whatsapp-provider.interface.js';

/**
 * Extension point for the future official Meta WhatsApp Business Cloud API provider.
 * Remains strictly inactive while `WHATSAPP_PROVIDER` is not `'meta'` — never makes
 * outbound Meta requests and never fakes successful delivery.
 */
@Injectable()
export class MetaCloudApiProvider implements WhatsappProvider {
  readonly kind = 'meta' as const;
  readonly capabilities: WhatsappProviderCapabilities = {
    interactiveButtons: true,
    interactiveList: true,
    polls: false,
  };

  constructor(private readonly config: ConfigService<Env, true>) {}

  private isActive(): boolean {
    return this.config.get('WHATSAPP_PROVIDER', { infer: true }) === 'meta';
  }

  private assertInactiveRefusal(): never {
    throw AppError.conflict(
      'META_PROVIDER_INACTIVE',
      'Meta WhatsApp Business Cloud API is currently inactive. Complete Meta Business Verification and set WHATSAPP_PROVIDER=meta to activate it.',
    );
  }

  async initialize(_tenantId: string): Promise<SessionStatusResult> {
    if (!this.isActive()) this.assertInactiveRefusal();
    return this.getSessionStatus(_tenantId);
  }

  async sendTextMessage(_input: SendTextMessageInput): Promise<SendMessageResult> {
    this.assertInactiveRefusal();
  }

  async sendInteractiveButtons(_input: SendInteractiveButtonsInput): Promise<SendMessageResult> {
    this.assertInactiveRefusal();
  }

  async sendInteractiveList(_input: SendInteractiveListInput): Promise<SendMessageResult> {
    this.assertInactiveRefusal();
  }

  async sendPollMessage(_input: SendPollMessageInput): Promise<SendMessageResult> {
    this.assertInactiveRefusal();
  }

  async sendTemplateMessage(_input: SendTemplateMessageInput): Promise<SendMessageResult> {
    this.assertInactiveRefusal();
  }

  processIncomingMessage(payload: unknown): ParsedProviderWebhook {
    const parsed = parseWhatsappWebhook(payload);
    return {
      messages: parsed.messages.map((m) => ({
        provider: 'meta',
        routingKey: m.phoneNumberId,
        providerMessageId: m.providerMessageId,
        from: m.from,
        timestamp: m.timestamp,
        type: m.type,
        text: m.text,
        ...(m.selectedOptionId ? { selectedOptionId: m.selectedOptionId } : {}),
      })),
      statuses: parsed.statuses.map((s) => ({
        provider: 'meta',
        routingKey: s.phoneNumberId,
        providerMessageId: s.providerMessageId,
        status: s.status,
        errorCode: s.errorCode,
        errorMessage: s.errorMessage,
      })),
      sessions: [],
    };
  }

  async getSessionStatus(_tenantId: string): Promise<SessionStatusResult> {
    if (!this.isActive()) {
      return {
        provider: 'meta',
        configured: false,
        status: 'DISCONNECTED',
        integrationStatus: 'DISCONNECTED',
        gatewayHealthy: false,
        lastError: 'Not configured — planned for activation after Meta Business Verification.',
      };
    }
    const configured = Boolean(
      this.config.get('WHATSAPP_ACCESS_TOKEN', { infer: true })
      && this.config.get('WHATSAPP_PHONE_NUMBER_ID', { infer: true })
      && this.config.get('WHATSAPP_BUSINESS_ACCOUNT_ID', { infer: true }),
    );
    return {
      provider: 'meta',
      configured,
      status: configured ? 'CONNECTED' : 'DISCONNECTED',
      integrationStatus: configured ? 'CONNECTED' : 'DISCONNECTED',
      displayPhone: null,
      gatewayHealthy: configured,
    };
  }

  async disconnectSession(_tenantId: string): Promise<void> {
    if (!this.isActive()) this.assertInactiveRefusal();
  }

  validateWebhook(input: WebhookValidationInput): WebhookValidationResult {
    const valid = verifyMetaSignature(input.rawBody, input.signatureHeader, input.secret);
    return valid ? { valid: true } : { valid: false, reason: 'Invalid Meta X-Hub-Signature-256 signature.' };
  }
}
