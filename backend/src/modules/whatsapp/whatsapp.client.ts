import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.js';
import { buildTemplateComponents, sanitizeWhatsappError } from './whatsapp.security.js';

export class WhatsappApiError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly errorCode: string,
    message: string,
  ) {
    super(sanitizeWhatsappError(message));
  }
}

export interface WhatsappSendResult {
  providerMessageId: string;
}

const REQUEST_TIMEOUT_MS = 10_000;

@Injectable()
export class WhatsappClient {
  private readonly baseUrl: string;

  constructor(config: ConfigService<Env, true>) {
    this.baseUrl = config.get('WHATSAPP_GRAPH_BASE_URL', { infer: true }).replace(/\/+$/, '');
  }

  async sendTemplate(params: {
    apiVersion: string;
    phoneNumberId: string;
    accessToken: string;
    to: string;
    template: string;
    languageCode?: string;
    variables: Record<string, string>;
  }): Promise<WhatsappSendResult> {
    const components = buildTemplateComponents(params.variables);
    return this.postMessage(params.apiVersion, params.phoneNumberId, params.accessToken, {
      messaging_product: 'whatsapp',
      to: params.to.replace(/^\+/, ''),
      type: 'template',
      template: {
        name: params.template,
        language: { code: params.languageCode ?? 'en' },
        ...(components.length > 0 ? { components } : {}),
      },
    });
  }

  async sendText(params: {
    apiVersion: string;
    phoneNumberId: string;
    accessToken: string;
    to: string;
    body: string;
  }): Promise<WhatsappSendResult> {
    return this.postMessage(params.apiVersion, params.phoneNumberId, params.accessToken, {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: params.to.replace(/^\+/, ''),
      type: 'text',
      text: { preview_url: false, body: params.body.slice(0, 4096) },
    });
  }

  private async postMessage(
    apiVersion: string,
    phoneNumberId: string,
    accessToken: string,
    body: Record<string, unknown>,
  ): Promise<WhatsappSendResult> {
    const url = `${this.baseUrl}/${encodeURIComponent(apiVersion)}/${encodeURIComponent(phoneNumberId)}/messages`;
    let res: Response;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      throw new WhatsappApiError(0, 'NETWORK_ERROR', (err as Error).message || 'Network request failed');
    }

    const json = (await res.json().catch(() => ({}))) as {
      messages?: { id?: string }[];
      error?: { code?: number | string; message?: string };
    };

    if (!res.ok) {
      const code = json.error?.code !== undefined ? String(json.error.code) : `HTTP_${res.status}`;
      const message = json.error?.message ?? `WhatsApp Graph API returned HTTP ${res.status}`;
      throw new WhatsappApiError(res.status, code, message);
    }

    const id = json.messages?.[0]?.id;
    if (!id) {
      throw new WhatsappApiError(res.status, 'MISSING_MESSAGE_ID', 'WhatsApp API did not return a message ID.');
    }
    return { providerMessageId: id };
  }
}
