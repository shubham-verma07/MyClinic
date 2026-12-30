import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppError } from '../../../../common/errors.js';
import type { Env } from '../../../../config/env.js';
import { WhatsappSessionService } from '../../services/whatsapp-session.service.js';
import {
  formatInteractiveFallbackText,
  type ParsedProviderWebhook,
  type SendInteractiveButtonsInput,
  type SendInteractiveListInput,
  type SendMessageResult,
  type SendPollMessageInput,
  type SendTemplateMessageInput,
  type SendTextMessageInput,
  type SessionStatusResult,
  type WebhookValidationInput,
  type WebhookValidationResult,
  type WhatsappProvider,
  type WhatsappProviderCapabilities,
} from '../whatsapp-provider.interface.js';
import { OpenWaApiError, OpenWaClient } from './openwa.client.js';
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

/** Counts Unicode code points so Devanagari titles match custom-fork validator bounds cleanly. */
function clipCodePoints(value: string, max: number): string {
  return Array.from(value.trim()).slice(0, max).join('');
}

/**
 * Self-hosted OpenWA provider (`WHATSAPP_PROVIDER=openwa`).
 *
 * - Against stock `ghcr.io/rmyndharis/openwa:0.42.1` (default `OPENWA_INTERACTIVE_MODE=fallback`):
 *   sends clean numbered plain-text fallback prompts (never polls) and records `usedFallback: 'text'`.
 * - Against the custom fork `myclinic-openwa-custom` (`OPENWA_INTERACTIVE_MODE=auto|native`):
 *   probes `GET /api/capabilities` (60s TTL) and dispatches native Baileys 7.2.4 `replyButtons` or
 *   `list` messages ONLY when enabled by the gateway. Never silently downgrades a native send and
 *   reports it as button/list delivery success: `auto` explicitly records `usedFallback: 'text'` and
 *   `fallbackReason`, while `native` raises `UNSUPPORTED_CAPABILITY`.
 */
@Injectable()
export class OpenWaProvider implements WhatsappProvider {
  readonly kind = 'openwa' as const;
  readonly capabilities: WhatsappProviderCapabilities = {
    interactiveButtons: false,
    interactiveList: false,
    polls: true,
  };

  private cachedCaps?: { expiresAt: number; buttons: boolean; list: boolean };

  constructor(
    private readonly client: OpenWaClient,
    private readonly sessions: WhatsappSessionService,
    @Optional() private readonly config?: ConfigService<Env, true>,
  ) {}

  private interactiveMode(): 'fallback' | 'auto' | 'native' {
    return this.config?.get('OPENWA_INTERACTIVE_MODE', { infer: true }) ?? 'fallback';
  }

