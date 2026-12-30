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

  /** Sends native Meta WhatsApp Business Cloud API interactive reply buttons (max 3 buttons, 20-char titles). */
  async sendInteractiveButtons(params: {
    apiVersion: string;
    phoneNumberId: string;
    accessToken: string;
    to: string;
    header?: string;
    body: string;
    footer?: string;
    buttons: { id: string; title: string }[];
  }): Promise<WhatsappSendResult> {
    const cleanButtons = params.buttons.slice(0, 3).map((b) => ({
      type: 'reply' as const,
      reply: {
        id: b.id.slice(0, 256),
        title: b.title.replace(/\s+/g, ' ').trim().slice(0, 20),
      },
    }));
    if (cleanButtons.length === 0) {
      throw new WhatsappApiError(400, 'INVALID_BUTTONS', 'Interactive reply buttons require at least 1 button.');
    }
    return this.postMessage(params.apiVersion, params.phoneNumberId, params.accessToken, {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: params.to.replace(/^\+/, ''),
      type: 'interactive',
      interactive: {
        type: 'button',
        ...(params.header?.trim() ? { header: { type: 'text', text: params.header.trim().slice(0, 60) } } : {}),
        body: { text: params.body.trim().slice(0, 1024) },
        ...(params.footer?.trim() ? { footer: { text: params.footer.trim().slice(0, 60) } } : {}),
        action: { buttons: cleanButtons },
      },
    });
  }

  /** Sends native Meta WhatsApp Business Cloud API interactive list message (max 10 rows). */
  async sendInteractiveList(params: {
    apiVersion: string;
    phoneNumberId: string;
    accessToken: string;
    to: string;
    header?: string;
    body: string;
    footer?: string;
    buttonLabel?: string;
    options: { id: string; title: string; description?: string }[];
  }): Promise<WhatsappSendResult> {
    const cleanRows = params.options.slice(0, 10).map((o) => ({
      id: o.id.slice(0, 200),
      title: o.title.replace(/\s+/g, ' ').trim().slice(0, 24),
      ...(o.description?.trim() ? { description: o.description.replace(/\s+/g, ' ').trim().slice(0, 72) } : {}),
    }));
    if (cleanRows.length === 0) {
      throw new WhatsappApiError(400, 'INVALID_LIST', 'Interactive list messages require at least 1 row.');
    }
    return this.postMessage(params.apiVersion, params.phoneNumberId, params.accessToken, {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: params.to.replace(/^\+/, ''),
      type: 'interactive',
      interactive: {
        type: 'list',
        ...(params.header?.trim() ? { header: { type: 'text', text: params.header.trim().slice(0, 60) } } : {}),
        body: { text: params.body.trim().slice(0, 1024) },
        ...(params.footer?.trim() ? { footer: { text: params.footer.trim().slice(0, 60) } } : {}),
        action: {
          button: (params.buttonLabel?.trim() || 'Options').slice(0, 20),
          sections: [{ title: 'Options', rows: cleanRows }],
        },
      },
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
