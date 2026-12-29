import { randomBytes, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ClinicContext } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import { toPage, toSkipTake } from '../../common/pagination.js';
import type { Env } from '../../config/env.js';
import { buildWhatsappWebhookUrl } from '../../config/urls.js';
import { CryptoService } from '../../crypto/crypto.service.js';
import { DbService } from '../../database/db.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { AuditService } from '../audit/audit.service.js';
import { computeOutboxBackoffMs } from '../appointments/appointments-worker.js';
import type { WhatsappMessenger } from '../integrations/whatsapp/whatsapp.port.js';
import { isConsented } from '../privacy/consent.js';
import { WhatsappApiError, WhatsappClient } from './whatsapp.client.js';
import type { ConfigureWhatsappDto, SendWhatsappTestDto, WhatsappMessageQuery } from './whatsapp.dto.js';
import { hashVerifyToken, normalizeWhatsappPhone, phoneLast4, sanitizeWhatsappError } from './whatsapp.security.js';

const BATCH = 50;
const STALE_LOCK_MS = 5 * 60_000;

export interface WhatsappWorkerResult {
  sent: number;
  skippedNoConsent: number;
  failed: number;
  dead: number;
}

@Injectable()
export class WhatsappService implements WhatsappMessenger {
  constructor(
    private readonly db: DbService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    private readonly client: WhatsappClient,
    private readonly config: ConfigService<Env, true>,
  ) {}

  private getPlatformEnvConfig() {
    if (this.config.get('WHATSAPP_PROVIDER', { infer: true }) !== 'meta') return null;
    const accessToken = this.config.get('WHATSAPP_ACCESS_TOKEN', { infer: true });
    const phoneNumberId = this.config.get('WHATSAPP_PHONE_NUMBER_ID', { infer: true });
    const wabaId = this.config.get('WHATSAPP_BUSINESS_ACCOUNT_ID', { infer: true });
    const apiVersion = this.config.get('WHATSAPP_API_VERSION', { infer: true }) || 'v25.0';
    const appSecret = this.config.get('WHATSAPP_APP_SECRET', { infer: true });
    const verifyToken = this.config.get('WHATSAPP_WEBHOOK_VERIFY_TOKEN', { infer: true });
    if (!accessToken || !phoneNumberId || !wabaId) return null;
    return { accessToken, phoneNumberId, wabaId, apiVersion, appSecret, verifyToken };
  }

