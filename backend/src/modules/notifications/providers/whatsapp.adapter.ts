import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppError } from '../../../common/errors.js';
import type { Env } from '../../../config/env.js';
import { CryptoService } from '../../../crypto/crypto.service.js';
import { DbService } from '../../../database/db.service.js';
import { OpenWaApiError } from '../../whatsapp/providers/openwa/openwa.client.js';
import { WhatsappApiError } from '../../whatsapp/whatsapp.client.js';
import { normalizeWhatsappPhone } from '../../whatsapp/whatsapp.security.js';
import { WhatsappService } from '../../whatsapp/whatsapp.service.js';
import { sanitizeNotificationError } from './template-renderer.js';

export interface WhatsappDeliveryResult {
  status: 'ACCEPTED' | 'SKIPPED' | 'SUPPRESSED' | 'FAILED';
  providerName: string;
  providerMessageId?: string;
  failureCode?: string;
  failureReason?: string;
}

/**
 * Wraps `WhatsappService` so credentials, consent checks, suppression, and message
 * ledger stay centralized across both OpenWA (active) and future Meta Cloud API.
 */
@Injectable()
export class WhatsappNotificationAdapter {
  constructor(
    private readonly db: DbService,
    private readonly crypto: CryptoService,
    private readonly whatsapp: WhatsappService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async send(req: {
    tenantId: string;
    patientId?: string;
    appointmentId?: string;
    to?: string | null;
    templateName?: string | null;
    renderedBodyText?: string;
    templateApprovalStatus: string;
    variables: Record<string, string>;
    idempotencyKey: string;
  }): Promise<WhatsappDeliveryResult> {
    const activeProvider = this.config.get('WHATSAPP_PROVIDER', { infer: true });
    const isOpenWa = activeProvider === 'openwa';
    const providerName = isOpenWa ? 'openwa' : 'whatsapp_cloud_api';

    if (!isOpenWa) {
      if (req.templateApprovalStatus !== 'APPROVED') {
        return {
          status: 'SKIPPED',
          providerName,
          failureCode: 'TEMPLATE_NOT_APPROVED',
          failureReason: 'WhatsApp template is not marked APPROVED (Meta approval required).',
        };
      }

      if (!req.templateName) {
        return {
          status: 'SKIPPED',
          providerName,
          failureCode: 'WHATSAPP_TEMPLATE_MISSING',
          failureReason: 'No Meta WhatsApp template name is linked to this template.',
        };
      }
    }

    if (!req.to) {
      return {
        status: 'SKIPPED',
        providerName,
        failureCode: 'NO_RECIPIENT_PHONE',
        failureReason: 'Recipient phone number is unavailable.',
      };
    }

    const normalized = normalizeWhatsappPhone(req.to);
    if (!normalized) {
      return {
        status: 'SKIPPED',
        providerName,
        failureCode: 'INVALID_PHONE',
        failureReason: 'Recipient phone number could not be normalized to E.164.',
      };
    }

    const scope = { tenantId: req.tenantId, userId: '' };
    const cipher = await this.crypto.forTenant(scope);
    const phoneIndex = cipher.lookup('patients.phone_encrypted', normalized);

    const suppressed = await this.db.tenant(scope, (tx) =>
      tx.notificationSuppression.findUnique({
        where: {
          tenantId_channel_addressIndex: { tenantId: req.tenantId, channel: 'WHATSAPP', addressIndex: phoneIndex },
        },
        select: { reason: true },
      }),
    );
    if (suppressed) {
      return {
        status: 'SUPPRESSED',
        providerName,
        failureCode: 'RECIPIENT_SUPPRESSED',
        failureReason: `Recipient suppressed (${suppressed.reason}).`,
      };
    }

    try {
      const sent = await this.whatsapp.sendTemplate({
        tenantId: req.tenantId,
        patientId: req.patientId,
        appointmentId: req.appointmentId,
        to: normalized,
        template: req.templateName ?? 'appointment_notification',
        renderedText: req.renderedBodyText,
        variables: req.variables,
        idempotencyKey: req.idempotencyKey,
      });
      // HTTP acceptance means ACCEPTED, not DELIVERED (provider webhooks confirm DELIVERED/READ).
      return {
        status: 'ACCEPTED',
        providerName,
        providerMessageId: sent.providerMessageId,
      };
    } catch (err) {
      if (err instanceof AppError) {
        if (err.code === 'NO_MESSAGE_CONSENT' || err.code === 'WHATSAPP_NOT_CONNECTED' || err.code === 'META_PROVIDER_INACTIVE') {
          return {
            status: 'SKIPPED',
            providerName,
            failureCode: err.code,
            failureReason: err.message,
          };
        }
        return {
          status: 'FAILED',
          providerName,
          failureCode: err.code,
          failureReason: sanitizeNotificationError(err),
        };
      }
      if (err instanceof OpenWaApiError || err instanceof WhatsappApiError) {
        return {
          status: 'FAILED',
          providerName,
          failureCode: err.errorCode,
          failureReason: sanitizeNotificationError(err),
        };
      }
      return {
        status: 'FAILED',
        providerName,
        failureCode: 'WHATSAPP_SEND_FAILED',
        failureReason: sanitizeNotificationError(err),
      };
    }
  }
}
