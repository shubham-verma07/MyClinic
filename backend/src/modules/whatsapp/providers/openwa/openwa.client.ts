import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../../../config/env.js';
import { sanitizeWhatsappError } from '../../whatsapp.security.js';

export class OpenWaApiError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly errorCode: string,
    message: string,
  ) {
    super(sanitizeWhatsappError(message));
  }
}

export interface OpenWaSessionResponse {
  id: string;
  name: string;
  status: string;
  phone?: string | null;
  pushName?: string | null;
  connectedAt?: string | null;
  lastActive?: string | null;
  lastError?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface OpenWaQrResponse {
  qrCode: string;
  status: string;
}

export interface OpenWaSendMessageResponse {
  messageId: string;
  timestamp: number;
  deliveredAs?: 'interactive_buttons' | 'interactive_list';
  verificationStatus?: 'handset_verified' | 'experimental_unverified';
}

export interface OpenWaCapabilitiesResponse {
  provider: string;
  forkVersion?: string;
  protocol?: string;
  baileysVersion?: string;
  capabilities: {
    text: boolean;
    media: boolean;
    replyButtons: boolean;
    interactiveLists: boolean;
    interactiveResponses?: boolean;
    protocolSerializedButtons?: boolean;
    protocolSerializedLists?: boolean;
  };
  verification?: {
    replyButtons?: string;
    interactiveLists?: string;
    interactiveResponses?: string;
  };
}

export interface OpenWaWebhookResponse {
  id: string;
  sessionId: string;
  url: string;
  events: string[];
  active: boolean;
  retryCount: number;
  lastTriggeredAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface OpenWaCreateWebhookRequest {
  url: string;
  events: string[];
  secret: string;
  retryCount?: number;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const START_TIMEOUT_MS = 35_000;

/**
 * HTTP client for the self-hosted OpenWA v0.42.1 REST API.
 * Strictly matches OpenWA's OpenAPI specification (`X-API-Key` header, `/api/*` routes).
 */
@Injectable()
export class OpenWaClient {
  constructor(private readonly config: ConfigService<Env, true>) {}

  private getBaseUrl(): string {
    return (this.config.get('OPENWA_BASE_URL', { infer: true }) || 'http://openwa-gateway:2785').replace(/\/+$/, '');
  }

  private getApiKey(): string {
    const key = this.config.get('OPENWA_API_KEY', { infer: true })?.trim();
    if (!key) {
      throw new OpenWaApiError(0, 'OPENWA_NOT_CONFIGURED', 'OPENWA_API_KEY is not configured.');
    }
    return key;
  }

  isConfigured(): boolean {
    return Boolean(this.config.get('OPENWA_BASE_URL', { infer: true }) && this.config.get('OPENWA_API_KEY', { infer: true })?.trim());
  }

  async checkHealth(): Promise<{ ok: boolean; status: string }> {
    try {
      const url = `${this.getBaseUrl()}/api/health/ready`;
      const res = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(5_000) });
      const json = (await res.json().catch(() => ({}))) as { status?: string };
      return { ok: res.ok && json.status === 'ok', status: json.status ?? `HTTP_${res.status}` };
    } catch (err) {
      return { ok: false, status: sanitizeWhatsappError((err as Error).message || 'unreachable') };
    }
  }

  listSessions(): Promise<OpenWaSessionResponse[]> {
    return this.request<OpenWaSessionResponse[]>('GET', '/api/sessions');
  }

  getSession(sessionId: string): Promise<OpenWaSessionResponse> {
    return this.request<OpenWaSessionResponse>('GET', `/api/sessions/${encodeURIComponent(sessionId)}`);
  }

  createSession(name: string, config?: Record<string, unknown>): Promise<OpenWaSessionResponse> {
    return this.request<OpenWaSessionResponse>('POST', '/api/sessions', {
      name,
      ...(config ? { config } : {}),
    });
  }

