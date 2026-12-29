import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../../config/env.js';
import { CryptoService } from '../../../crypto/crypto.service.js';
import { DbService } from '../../../database/db.service.js';
import { normalizeWhatsappPhone } from '../../whatsapp/whatsapp.security.js';
import { sanitizeNotificationError } from './template-renderer.js';

export interface SmsProviderCredentials {
  apiUrl: string;
  apiKey: string;
  senderId?: string;
  dltEntityId?: string;
  dltTemplateId?: string;
  authHeader?: string;
}

export interface SmsSendPayload {
  to: string;
  text: string;
  senderId?: string;
  dltEntityId?: string;
  dltTemplateId?: string;
  idempotencyKey: string;
}

export interface SmsDeliveryResult {
  status: 'ACCEPTED' | 'SKIPPED' | 'SUPPRESSED' | 'FAILED';
  providerName: string;
  providerMessageId?: string;
  failureCode?: string;
  failureReason?: string;
}

/** Extensible SMS provider interface so clinics can swap MSG91, Twilio, AWS SNS, or generic HTTP gateways. */
export interface SmsProvider {
  readonly name: string;
  send(payload: SmsSendPayload): Promise<{ providerMessageId?: string }>;
}

const PRIVATE_HOST_RE =
  /^(localhost|127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[::1\]|\[fc|\[fd|\[fe80|postgres|redis|kms|egress|backend|frontend|nginx)/i;

/** Validates SMS gateway URLs to prevent SSRF and credential exfiltration. */
export function assertSafeSmsUrl(rawUrl: string, nodeEnv: string): void {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('SMS gateway URL must be a valid URL');
  }
  const allowLocalTest = nodeEnv === 'test' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
  if (parsed.protocol !== 'https:' && !allowLocalTest) {
    throw new Error('SMS gateway URL must use HTTPS');
  }
  if (!allowLocalTest && PRIVATE_HOST_RE.test(parsed.hostname)) {
    throw new Error('SMS gateway URL must not target a private or internal host');
  }
}

export class HttpSmsProvider implements SmsProvider {
  readonly name: string;

  constructor(
    name: string,
    private readonly creds: SmsProviderCredentials,
    private readonly timeoutMs = 10_000,
  ) {
    this.name = name;
  }

  async send(payload: SmsSendPayload): Promise<{ providerMessageId?: string }> {
    const authHeader = this.creds.authHeader || 'Authorization';
    const authValue = authHeader.toLowerCase() === 'authorization'
      ? `Bearer ${this.creds.apiKey}`
      : this.creds.apiKey;

    const res = await fetch(this.creds.apiUrl, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        [authHeader]: authValue,
        'Idempotency-Key': payload.idempotencyKey,
      },
      body: JSON.stringify({
        to: payload.to,
        message: payload.text,
        senderId: payload.senderId ?? this.creds.senderId,
        dltEntityId: payload.dltEntityId ?? this.creds.dltEntityId,
        dltTemplateId: payload.dltTemplateId ?? this.creds.dltTemplateId,
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    const json = (await res.json().catch(() => ({}))) as {
      id?: string;
      messageId?: string;
      sid?: string;
      request_id?: string;
      error?: string;
      message?: string;
    };

    if (!res.ok) {
      throw new Error(json.error ?? json.message ?? `SMS gateway returned HTTP ${res.status}`);
    }
    return { providerMessageId: json.messageId ?? json.id ?? json.sid ?? json.request_id };
  }
}

@Injectable()
export class SmsNotificationAdapter {
  constructor(
    private readonly db: DbService,
    private readonly crypto: CryptoService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async send(req: {
    tenantId: string;
    to?: string | null;
    text: string;
    dltTemplateId?: string;
    idempotencyKey: string;
  }): Promise<SmsDeliveryResult> {
    if (!req.to) {
      return {
        status: 'SKIPPED',
        providerName: 'sms',
        failureCode: 'NO_RECIPIENT_PHONE',
        failureReason: 'Recipient phone number is unavailable.',
      };
    }

    const normalized = normalizeWhatsappPhone(req.to);
    if (!normalized) {
      return {
        status: 'SKIPPED',
        providerName: 'sms',
        failureCode: 'INVALID_PHONE',
        failureReason: 'Recipient phone number could not be normalized to E.164.',
      };
    }

    const scope = { tenantId: req.tenantId, userId: '' };
    const cipher = await this.crypto.forTenant(scope);
    const phoneIndex = cipher.lookup('patients.phone_encrypted', normalized);

    const prep = await this.db.tenant(scope, async (tx) => {
      const suppressed = await tx.notificationSuppression.findUnique({
        where: {
          tenantId_channel_addressIndex: { tenantId: req.tenantId, channel: 'SMS', addressIndex: phoneIndex },
        },
        select: { reason: true },
      });
      if (suppressed) return { suppressed: suppressed.reason, account: null };
      const account = await tx.notificationProviderAccount.findUnique({
        where: { tenantId_channel: { tenantId: req.tenantId, channel: 'SMS' } },
        select: { id: true, providerType: true, isEnabled: true, credentialsEncrypted: true, senderAddress: true, dltEntityId: true },
      });
      return { suppressed: null, account };
    });

    if (prep.suppressed) {
      return {
        status: 'SUPPRESSED',
        providerName: 'sms',
        failureCode: 'RECIPIENT_SUPPRESSED',
        failureReason: `Recipient suppressed (${prep.suppressed}).`,
      };
    }

    if (prep.account && !prep.account.isEnabled) {
      return {
        status: 'SKIPPED',
        providerName: prep.account.providerType,
        failureCode: 'PROVIDER_DISABLED',
        failureReason: 'SMS notifications are disabled for this clinic.',
      };
    }

    let provider: SmsProvider | null = null;
    if (prep.account?.credentialsEncrypted) {
      try {
        const raw = cipher.decrypt(
          'notification_provider_accounts.credentials_encrypted',
          prep.account.id,
          prep.account.credentialsEncrypted,
        );
        const creds = JSON.parse(raw) as SmsProviderCredentials;
        if (!creds.apiUrl || !creds.apiKey) {
          throw new Error('Incomplete SMS gateway credentials');
        }
        assertSafeSmsUrl(creds.apiUrl, this.config.get('NODE_ENV', { infer: true }));
        provider = new HttpSmsProvider(prep.account.providerType || 'http_sms', {
          ...creds,
          senderId: creds.senderId ?? prep.account.senderAddress ?? undefined,
          dltEntityId: creds.dltEntityId ?? prep.account.dltEntityId ?? undefined,
        });
      } catch (err) {
        return {
          status: 'FAILED',
          providerName: prep.account.providerType || 'sms',
          failureCode: 'INVALID_CREDENTIALS',
          failureReason: sanitizeNotificationError(err),
        };
      }
    } else if (this.config.get('SMS_PROVIDER', { infer: true }) === 'http') {
      const apiUrl = this.config.get('SMS_API_URL', { infer: true });
      const apiKey = this.config.get('SMS_API_KEY', { infer: true });
      if (apiUrl && apiKey) {
        provider = new HttpSmsProvider('platform_http_sms', {
          apiUrl,
          apiKey,
          senderId: this.config.get('SMS_SENDER_ID', { infer: true }),
          dltEntityId: this.config.get('SMS_DLT_ENTITY_ID', { infer: true }),
        });
      }
    }

    if (!provider) {
      return {
        status: 'FAILED',
        providerName: 'sms',
        failureCode: 'SMS_NOT_CONFIGURED',
        failureReason: 'No SMS gateway provider is configured.',
      };
    }

    try {
      const result = await provider.send({
        to: normalized,
        text: req.text,
        dltTemplateId: req.dltTemplateId,
        idempotencyKey: req.idempotencyKey,
      });
      return {
        status: 'ACCEPTED',
        providerName: provider.name,
        providerMessageId: result.providerMessageId,
      };
    } catch (err) {
      return {
        status: 'FAILED',
        providerName: provider.name,
        failureCode: 'SMS_SEND_FAILED',
        failureReason: sanitizeNotificationError(err),
      };
    }
  }
}