  getStatus(ctx: ClinicContext) {
    const webhookUrl = buildWhatsappWebhookUrl({
      appPublicUrl: this.config.get('APP_PUBLIC_URL', { infer: true }),
      whatsappWebhookBaseUrl: this.config.get('WHATSAPP_WEBHOOK_BASE_URL', { infer: true }),
      whatsappWebhookPath: this.config.get('WHATSAPP_WEBHOOK_PATH', { infer: true }),
    });
    const platformConfig = this.getPlatformEnvConfig();
    return this.db.tenant(ctx, async (tx) => {
      const account = await tx.whatsappAccount.findFirst({
        where: { tenantId: ctx.tenantId },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          wabaId: true,
          phoneNumberId: true,
          displayPhone: true,
          apiVersion: true,
          status: true,
          webhookVerifiedAt: true,
          lastMessageAt: true,
          lastError: true,
          connectedAt: true,
          disconnectedAt: true,
          accessTokenEncrypted: true,
          appSecretEncrypted: true,
          verifyTokenHash: true,
          updatedAt: true,
        },
      });
      if (!account) {
        if (platformConfig) {
          return {
            configured: true,
            source: 'env' as const,
            webhookUrl,
            account: {
              id: 'env-default',
              wabaId: platformConfig.wabaId,
              phoneNumberId: platformConfig.phoneNumberId,
              displayPhone: 'Platform default (.env)',
              apiVersion: platformConfig.apiVersion,
              status: 'CONNECTED' as const,
              hasAccessToken: true,
              hasAppSecret: Boolean(platformConfig.appSecret),
              hasVerifyToken: Boolean(platformConfig.verifyToken),
              webhookVerifiedAt: null,
              lastMessageAt: null,
              lastError: null,
              connectedAt: null,
              disconnectedAt: null,
              updatedAt: null,
            },
          };
        }
        return {
          configured: false,
          webhookUrl,
          account: null,
        };
      }
      return {
        configured: Boolean(account.accessTokenEncrypted && account.appSecretEncrypted),
        source: 'clinic' as const,
        webhookUrl,
        account: {
          id: account.id,
          wabaId: account.wabaId,
          phoneNumberId: account.phoneNumberId,
          displayPhone: account.displayPhone,
          apiVersion: account.apiVersion,
          status: account.status,
          hasAccessToken: Boolean(account.accessTokenEncrypted),
          hasAppSecret: Boolean(account.appSecretEncrypted),
          hasVerifyToken: Boolean(account.verifyTokenHash),
          webhookVerifiedAt: account.webhookVerifiedAt,
          lastMessageAt: account.lastMessageAt,
          lastError: account.lastError,
          connectedAt: account.connectedAt,
          disconnectedAt: account.disconnectedAt,
          updatedAt: account.updatedAt,
        },
      };
    });
  }

  async configure(ctx: ClinicContext, dto: ConfigureWhatsappDto) {
    const normalizedPhone = normalizeWhatsappPhone(dto.displayPhone);
    if (!normalizedPhone) {
      throw AppError.badRequest('INVALID_PHONE', 'Enter a valid WhatsApp business phone number.');
    }
    const cipher = await this.crypto.forTenant(ctx);

    let generatedVerifyToken: string | undefined;
    const rawVerifyToken = dto.verifyToken ?? (dto.rotateVerifyToken ? (generatedVerifyToken = randomBytes(24).toString('base64url')) : undefined);
    const verifyTokenHash = rawVerifyToken ? hashVerifyToken(rawVerifyToken) : undefined;

    try {
      const saved = await this.db.tenant(ctx, async (tx) => {
        const existing = await tx.whatsappAccount.findFirst({
          where: { tenantId: ctx.tenantId },
          orderBy: { createdAt: 'asc' },
          select: { id: true, phoneNumberId: true, accessTokenEncrypted: true, appSecretEncrypted: true, verifyTokenHash: true, connectedAt: true },
        });
        const id = existing?.id ?? randomUUID();
        const accessTokenEncrypted = dto.accessToken
          ? cipher.encrypt('whatsapp_accounts.access_token_encrypted', id, dto.accessToken.trim())
          : undefined;
        const appSecretEncrypted = dto.appSecret
          ? cipher.encrypt('whatsapp_accounts.app_secret_encrypted', id, dto.appSecret.trim())
          : undefined;

        const hasToken = Boolean(accessTokenEncrypted ?? existing?.accessTokenEncrypted);
        const hasSecret = Boolean(appSecretEncrypted ?? existing?.appSecretEncrypted);
        const nextStatus = hasToken && hasSecret ? 'CONNECTED' : 'PENDING';
        const now = new Date();

        const row = existing
          ? await tx.whatsappAccount.update({
            where: { id: existing.id },
            data: {
              wabaId: dto.wabaId.trim(),
              phoneNumberId: dto.phoneNumberId.trim(),
              displayPhone: normalizedPhone,
              ...(dto.apiVersion ? { apiVersion: dto.apiVersion } : {}),
              ...(accessTokenEncrypted ? { accessTokenEncrypted } : {}),
              ...(appSecretEncrypted ? { appSecretEncrypted } : {}),
              ...(verifyTokenHash ? { verifyTokenHash } : {}),
              ...(verifyTokenHash || dto.phoneNumberId.trim() !== existing.phoneNumberId ? { webhookVerifiedAt: null } : {}),
              encryptionKeyVersion: cipher.activeVersion,
              status: nextStatus,
              lastError: null,
              connectedAt: nextStatus === 'CONNECTED' ? (existing.connectedAt ?? now) : existing.connectedAt,
              disconnectedAt: nextStatus === 'CONNECTED' ? null : undefined,
            },
            select: { id: true, status: true, phoneNumberId: true, displayPhone: true, wabaId: true, apiVersion: true },
          })
          : await tx.whatsappAccount.create({
            data: {
              id,
              tenantId: ctx.tenantId,
              wabaId: dto.wabaId.trim(),
              phoneNumberId: dto.phoneNumberId.trim(),
              displayPhone: normalizedPhone,
              apiVersion: dto.apiVersion ?? this.config.get('WHATSAPP_API_VERSION', { infer: true }) ?? 'v25.0',
              accessTokenEncrypted,
              appSecretEncrypted,
              verifyTokenHash,
              encryptionKeyVersion: cipher.activeVersion,
              status: nextStatus,
              connectedAt: nextStatus === 'CONNECTED' ? now : null,
            },
            select: { id: true, status: true, phoneNumberId: true, displayPhone: true, wabaId: true, apiVersion: true },
          });

        await this.audit.record(tx, ctx, {
          action: 'whatsapp.configured',
          entityType: 'whatsapp_account',
          entityId: row.id,
          tenantId: ctx.tenantId,
          metadata: {
            status: row.status,
            phoneNumberId: row.phoneNumberId,
            apiVersion: row.apiVersion,
            rotatedVerifyToken: Boolean(verifyTokenHash),
          },
        });
        return row;
      });
      return {
        ...saved,
        ...(generatedVerifyToken ? { verifyToken: generatedVerifyToken } : {}),
      };
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') {
        throw AppError.conflict('PHONE_NUMBER_ID_TAKEN', 'This WhatsApp Phone Number ID is already connected to another clinic.');
      }
      throw err;
    }
  }

  async disconnect(ctx: ClinicContext): Promise<void> {
    await this.db.tenant(ctx, async (tx) => {
      const account = await tx.whatsappAccount.findFirst({ where: { tenantId: ctx.tenantId }, select: { id: true } });
      if (!account) return;
      await tx.whatsappAccount.update({
        where: { id: account.id },
        data: {
          accessTokenEncrypted: null,
          appSecretEncrypted: null,
          verifyTokenHash: null,
          status: 'DISCONNECTED',
          disconnectedAt: new Date(),
          lastError: null,
        },
      });
      await this.audit.record(tx, ctx, {
        action: 'whatsapp.disconnected',
        entityType: 'whatsapp_account',
        entityId: account.id,
        tenantId: ctx.tenantId,
      });
    });
  }

  listMessages(ctx: ClinicContext, q: WhatsappMessageQuery) {
    const where: Prisma.WhatsappMessageWhereInput = {
      tenantId: ctx.tenantId,
      ...(q.direction ? { direction: q.direction } : {}),
      ...(q.status ? { status: q.status } : {}),
    };
    return this.db.tenant(ctx, async (tx) => {
      const total = await tx.whatsappMessage.count({ where });
      const rows = await tx.whatsappMessage.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        ...toSkipTake(q),
        select: {
          id: true,
          patientId: true,
          appointmentId: true,
          providerMessageId: true,
          direction: true,
          messageType: true,
          templateName: true,
          phoneLast4: true,
          summary: true,
          status: true,
          errorCode: true,
          errorMessage: true,
          createdAt: true,
          patient: { select: { fullName: true } },
        },
      });
      return toPage(
        rows.map(({ patient, ...r }) => ({ ...r, patientName: patient?.fullName ?? null })),
        total,
        q,
      );
    });
  }

  async sendTestMessage(ctx: ClinicContext, dto: SendWhatsappTestDto) {
    const cipher = await this.crypto.forTenant(ctx);
    const patient = await this.db.tenant(ctx, async (tx) => {
      const row = await tx.patient.findFirst({
        where: { id: dto.patientId, tenantId: ctx.tenantId, erasedAt: null },
        select: { id: true, phoneEncrypted: true },
      });
      if (!row) throw AppError.notFound('Patient');
      if (!row.phoneEncrypted) throw AppError.badRequest('PHONE_REQUIRED', 'This patient has no phone number on file.');
      const allowed = await isConsented(tx, ctx.tenantId, row.id, 'APPOINTMENT_MESSAGES');
      if (!allowed) {
        throw AppError.conflict('NO_MESSAGE_CONSENT', 'Patient has not granted APPOINTMENT_MESSAGES consent.');
      }
      return { id: row.id, phone: cipher.decrypt('patients.phone_encrypted', row.id, row.phoneEncrypted) };
    });

    return this.sendTemplate({
      tenantId: ctx.tenantId,
      patientId: patient.id,
      to: patient.phone,
      template: dto.template,
      variables: dto.variables ?? {},
      idempotencyKey: `manual:${dto.patientId}:${Date.now()}`,
    });
  }

  async sendTemplate(message: {
    tenantId: string;
    to: string;
    template: string;
    variables: Record<string, string>;
    idempotencyKey: string;
    patientId?: string;
    appointmentId?: string;
  }): Promise<{ providerMessageId: string }> {
    const scope = { tenantId: message.tenantId, userId: '' };
    const normalized = normalizeWhatsappPhone(message.to);
    if (!normalized) throw AppError.badRequest('INVALID_PHONE', 'Invalid recipient phone number.');

    const cipher = await this.crypto.forTenant(scope);
    const platformConfig = this.getPlatformEnvConfig();
    const preparedSend = await this.db.tenant(scope, async (tx) => {
      const account = await tx.whatsappAccount.findFirst({
        where: { tenantId: message.tenantId, status: 'CONNECTED' },
        select: { id: true, phoneNumberId: true, apiVersion: true, accessTokenEncrypted: true },
      });

      const phoneIndex = cipher.lookup('patients.phone_encrypted', normalized);
      const suppressed = await tx.notificationSuppression.findUnique({
        where: { tenantId_channel_addressIndex: { tenantId: message.tenantId, channel: 'WHATSAPP', addressIndex: phoneIndex } },
        select: { reason: true },
      });
      if (suppressed) {
        throw AppError.conflict('NO_MESSAGE_CONSENT', `Recipient is suppressed (${suppressed.reason}).`);
      }

      if (account?.accessTokenEncrypted) {
        if (message.patientId) {
          const consented = await isConsented(tx, message.tenantId, message.patientId, 'APPOINTMENT_MESSAGES');
          if (!consented) {
            await tx.whatsappMessage.create({
              data: {
                tenantId: message.tenantId,
                accountId: account.id,
                patientId: message.patientId,
                appointmentId: message.appointmentId,
                direction: 'OUTBOUND',
                messageType: 'TEMPLATE',
                templateName: message.template,
                phoneIndex,
                phoneLast4: phoneLast4(normalized),
                summary: `Skipped template ${message.template}: no active consent`,
                status: 'SKIPPED_NO_CONSENT',
              },
            });
            throw AppError.conflict('NO_MESSAGE_CONSENT', 'Patient has not granted APPOINTMENT_MESSAGES consent.');
          }
        }

        const logRow = await tx.whatsappMessage.create({
          data: {
            tenantId: message.tenantId,
            accountId: account.id,
            patientId: message.patientId,
            appointmentId: message.appointmentId,
            direction: 'OUTBOUND',
            messageType: 'TEMPLATE',
            templateName: message.template,
            phoneIndex,
            phoneLast4: phoneLast4(normalized),
            summary: `Template: ${message.template}`,
            status: 'QUEUED',
          },
          select: { id: true },
        });
        return {
          accountId: account.id,
          phoneNumberId: account.phoneNumberId,
          apiVersion: account.apiVersion,
          accessToken: cipher.decrypt('whatsapp_accounts.access_token_encrypted', account.id, account.accessTokenEncrypted),
          logId: logRow.id,
        };
      }

      if (platformConfig) {
        if (message.patientId) {
          const consented = await isConsented(tx, message.tenantId, message.patientId, 'APPOINTMENT_MESSAGES');
          if (!consented) {
            await tx.whatsappMessage.create({
              data: {
                tenantId: message.tenantId,
                accountId: null,
                patientId: message.patientId,
                appointmentId: message.appointmentId,
                direction: 'OUTBOUND',
                messageType: 'TEMPLATE',
                templateName: message.template,
                phoneIndex,
                phoneLast4: phoneLast4(normalized),
                summary: `Skipped template ${message.template}: no active consent`,
                status: 'SKIPPED_NO_CONSENT',
              },
            });
            throw AppError.conflict('NO_MESSAGE_CONSENT', 'Patient has not granted APPOINTMENT_MESSAGES consent.');
          }
        }
        const logRow = await tx.whatsappMessage.create({
          data: {
            tenantId: message.tenantId,
            accountId: null,
            patientId: message.patientId,
            appointmentId: message.appointmentId,
            direction: 'OUTBOUND',
            messageType: 'TEMPLATE',
            templateName: message.template,
            phoneIndex,
            phoneLast4: phoneLast4(normalized),
            summary: `Template: ${message.template}`,
            status: 'QUEUED',
          },
          select: { id: true },
        });
        return {
          accountId: null as string | null,
          phoneNumberId: platformConfig.phoneNumberId,
          apiVersion: platformConfig.apiVersion,
          accessToken: platformConfig.accessToken,
          logId: logRow.id as string | null,
        };
      }

      throw AppError.conflict('WHATSAPP_NOT_CONNECTED', 'WhatsApp Business Cloud API is not connected for this clinic.');
    });

    try {
      const result = await this.client.sendTemplate({
        apiVersion: preparedSend.apiVersion,
        phoneNumberId: preparedSend.phoneNumberId,
        accessToken: preparedSend.accessToken,
        to: normalized,
        template: message.template,
        variables: message.variables,
      });
      if (preparedSend.logId) {
        await this.db.tenant(scope, async (tx) => {
          await tx.whatsappMessage.update({
            where: { id: preparedSend.logId! },
            data: { status: 'SENT', providerMessageId: result.providerMessageId },
          });
          if (preparedSend.accountId) {
            await tx.whatsappAccount.update({
              where: { id: preparedSend.accountId },
              data: { lastMessageAt: new Date(), lastError: null },
            });
          }
        });
      }
      return result;
    } catch (err) {
      const errorCode = err instanceof WhatsappApiError ? err.errorCode : 'SEND_FAILED';
      const errorMessage = sanitizeWhatsappError((err as Error).message || 'WhatsApp send failed');
      if (preparedSend.logId) {
        await this.db.tenant(scope, async (tx) => {
          await tx.whatsappMessage.update({
            where: { id: preparedSend.logId! },
            data: { status: 'FAILED', errorCode, errorMessage },
          });
          if (preparedSend.accountId) {
            await tx.whatsappAccount.update({
              where: { id: preparedSend.accountId },
              data: { lastError: errorMessage },
            });
          }
        });
      }
      throw err;
    }
  }
}