  startSession(sessionId: string): Promise<OpenWaSessionResponse> {
    return this.request<OpenWaSessionResponse>(
      'POST',
      `/api/sessions/${encodeURIComponent(sessionId)}/start`,
      undefined,
      START_TIMEOUT_MS,
    );
  }

  stopSession(sessionId: string): Promise<OpenWaSessionResponse> {
    return this.request<OpenWaSessionResponse>('POST', `/api/sessions/${encodeURIComponent(sessionId)}/stop`);
  }

  logoutSession(sessionId: string): Promise<OpenWaSessionResponse> {
    return this.request<OpenWaSessionResponse>('POST', `/api/sessions/${encodeURIComponent(sessionId)}/logout`);
  }

  deleteSession(sessionId: string): Promise<void> {
    return this.request<void>('DELETE', `/api/sessions/${encodeURIComponent(sessionId)}`);
  }

  getQr(sessionId: string): Promise<OpenWaQrResponse> {
    return this.request<OpenWaQrResponse>('GET', `/api/sessions/${encodeURIComponent(sessionId)}/qr`);
  }

  sendText(sessionId: string, chatId: string, text: string): Promise<OpenWaSendMessageResponse> {
    return this.request<OpenWaSendMessageResponse>(
      'POST',
      `/api/sessions/${encodeURIComponent(sessionId)}/messages/send-text`,
      { chatId, text: text.slice(0, 4096), linkPreview: false },
    );
  }

  /**
   * Probes the custom OpenWA fork's runtime capability endpoint (`GET /api/capabilities`).
   * Returns `null` on stock OpenWA v0.42.1 (HTTP 404) so callers explicitly fall back to text.
   */
  async getCapabilities(sessionId?: string): Promise<OpenWaCapabilitiesResponse | null> {
    const path = sessionId
      ? `/api/sessions/${encodeURIComponent(sessionId)}/capabilities`
      : '/api/capabilities';
    try {
      return await this.request<OpenWaCapabilitiesResponse>('GET', path, undefined, 5_000);
    } catch (err) {
      if (err instanceof OpenWaApiError && err.statusCode === 404) {
        return null;
      }
      throw err;
    }
  }

  /**
   * Dispatches native reply buttons on the custom OpenWA fork (`POST /messages/send-buttons`).
   * Propagates HTTP 501 `UNSUPPORTED_CAPABILITY` untouched — never downgrades silently.
   */
  sendInteractiveButtons(
    sessionId: string,
    payload: {
      chatId: string;
      header?: { type: 'text'; text: string };
      body: string;
      footer?: string;
      buttons: Array<{ id: string; title: string }>;
    },
  ): Promise<OpenWaSendMessageResponse> {
    return this.request<OpenWaSendMessageResponse>(
      'POST',
      `/api/sessions/${encodeURIComponent(sessionId)}/messages/send-buttons`,
      payload,
    );
  }

  /**
   * Dispatches a native interactive single-select list on the custom OpenWA fork (`POST /messages/send-list`).
   * Propagates HTTP 501 `UNSUPPORTED_CAPABILITY` untouched — never downgrades silently.
   */
  sendInteractiveList(
    sessionId: string,
    payload: {
      chatId: string;
      header?: { type: 'text'; text: string };
      body: string;
      footer?: string;
      buttonText: string;
      sections: Array<{ title: string; rows: Array<{ id: string; title: string; description?: string }> }>;
    },
  ): Promise<OpenWaSendMessageResponse> {
    return this.request<OpenWaSendMessageResponse>(
      'POST',
      `/api/sessions/${encodeURIComponent(sessionId)}/messages/send-list`,
      payload,
    );
  }