  private async resolveInteractiveCaps(sessionId: string): Promise<{ buttons: boolean; list: boolean }> {
    const mode = this.interactiveMode();
    if (mode === 'fallback') return { buttons: false, list: false };
    const now = Date.now();
    if (this.cachedCaps && this.cachedCaps.expiresAt > now) {
      return { buttons: this.cachedCaps.buttons, list: this.cachedCaps.list };
    }
    try {
      const remote = await this.client.getCapabilities(sessionId);
      const result = {
        buttons: Boolean(remote?.capabilities.replyButtons),
        list: Boolean(remote?.capabilities.interactiveLists),
      };
      this.cachedCaps = { ...result, expiresAt: now + 60_000 };
      return result;
    } catch {
      return { buttons: false, list: false };
    }
  }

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
      deliveredAs: 'text',
    };
  }

  async sendInteractiveButtons(input: SendInteractiveButtonsInput): Promise<SendMessageResult> {
    const mode = this.interactiveMode();
    const canFitButtons = input.buttons.length >= 1 && input.buttons.length <= 3;

    if (mode !== 'fallback' && canFitButtons) {
      const chatId = toOpenWaChatId(input.to);
      if (!chatId) {
        throw AppError.badRequest('INVALID_PHONE', 'Invalid recipient phone number for WhatsApp.');
      }
      const sessionId = input.sessionId ?? (await this.sessions.resolveSessionForSend(input.tenantId)).sessionId;
      const caps = await this.resolveInteractiveCaps(sessionId);

      if (caps.buttons) {
        try {
          const sent = await this.client.sendInteractiveButtons(sessionId, {
            chatId,
            ...(input.header?.trim() ? { header: { type: 'text', text: clipCodePoints(input.header, 60) } } : {}),
            body: clipCodePoints(input.body, 1024),
            ...(input.footer?.trim() ? { footer: clipCodePoints(input.footer, 60) } : {}),
            buttons: input.buttons.map((b) => ({
              id: b.id.trim(),
              title: clipCodePoints(b.title, 20),
            })),
          });
          return {
            providerMessageId: sent.messageId,
            acceptedAt: sent.timestamp ? new Date(sent.timestamp * 1000) : new Date(),
            deliveredAs: 'interactive_buttons',
            ...(sent.verificationStatus ? { verificationStatus: sent.verificationStatus } : {}),
          };
        } catch (err) {
          if (err instanceof OpenWaApiError && (err.statusCode === 501 || err.errorCode === 'UNSUPPORTED_CAPABILITY')) {
            if (mode === 'native') {
              throw AppError.conflict('UNSUPPORTED_CAPABILITY', 'OpenWA gateway does not enable native replyButtons.');
            }
            return this.sendButtonsTextFallback(input, 'UNSUPPORTED_CAPABILITY');
          }
          throw err;
        }
      }
      if (mode === 'native') {
        throw AppError.conflict('UNSUPPORTED_CAPABILITY', 'OpenWA gateway does not advertise native replyButtons.');
      }
      return this.sendButtonsTextFallback(input, 'CAPABILITY_DISABLED');
    }

    if (mode === 'native') {
      throw AppError.badRequest('INVALID_INTERACTIVE_BUTTONS', 'Native reply buttons support 1 to 3 options.');
    }
    return this.sendButtonsTextFallback(input, mode === 'fallback' ? 'OPENWA_FALLBACK_MODE' : 'BUTTON_LIMIT_EXCEEDED');
  }

  private async sendButtonsTextFallback(input: SendInteractiveButtonsInput, reason: string): Promise<SendMessageResult> {
    const body = formatInteractiveFallbackText({
      kind: 'buttons',
      header: input.header,
      body: input.body,
      footer: input.footer,
      options: input.buttons,
    });
    const res = await this.sendTextMessage({
      tenantId: input.tenantId,
      sessionId: input.sessionId,
      to: input.to,
      body,
      idempotencyKey: input.idempotencyKey,
    });
    return { ...res, deliveredAs: 'text', usedFallback: 'text', fallbackReason: reason };
  }

  async sendInteractiveList(input: SendInteractiveListInput): Promise<SendMessageResult> {
    const mode = this.interactiveMode();
    const canFitList = input.options.length >= 1 && input.options.length <= 10;

    if (mode !== 'fallback' && canFitList) {
      const chatId = toOpenWaChatId(input.to);
      if (!chatId) {
        throw AppError.badRequest('INVALID_PHONE', 'Invalid recipient phone number for WhatsApp.');
      }
      const sessionId = input.sessionId ?? (await this.sessions.resolveSessionForSend(input.tenantId)).sessionId;
      const caps = await this.resolveInteractiveCaps(sessionId);

      if (caps.list) {
        try {
          const sent = await this.client.sendInteractiveList(sessionId, {
            chatId,
            ...(input.header?.trim() ? { header: { type: 'text', text: clipCodePoints(input.header, 60) } } : {}),
            body: clipCodePoints(input.body, 1024),
            ...(input.footer?.trim() ? { footer: clipCodePoints(input.footer, 60) } : {}),
            buttonText: clipCodePoints(input.buttonLabel || 'Options', 20),
            sections: [
              {
                title: clipCodePoints(input.header || 'Options', 24),
                rows: input.options.map((opt) => ({
                  id: opt.id.trim(),
                  title: clipCodePoints(opt.title, 24),
                  ...(opt.description?.trim() ? { description: clipCodePoints(opt.description, 72) } : {}),
                })),
              },
            ],
          });
          return {
            providerMessageId: sent.messageId,
            acceptedAt: sent.timestamp ? new Date(sent.timestamp * 1000) : new Date(),
            deliveredAs: 'interactive_list',
            ...(sent.verificationStatus ? { verificationStatus: sent.verificationStatus } : {}),
          };
        } catch (err) {
          if (err instanceof OpenWaApiError && (err.statusCode === 501 || err.errorCode === 'UNSUPPORTED_CAPABILITY')) {
            if (mode === 'native') {
              throw AppError.conflict('UNSUPPORTED_CAPABILITY', 'OpenWA gateway does not enable native interactiveLists.');
            }
            return this.sendListTextFallback(input, 'UNSUPPORTED_CAPABILITY');
          }
          throw err;
        }
      }
      if (mode === 'native') {
        throw AppError.conflict('UNSUPPORTED_CAPABILITY', 'OpenWA gateway does not advertise native interactiveLists.');
      }
      return this.sendListTextFallback(input, 'CAPABILITY_DISABLED');
    }

    if (mode === 'native') {
      throw AppError.badRequest('INVALID_INTERACTIVE_LIST', 'Native interactive lists support 1 to 10 options.');
    }
    return this.sendListTextFallback(input, mode === 'fallback' ? 'OPENWA_FALLBACK_MODE' : 'LIST_LIMIT_EXCEEDED');
  }

  private async sendListTextFallback(input: SendInteractiveListInput, reason: string): Promise<SendMessageResult> {
    const body = formatInteractiveFallbackText({
      kind: 'list',
      header: input.header,
      body: input.body,
      footer: input.footer,
      buttonLabel: input.buttonLabel,
      options: input.options,
    });
    const res = await this.sendTextMessage({
      tenantId: input.tenantId,
      sessionId: input.sessionId,
      to: input.to,
      body,
      idempotencyKey: input.idempotencyKey,
    });
    return { ...res, deliveredAs: 'text', usedFallback: 'text', fallbackReason: reason };
  }

  async sendPollMessage(input: SendPollMessageInput): Promise<SendMessageResult> {
    const chatId = toOpenWaChatId(input.to);
    if (!chatId) {
      throw AppError.badRequest('INVALID_PHONE', 'Invalid recipient phone number for WhatsApp.');
    }
    const sessionId = input.sessionId ?? (await this.sessions.resolveSessionForSend(input.tenantId)).sessionId;
    const sent = await this.client.sendPoll(sessionId, {
      chatId,
      name: input.name,
      options: input.options,
      allowMultipleAnswers: input.allowMultipleAnswers,
      quotedMessageId: input.quotedMessageId,
    });
    return {
      providerMessageId: sent.messageId,
      acceptedAt: sent.timestamp ? new Date(sent.timestamp * 1000) : new Date(),
      deliveredAs: 'poll',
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

  async getSessionStatus(tenantId: string): Promise<SessionStatusResult> {
    const status = await this.sessions.getStatus(tenantId);
    return { ...status, capabilities: this.capabilities };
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