/** Dispatches due WHATSAPP outbox rows one clinic at a time under restricted RLS scope. */
export async function runWhatsappWorkerTick(
  db: DbService,
  crypto: CryptoService,
  client: WhatsappClient,
  now = new Date(),
  config?: ConfigService<Env, true>,
): Promise<WhatsappWorkerResult> {
  const clinics = await db.platform('', (tx) => tx.clinic.findMany({ where: { status: 'ACTIVE' }, select: { id: true } }));
  const totals: WhatsappWorkerResult = { sent: 0, skippedNoConsent: 0, failed: 0, dead: 0 };

  for (const clinic of clinics) {
    try {
      const scope = { tenantId: clinic.id, userId: '' };
      const staleBefore = new Date(now.getTime() - STALE_LOCK_MS);
      const jobs = await db.tenant(scope, async (tx) => {
        const rows = await tx.$queryRaw<{
          id: string; template: string; payload: Prisma.JsonValue; dedupe_key: string; attempts: number; max_attempts: number;
        }[]>`
          UPDATE notification_jobs
          SET status = 'PROCESSING', locked_at = ${now}, updated_at = ${now}
          WHERE id IN (
            SELECT id FROM notification_jobs
            WHERE tenant_id = ${clinic.id}::uuid
              AND channel = 'WHATSAPP'
              AND (
                (status IN ('PENDING', 'FAILED') AND run_at <= ${now})
                OR (status = 'PROCESSING' AND locked_at < ${staleBefore})
              )
            ORDER BY run_at ASC, id ASC
            LIMIT ${BATCH}
            FOR UPDATE SKIP LOCKED
          )
          RETURNING id, template, payload, dedupe_key, attempts, max_attempts`;
        return rows;
      });
      if (jobs.length === 0) continue;

      const cipher = await crypto.forTenant(scope);
      const service = new WhatsappService(
        db,
        crypto,
        { record: async () => undefined } as unknown as AuditService,
        client,
        config ?? ({ get: (key: string) => (key === 'WHATSAPP_GRAPH_BASE_URL' ? 'https://graph.facebook.com' : key === 'WHATSAPP_PROVIDER' ? 'none' : undefined) } as unknown as ConfigService<Env, true>),
      );

      for (const job of jobs) {
        const payload = (job.payload && typeof job.payload === 'object' ? job.payload : {}) as Record<string, string>;
        const patientId = payload.patientId;
        try {
          if (!patientId) {
            await db.tenant(scope, (tx) => tx.notificationJob.update({
              where: { id: job.id },
              data: { status: 'SKIPPED', lockedAt: null, lastError: 'Missing patientId for consent verification', processedAt: now },
            }));
            totals.skippedNoConsent += 1;
            continue;
          }
          let to = payload.to;
          if (!to) {
            const patient = await db.tenant(scope, async (tx) => {
              const p = await tx.patient.findFirst({
                where: { id: patientId, tenantId: clinic.id, erasedAt: null },
                select: { id: true, phoneEncrypted: true },
              });
              if (!p?.phoneEncrypted) return null;
              return { consented: await isConsented(tx, clinic.id, p.id, 'APPOINTMENT_MESSAGES'), phone: cipher.decrypt('patients.phone_encrypted', p.id, p.phoneEncrypted) };
            });
            if (!patient || !patient.consented) {
              await db.tenant(scope, (tx) => tx.notificationJob.update({
                where: { id: job.id },
                data: { status: 'SKIPPED', lockedAt: null, lastError: 'Patient missing phone or APPOINTMENT_MESSAGES consent', processedAt: now },
              }));
              totals.skippedNoConsent += 1;
              continue;
            }
            to = patient.phone;
          }
          const variables: Record<string, string> = {};
          for (const [k, v] of Object.entries(payload)) {
            if (k === 'patientId' || k === 'appointmentId' || k === 'to') continue;
            if (typeof v === 'string') variables[k] = v;
          }
          await service.sendTemplate({
            tenantId: clinic.id,
            patientId,
            appointmentId: payload.appointmentId,
            to,
            template: job.template,
            variables,
            idempotencyKey: job.dedupe_key,
          });
          await db.tenant(scope, (tx) => tx.notificationJob.update({
            where: { id: job.id },
            data: { status: 'SENT', lockedAt: null, lastError: null, processedAt: now },
          }));
          totals.sent += 1;
        } catch (err) {
          if ((err as { code?: string }).code === 'NO_MESSAGE_CONSENT') {
            await db.tenant(scope, (tx) => tx.notificationJob.update({
              where: { id: job.id },
              data: { status: 'SKIPPED', lockedAt: null, lastError: 'NO_MESSAGE_CONSENT', processedAt: now },
            }));
            totals.skippedNoConsent += 1;
            continue;
          }
          const attempts = job.attempts + 1;
          const dead = attempts >= job.max_attempts;
          const nextRunAt = new Date(now.getTime() + computeOutboxBackoffMs(attempts));
          const errorText = sanitizeWhatsappError((err as Error).message || 'Delivery failed');
          await db.tenant(scope, (tx) => tx.notificationJob.update({
            where: { id: job.id },
            data: {
              status: dead ? 'DEAD' : 'FAILED',
              attempts,
              lockedAt: null,
              lastError: errorText,
              ...(dead ? {} : { runAt: nextRunAt }),
            },
          }));
          if (dead) totals.dead += 1;
          else totals.failed += 1;
        }
      }
    } catch (err) {
      // Isolate per-clinic failures (e.g. KMS unavailability) so other clinics continue dispatching.
      void err;
    }
  }

  return totals;
}
