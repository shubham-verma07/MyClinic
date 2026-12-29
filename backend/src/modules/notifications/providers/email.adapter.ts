import { Inject, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../../config/env.js';
import { CryptoService } from '../../../crypto/crypto.service.js';
import { DbService } from '../../../database/db.service.js';
import { MAIL_TRANSPORT, SmtpTransport, type MailTransport } from '../../mail/mail.transport.js';
import { sanitizeNotificationError } from './template-renderer.js';

export interface EmailProviderCredentials {
  host: string;
  port: number;
  security: 'starttls' | 'tls' | 'none';
  user?: string;
  password?: string;
  from: string;
}

export interface EmailDeliveryResult {
  status: 'ACCEPTED' | 'SKIPPED' | 'SUPPRESSED' | 'FAILED';
  providerName: string;
  providerMessageId?: string;
  failureCode?: string;
  failureReason?: string;
}

export interface EmailSendRequest {
  tenantId: string;
  to?: string | null;
  subject: string;
  text: string;
  html: string;
}

@Injectable()
export class EmailNotificationAdapter {
  constructor(
    private readonly db: DbService,
    private readonly crypto: CryptoService,
    private readonly config: ConfigService<Env, true>,
    @Optional() @Inject(MAIL_TRANSPORT) private readonly platformTransport: MailTransport | null,
  ) {}

  async send(req: EmailSendRequest): Promise<EmailDeliveryResult> {
    const recipient = req.to?.trim().toLowerCase();
    if (!recipient || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
      return {
        status: 'SKIPPED',
        providerName: 'email',
        failureCode: 'NO_RECIPIENT_EMAIL',
        failureReason: 'Recipient email address is unavailable.',
      };
    }

    const scope = { tenantId: req.tenantId, userId: '' };
    const cipher = await this.crypto.forTenant(scope);
    const addrIndex = cipher.lookup('integration_secrets.value_encrypted', `email:${recipient}`);

    const prep = await this.db.tenant(scope, async (tx) => {
      const suppressed = await tx.notificationSuppression.findUnique({
        where: {
          tenantId_channel_addressIndex: { tenantId: req.tenantId, channel: 'EMAIL', addressIndex: addrIndex },
        },
        select: { reason: true },
      });
      if (suppressed) return { suppressed: suppressed.reason, account: null };
      const account = await tx.notificationProviderAccount.findUnique({
        where: { tenantId_channel: { tenantId: req.tenantId, channel: 'EMAIL' } },
        select: { id: true, providerType: true, isEnabled: true, credentialsEncrypted: true, senderAddress: true },
      });
      return { suppressed: null, account };
    });

    if (prep.suppressed) {
      return {
        status: 'SUPPRESSED',
        providerName: 'email',
        failureCode: 'RECIPIENT_SUPPRESSED',
        failureReason: `Recipient suppressed (${prep.suppressed}).`,
      };
    }

    let transport: MailTransport | null = this.platformTransport;
    let providerName = 'platform_smtp';

    if (prep.account && !prep.account.isEnabled) {
      return {
        status: 'SKIPPED',
        providerName: prep.account.providerType,
        failureCode: 'PROVIDER_DISABLED',
        failureReason: 'Email notifications are disabled for this clinic.',
      };
    }

    if (prep.account?.credentialsEncrypted) {
      try {
        const raw = cipher.decrypt(
          'notification_provider_accounts.credentials_encrypted',
          prep.account.id,
          prep.account.credentialsEncrypted,
        );
        const creds = JSON.parse(raw) as EmailProviderCredentials;
        if (!creds.host || !creds.from) {
          throw new Error('Incomplete SMTP credentials');
        }
        const proxy = this.config.get('SMTP_PROXY', { infer: true });
        transport = new SmtpTransport({
          host: creds.host,
          port: creds.port || 587,
          secure: creds.security === 'tls',
          requireTls: creds.security === 'starttls',
          user: creds.user,
          password: creds.password,
          from: creds.from,
          proxy,
        });
        providerName = prep.account.providerType || 'clinic_smtp';
      } catch (err) {
        return {
          status: 'FAILED',
          providerName: prep.account.providerType || 'clinic_smtp',
          failureCode: 'INVALID_CREDENTIALS',
          failureReason: sanitizeNotificationError(err),
        };
      }
    }

    if (!transport) {
      return {
        status: 'FAILED',
        providerName: 'email',
        failureCode: 'EMAIL_NOT_CONFIGURED',
        failureReason: 'No SMTP or transactional email provider is configured.',
      };
    }

    try {
      const msg = { to: recipient, subject: req.subject, text: req.text, html: req.html };
      const res = transport.sendWithResult
        ? await transport.sendWithResult(msg)
        : (await transport.send(msg), { messageId: undefined });
      return {
        status: 'ACCEPTED',
        providerName,
        providerMessageId: res.messageId,
      };
    } catch (err) {
      return {
        status: 'FAILED',
        providerName,
        failureCode: 'EMAIL_SEND_FAILED',
        failureReason: sanitizeNotificationError(err),
      };
    }
  }
}
