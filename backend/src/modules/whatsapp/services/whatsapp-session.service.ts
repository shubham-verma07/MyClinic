import { randomBytes, randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ClinicContext } from '../../../common/access.js';
import { AppError } from '../../../common/errors.js';
import type { Env } from '../../../config/env.js';
import { buildOpenWaWebhookUrl } from '../../../config/urls.js';
import { CryptoService } from '../../../crypto/crypto.service.js';
import { DbService } from '../../../database/db.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { OpenWaApiError, OpenWaClient, type OpenWaSessionResponse } from '../providers/openwa/openwa.client.js';
import {
  mapOpenWaSessionStatus,
  mapSessionToIntegrationStatus,
  OPENWA_SUBSCRIBED_EVENTS,
  sanitizeOpenWaSessionName,
} from '../providers/openwa/openwa.mapper.js';
import type { SessionStatusResult } from '../providers/whatsapp-provider.interface.js';
import { normalizeWhatsappPhone, sanitizeWhatsappError } from '../whatsapp.security.js';

/**
 * Manages self-hosted OpenWA session lifecycles, QR retrieval, webhook registration,
 * and health state per clinic without exposing gateway API keys or HMAC secrets.
 */
@Injectable()
export class WhatsappSessionService {
  private readonly logger = new Logger('WhatsappSessionService');

  constructor(
    private readonly db: DbService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<Env, true>,
    private readonly openwa: OpenWaClient,
  ) {}

  getWebhookUrl(): string {
    return buildOpenWaWebhookUrl({
      appPublicUrl: this.config.get('APP_PUBLIC_URL', { infer: true }),
      openwaWebhookBaseUrl: this.config.get('OPENWA_WEBHOOK_BASE_URL', { infer: true }),
      openwaWebhookPath: this.config.get('OPENWA_WEBHOOK_PATH', { infer: true }),
    });
  }

  private isOpenWaActive(): boolean {
    return this.config.get('WHATSAPP_PROVIDER', { infer: true }) === 'openwa';
  }

  async resolveSessionForSend(tenantId: string): Promise<{ accountId: string | null; sessionId: string }> {
    const scope = { tenantId, userId: '' };
    const account = await this.db.tenant(scope, (tx) =>
      tx.whatsappAccount.findFirst({
        where: { tenantId, provider: 'openwa' },
        orderBy: { createdAt: 'asc' },
        select: { id: true, openwaSessionId: true, status: true },
      }),
    );
    if (account?.openwaSessionId) {
      if (account.status === 'DISCONNECTED') {
        throw AppError.conflict('WHATSAPP_NOT_CONNECTED', 'OpenWA session is disconnected. Scan the QR code to reconnect.');
      }
      return { accountId: account.id, sessionId: account.openwaSessionId };
    }
    const envSession = this.config.get('OPENWA_SESSION_ID', { infer: true })?.trim();
    if (envSession) {
      return { accountId: account?.id ?? null, sessionId: envSession };
    }
    throw AppError.conflict('WHATSAPP_NOT_CONNECTED', 'OpenWA session is not initialized for this clinic yet.');
  }

  async getStatus(tenantId: string): Promise<SessionStatusResult> {
    if (!this.isOpenWaActive() || !this.openwa.isConfigured()) {
      return {
        provider: 'openwa',
        configured: false,
        status: 'DISCONNECTED',
        integrationStatus: 'DISCONNECTED',
        gatewayHealthy: false,
        lastError: this.isOpenWaActive()
          ? 'OPENWA_API_KEY is missing from backend configuration.'
          : 'OpenWA is not the active provider.',
      };
    }

    const health = await this.openwa.checkHealth();
    const account = await this.db.tenant({ tenantId, userId: '' }, (tx) =>
      tx.whatsappAccount.findFirst({
        where: { tenantId, provider: 'openwa' },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          openwaSessionId: true,
          openwaSessionName: true,
          displayPhone: true,
          status: true,
          lastError: true,
        },
      }),
    );

    const sessionId = account?.openwaSessionId ?? this.config.get('OPENWA_SESSION_ID', { infer: true })?.trim() ?? null;
    if (!sessionId) {
      return {
        provider: 'openwa',
        configured: true,
        status: 'DISCONNECTED',
        integrationStatus: 'DISCONNECTED',
        gatewayHealthy: health.ok,
        lastError: health.ok ? null : `OpenWA gateway health check failed (${health.status}).`,
      };
    }

    if (!health.ok) {
      return {
        provider: 'openwa',
        configured: true,
        status: 'DISCONNECTED',
        integrationStatus: 'ERROR',
        sessionId,
        sessionName: account?.openwaSessionName ?? null,
        displayPhone: account?.displayPhone === 'pending' ? null : account?.displayPhone ?? null,
        gatewayHealthy: false,
        lastError: `OpenWA gateway unreachable (${health.status}).`,
      };
    }