  /**
   * Sends a native WhatsApp single/multi-choice poll via OpenWA v0.42.1 (`POST /messages/send-poll`).
   * RESERVED STRICTLY for explicitly requested non-booking polls. Appointment booking, language
   * selection, menus, rescheduling, and cancellation must NEVER call this method.
   * Enforces OpenWA DTO limits: title <= 255 chars, 2..12 options, each option <= 100 chars.
   */
  sendPoll(
    sessionId: string,
    input: { chatId: string; name: string; options: string[]; allowMultipleAnswers?: boolean; quotedMessageId?: string },
  ): Promise<OpenWaSendMessageResponse> {
    const cleanOptions = input.options
      .map((o) => o.replace(/\s+/g, ' ').trim().slice(0, 100))
      .filter(Boolean)
      .slice(0, 12);
    if (cleanOptions.length < 2) {
      throw new OpenWaApiError(400, 'INVALID_POLL', 'WhatsApp polls require at least 2 options.');
    }
    return this.request<OpenWaSendMessageResponse>(
      'POST',
      `/api/sessions/${encodeURIComponent(sessionId)}/messages/send-poll`,
      {
        chatId: input.chatId,
        name: input.name.trim().slice(0, 255),
        options: cleanOptions,
        allowMultipleAnswers: input.allowMultipleAnswers ?? false,
        ...(input.quotedMessageId ? { quotedMessageId: input.quotedMessageId } : {}),
      },
    );
  }

  /**
   * Resolves a WhatsApp privacy `@lid` identifier to its underlying phone digits via OpenWA
   * (`GET /api/sessions/{sessionId}/contacts/{contactId}/phone`).
   */
  async resolveContactPhone(sessionId: string, contactId: string): Promise<string | null> {
    const res = await this.request<{ contactId?: string; phone?: string | null }>(
      'GET',
      `/api/sessions/${encodeURIComponent(sessionId)}/contacts/${encodeURIComponent(contactId)}/phone`,
    );
    return typeof res.phone === 'string' && res.phone.trim() ? res.phone.trim() : null;
  }

  listWebhooks(sessionId: string): Promise<OpenWaWebhookResponse[]> {
    return this.request<OpenWaWebhookResponse[]>('GET', `/api/sessions/${encodeURIComponent(sessionId)}/webhooks`);
  }

  createWebhook(sessionId: string, dto: OpenWaCreateWebhookRequest): Promise<OpenWaWebhookResponse> {
    return this.request<OpenWaWebhookResponse>(
      'POST',
      `/api/sessions/${encodeURIComponent(sessionId)}/webhooks`,
      dto,
    );
  }

  updateWebhook(
    sessionId: string,
    webhookId: string,
    dto: Partial<OpenWaCreateWebhookRequest> & { active?: boolean },
  ): Promise<OpenWaWebhookResponse> {
    return this.request<OpenWaWebhookResponse>(
      'PUT',
      `/api/sessions/${encodeURIComponent(sessionId)}/webhooks/${encodeURIComponent(webhookId)}`,
      dto,
    );
  }

  deleteWebhook(sessionId: string, webhookId: string): Promise<void> {
    return this.request<void>(
      'DELETE',
      `/api/sessions/${encodeURIComponent(sessionId)}/webhooks/${encodeURIComponent(webhookId)}`,
    );
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    body?: unknown,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  ): Promise<T> {
    const url = `${this.getBaseUrl()}${path}`;
    const apiKey = this.getApiKey();
    let res: Response;
    try {
      res = await fetch(url, {
        method,
        headers: {
          'X-API-Key': apiKey,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new OpenWaApiError(0, 'OPENWA_UNREACHABLE', (err as Error).message || 'OpenWA gateway request failed');
    }

    if (res.status === 204) {
      return undefined as T;
    }

    const json = (await res.json().catch(() => ({}))) as {
      message?: string | string[];
      error?: string;
      code?: string;
    };

    if (!res.ok) {
      const code = typeof json.code === 'string' && json.code
        ? json.code
        : `HTTP_${res.status}`;
      const rawMsg = Array.isArray(json.message)
        ? json.message.join('; ')
        : typeof json.message === 'string'
          ? json.message
          : typeof json.error === 'string'
            ? json.error
            : `OpenWA API returned HTTP ${res.status}`;
      throw new OpenWaApiError(res.status, code, rawMsg);
    }

    return json as T;
  }
}