    try {
      const live = await this.openwa.getSession(sessionId);
      const mappedStatus = mapOpenWaSessionStatus(live.status);
      const integrationStatus = mapSessionToIntegrationStatus(mappedStatus);
      const displayPhone = live.phone ? (normalizeWhatsappPhone(live.phone) ?? live.phone) : null;
      let qrCode: string | null = null;
      if (mappedStatus === 'QR_READY') {
        try {
          qrCode = (await this.openwa.getQr(live.id)).qrCode;
        } catch {
          qrCode = null;
        }
      }

      if (account) {
        await this.syncAccountSnapshot(tenantId, account.id, live, mappedStatus);
        await this.ensureWebhookEventsSynced(tenantId, live.id, account.id);
      }

      return {
        provider: 'openwa',
        configured: true,
        status: mappedStatus,
        integrationStatus,
        sessionId: live.id,
        sessionName: live.name,
        displayPhone: displayPhone ?? (account?.displayPhone === 'pending' ? null : account?.displayPhone ?? null),
        pushName: live.pushName ?? null,
        qrCode,
        gatewayHealthy: true,
        lastError: live.lastError ? sanitizeWhatsappError(live.lastError) : null,
        capabilities: {
          interactiveButtons: false,
          interactiveList: false,
          polls: true,
        },
      };
    } catch (err) {
      if (err instanceof OpenWaApiError && err.statusCode === 404) {
        return {
          provider: 'openwa',
          configured: true,
          status: 'DISCONNECTED',
          integrationStatus: 'DISCONNECTED',
          sessionId,
          sessionName: account?.openwaSessionName ?? null,
          gatewayHealthy: true,
          lastError: 'Session no longer exists on OpenWA gateway. Click Connect / Start session to recreate it.',
        };
      }
      return {
        provider: 'openwa',
        configured: true,
        status: 'FAILED',
        integrationStatus: 'ERROR',
        sessionId,
        sessionName: account?.openwaSessionName ?? null,
        gatewayHealthy: true,
        lastError: sanitizeWhatsappError((err as Error).message || 'Failed to query OpenWA session'),
      };
    }
  }

  /** Creates (if needed), registers webhook on, and starts an OpenWA session for a clinic. */
  async initializeSession(tenantId: string, ctx?: ClinicContext, requestedName?: string): Promise<SessionStatusResult> {
    if (!this.isOpenWaActive()) {
      throw AppError.conflict('OPENWA_PROVIDER_INACTIVE', 'Set WHATSAPP_PROVIDER=openwa to initialize OpenWA sessions.');
    }
    if (!this.openwa.isConfigured()) {
      throw AppError.conflict('OPENWA_NOT_CONFIGURED', 'OPENWA_BASE_URL and OPENWA_API_KEY must be configured on the server.');
    }

    const scope = { tenantId, userId: ctx?.userId ?? '' };
    const cipher = await this.crypto.forTenant(scope);

    const existing = await this.db.tenant(scope, async (tx) => {
      const clinic = await tx.clinic.findUnique({ where: { id: tenantId }, select: { slug: true } });
      const account = await tx.whatsappAccount.findFirst({
        where: { tenantId },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          provider: true,
          openwaSessionId: true,
          openwaSessionName: true,
          openwaWebhookId: true,
          webhookSecretEncrypted: true,
        },
      });
      return { clinicSlug: clinic?.slug ?? tenantId.slice(0, 8), account };
    });

    const desiredName = sanitizeOpenWaSessionName(
      requestedName?.trim()
      || existing.account?.openwaSessionName
      || this.config.get('OPENWA_SESSION_ID', { infer: true })?.trim()
      || `docdin-${existing.clinicSlug}`,
    );

    let session: OpenWaSessionResponse | null = null;
    if (existing.account?.openwaSessionId) {
      try {
        session = await this.openwa.getSession(existing.account.openwaSessionId);
      } catch (err) {
        if (!(err instanceof OpenWaApiError && err.statusCode === 404)) throw err;
      }
    }

    if (!session) {
      const allSessions = await this.openwa.listSessions().catch(() => [] as OpenWaSessionResponse[]);
      session = allSessions.find((s) => s.name === desiredName || s.id === desiredName) ?? null;
    }

    if (!session) {
      session = await this.openwa.createSession(desiredName, {
        autoRejectCalls: false,
        maxReconnectAttempts: 10,
        reconnectBaseDelay: 5000,
      });
    }

    // Ensure HMAC webhook secret exists (prefer platform secret when set, otherwise per-clinic random secret).
    const accountId = existing.account?.id ?? randomUUID();
    const webhookSecret = this.resolveWebhookSecret(accountId, existing.account?.webhookSecretEncrypted ?? null, cipher);
    const webhookSecretEncrypted = cipher.encrypt('whatsapp_accounts.webhook_secret_encrypted', accountId, webhookSecret);
    const webhookUrl = this.getWebhookUrl();

    const webhookId = await this.ensureWebhookRegistered(
      session.id,
      existing.account?.openwaWebhookId ?? null,
      webhookUrl,
      webhookSecret,
    );

    // Start session when newly created ('created') or previously disconnected/failed.
    const preStatus = mapOpenWaSessionStatus(session.status);
    if (session.status.toLowerCase() === 'created' || preStatus === 'DISCONNECTED' || preStatus === 'FAILED') {
      try {
        session = await this.openwa.startSession(session.id);
      } catch (err) {
        this.logger.warn(`OpenWA startSession returned error for ${session.id}: ${sanitizeWhatsappError((err as Error).message)}`);
        session = await this.openwa.getSession(session.id).catch(() => session!);
      }
    }

    const mappedStatus = mapOpenWaSessionStatus(session.status);
    const integrationStatus = mapSessionToIntegrationStatus(mappedStatus);
    const displayPhone = session.phone ? (normalizeWhatsappPhone(session.phone) ?? session.phone).slice(0, 20) : 'pending';
    const now = new Date();

    await this.db.tenant(scope, async (tx) => {
      const data = {
        provider: 'openwa',
        wabaId: 'openwa',
        phoneNumberId: `owa:${session!.id}`.slice(0, 64),
        displayPhone,
        openwaSessionId: session!.id,
        openwaSessionName: session!.name,
        openwaWebhookId: webhookId,
        webhookSecretEncrypted,
        encryptionKeyVersion: cipher.activeVersion,
        status: integrationStatus,
        lastError: session!.lastError ? sanitizeWhatsappError(session!.lastError) : null,
        ...(mappedStatus === 'CONNECTED' ? { connectedAt: now, disconnectedAt: null } : {}),
      };

      if (existing.account) {
        await tx.whatsappAccount.update({ where: { id: existing.account.id }, data });
      } else {
        await tx.whatsappAccount.create({ data: { id: accountId, tenantId, ...data } });
      }

      if (ctx) {
        await this.audit.record(tx, ctx, {
          action: 'whatsapp.openwa_session_started',
          entityType: 'whatsapp_account',
          entityId: accountId,
          tenantId,
          metadata: { sessionId: session!.id, sessionName: session!.name, status: integrationStatus },
        });
      }
    });

    let qrCode: string | null = null;
    if (mappedStatus === 'QR_READY' || mappedStatus === 'INITIALIZING') {
      try {
        qrCode = (await this.openwa.getQr(session.id)).qrCode;
      } catch {
        qrCode = null;
      }
    }

    return {
      provider: 'openwa',
      configured: true,
      status: mappedStatus,
      integrationStatus,
      sessionId: session.id,
      sessionName: session.name,
      displayPhone: displayPhone === 'pending' ? null : displayPhone,
      pushName: session.pushName ?? null,
      qrCode,
      gatewayHealthy: true,
      lastError: session.lastError ? sanitizeWhatsappError(session.lastError) : null,
    };
  }

  async getQrCode(ctx: ClinicContext): Promise<{ status: string; qrCode: string | null; sessionId: string | null }> {
    const status = await this.getStatus(ctx.tenantId);
    if (!status.sessionId) {
      return { status: status.status, qrCode: null, sessionId: null };
    }
    if (status.status === 'CONNECTED') {
      return { status: 'CONNECTED', qrCode: null, sessionId: status.sessionId };
    }
    if (status.qrCode) {
      return { status: status.status, qrCode: status.qrCode, sessionId: status.sessionId };
    }
    try {
      const qr = await this.openwa.getQr(status.sessionId);
      return { status: mapOpenWaSessionStatus(qr.status), qrCode: qr.qrCode, sessionId: status.sessionId };
    } catch (err) {
      if (err instanceof OpenWaApiError && (err.statusCode === 404 || err.statusCode === 409 || err.statusCode === 400)) {
        return { status: status.status, qrCode: null, sessionId: status.sessionId };
      }
      throw err;
    }
  }

  async disconnect(tenantId: string, options?: { logout?: boolean; ctx?: ClinicContext }): Promise<void> {
    const scope = { tenantId, userId: options?.ctx?.userId ?? '' };
    const account = await this.db.tenant(scope, (tx) =>
      tx.whatsappAccount.findFirst({
        where: { tenantId, provider: 'openwa' },
        select: { id: true, openwaSessionId: true, openwaWebhookId: true },
      }),
    );
    if (!account) return;

    if (account.openwaSessionId && this.openwa.isConfigured()) {
      if (options?.logout) {
        if (account.openwaWebhookId) {
          await this.openwa.deleteWebhook(account.openwaSessionId, account.openwaWebhookId).catch(() => undefined);
        }
        await this.openwa.logoutSession(account.openwaSessionId).catch(() => undefined);
      } else {
        await this.openwa.stopSession(account.openwaSessionId).catch(() => undefined);
      }
    }

    await this.db.tenant(scope, async (tx) => {
      await tx.whatsappAccount.update({
        where: { id: account.id },
        data: {
          status: 'DISCONNECTED',
          disconnectedAt: new Date(),
          lastError: null,
          ...(options?.logout ? { openwaWebhookId: null, displayPhone: 'pending' } : {}),
        },
      });
      if (options?.ctx) {
        await this.audit.record(tx, options.ctx, {
          action: options.logout ? 'whatsapp.openwa_logged_out' : 'whatsapp.disconnected',
          entityType: 'whatsapp_account',
          entityId: account.id,
          tenantId,
        });
      }
    });
  }

  private resolveWebhookSecret(
    accountId: string,
    encrypted: Uint8Array | null,
    cipher: Awaited<ReturnType<CryptoService['forTenant']>>,
  ): string {
    const envSecret = this.config.get('OPENWA_WEBHOOK_SECRET', { infer: true })?.trim();
    if (encrypted) {
      try {
        return cipher.decrypt('whatsapp_accounts.webhook_secret_encrypted', accountId, encrypted);
      } catch {
        // Fall through to env secret or fresh random secret if rekeying failed.
      }
    }
    return envSecret && envSecret.length >= 16 ? envSecret : randomBytes(24).toString('hex');
  }

  private async ensureWebhookRegistered(
    sessionId: string,
    existingWebhookId: string | null,
    webhookUrl: string,
    secret: string,
  ): Promise<string | null> {
    try {
      const existingHooks = await this.openwa.listWebhooks(sessionId);
      const match = existingHooks.find((w) => w.id === existingWebhookId || w.url === webhookUrl);
      const events = [...OPENWA_SUBSCRIBED_EVENTS];
      if (match) {
        const updated = await this.openwa.updateWebhook(sessionId, match.id, {
          url: webhookUrl,
          events,
          secret,
          active: true,
          retryCount: 3,
        });
        return updated.id;
      }
      const created = await this.openwa.createWebhook(sessionId, {
        url: webhookUrl,
        events,
        secret,
        retryCount: 3,
      });
      return created.id;
    } catch (err) {
      this.logger.warn(`Could not register OpenWA webhook automatically: ${sanitizeWhatsappError((err as Error).message)}`);
      return existingWebhookId;
    }
  }

  private async ensureWebhookEventsSynced(tenantId: string, sessionId: string, accountId: string): Promise<void> {
    try {
      const account = await this.db.tenant({ tenantId, userId: '' }, (tx) =>
        tx.whatsappAccount.findUnique({
          where: { id: accountId },
          select: { openwaWebhookId: true },
        }),
      );
      const hooks = await this.openwa.listWebhooks(sessionId);
      const webhookUrl = this.getWebhookUrl();
      const match = hooks.find((w) => w.id === account?.openwaWebhookId || w.url === webhookUrl);
      if (!match) return;
      const missing = OPENWA_SUBSCRIBED_EVENTS.some((ev) => !match.events.includes(ev));
      if (!missing) return;
      const mergedEvents = [...new Set([...match.events, ...OPENWA_SUBSCRIBED_EVENTS])];
      await this.openwa.updateWebhook(sessionId, match.id, { events: mergedEvents, active: true });
      this.logger.log(`Updated OpenWA webhook ${match.id} to include required events.`);
    } catch (err) {
      this.logger.debug(`Skipped OpenWA webhook event sync: ${sanitizeWhatsappError((err as Error).message)}`);
    }
  }

  private async syncAccountSnapshot(
    tenantId: string,
    accountId: string,
    live: OpenWaSessionResponse,
    mappedStatus: ReturnType<typeof mapOpenWaSessionStatus>,
  ): Promise<void> {
    const integrationStatus = mapSessionToIntegrationStatus(mappedStatus);
    const displayPhone = live.phone ? (normalizeWhatsappPhone(live.phone) ?? live.phone).slice(0, 20) : undefined;
    await this.db.tenant({ tenantId, userId: '' }, (tx) =>
      tx.whatsappAccount.update({
        where: { id: accountId },
        data: {
          status: integrationStatus,
          ...(displayPhone ? { displayPhone } : {}),
          ...(mappedStatus === 'CONNECTED' ? { connectedAt: new Date(), disconnectedAt: null, lastError: null } : {}),
          ...(live.lastError ? { lastError: sanitizeWhatsappError(live.lastError) } : {}),
        },
      }),
    ).catch(() => undefined);
  }
}
