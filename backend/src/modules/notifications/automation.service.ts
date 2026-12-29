import { Injectable, Logger } from '@nestjs/common';
import { CryptoService } from '../../crypto/crypto.service.js';
import { DbService, type Tx } from '../../database/db.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { NotificationChannel, NotificationSeverity, ReminderKind } from '../../generated/prisma/enums.js';
import { isConsented } from '../privacy/consent.js';
import {
  DEFAULT_AUTOMATION_RULES,
  DEFAULT_NOTIFICATION_TEMPLATES,
  normalizeNotificationEventType,
  type AutomationAction,
  type AutomationConditions,
  type NotificationEventType,
  type TemplateVariableMap,
} from './notification-events.js';
import { EmailNotificationAdapter } from './providers/email.adapter.js';
import { SmsNotificationAdapter } from './providers/sms.adapter.js';
import {
  extractTemplateVariables,
  isWithinQuietHours,
  localHourMinute,
  nextQuietHoursEnd,
  renderTemplate,
  sanitizeNotificationError,
} from './providers/template-renderer.js';
import { WhatsappNotificationAdapter } from './providers/whatsapp.adapter.js';

const BASE_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 60 * 60_000;

export function computeNotificationBackoffMs(attempts: number): number {
  return Math.min(BASE_BACKOFF_MS * 2 ** Math.max(0, attempts - 1), MAX_BACKOFF_MS);
}

export function maskEmail(email: string | null | undefined): string | null {
  if (!email) return null;
  const [local, domain] = email.split('@');
  if (!local || !domain) return null;
  const head = local.slice(0, 1);
  return `${head}•••@${domain}`;
}

export function maskPhone(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 4 ? `••••${digits.slice(-4)}` : '••••';
}

function matchesConditions(
  conditions: AutomationConditions,
  facts: { source?: string | null; appointmentType?: string | null; branchId?: string | null; status?: string | null },
): boolean {
  if (conditions.sources?.length && (!facts.source || !conditions.sources.includes(facts.source))) return false;
  if (conditions.appointmentTypes?.length && (!facts.appointmentType || !conditions.appointmentTypes.includes(facts.appointmentType))) return false;
  if (conditions.branchIds?.length && (!facts.branchId || !conditions.branchIds.includes(facts.branchId))) return false;
  if (conditions.statuses?.length && (!facts.status || !conditions.statuses.includes(facts.status))) return false;
  return true;
}

function normalizeSupportedLanguage(raw: string | null | undefined): 'en' | 'hi' | null {
  if (!raw) return null;
  const lower = raw.trim().toLowerCase();
  if (lower === 'hi' || lower.startsWith('hi-') || lower.startsWith('hi_')) return 'hi';
  if (lower === 'en' || lower.startsWith('en-') || lower.startsWith('en_')) return 'en';
  return null;
}

function formatLocalDate(instant: Date, timezone: string, language: 'en' | 'hi' = 'en'): string {
  const locale = language === 'hi' ? 'hi-IN' : 'en-IN';
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: timezone }).format(instant);
}

function formatLocalTime(instant: Date, timezone: string, language: 'en' | 'hi' = 'en'): string {
  const locale = language === 'hi' ? 'hi-IN' : 'en-IN';
  return new Intl.DateTimeFormat(locale, { timeStyle: 'short', timeZone: timezone }).format(instant);
}

function reminderEventTypeOf(kind: ReminderKind): NotificationEventType {
  if (kind === 'H24') return 'appointment.reminder_24h';
  if (kind === 'H2') return 'appointment.reminder_2h';
  return 'appointment.reminder_custom';
}

export interface ProcessEventResult {
  notificationsCreated: number;
  deliveriesQueued: string[];
  remindersScheduled: number;
  remindersCancelled: number;
}

export interface DeliverResult {
  status: string;
  providerMessageId?: string;
  retryable?: boolean;
}

const STALE_LOCK_MS = 5 * 60_000;

@Injectable()
export class AutomationService {
  private readonly logger = new Logger('AutomationService');

  constructor(
    private readonly db: DbService,
    private readonly crypto: CryptoService,
    private readonly emailAdapter: EmailNotificationAdapter,
    private readonly smsAdapter: SmsNotificationAdapter,
    private readonly whatsappAdapter: WhatsappNotificationAdapter,
  ) {}

  /** Idempotently seeds default automation rules and missing default templates (including HI) for a clinic. */
  async ensureDefaults(tx: Tx, tenantId: string): Promise<void> {
    const ruleCount = await tx.notificationRule.count({ where: { tenantId } });
    if (ruleCount === 0) {
      await tx.notificationRule.createMany({
        data: DEFAULT_AUTOMATION_RULES.map((r) => ({
          tenantId,
          code: r.code,
          name: r.name,
          description: r.description,
          eventType: r.eventType,
          enabled: r.enabled,
          channels: r.channels,
          templateCode: r.templateCode,
          reminderOffsetMinutes: r.reminderOffsetMinutes ?? null,
          conditions: r.conditions as Prisma.InputJsonObject,
          actions: r.actions as unknown as Prisma.InputJsonArray,
        })),
        skipDuplicates: true,
      });
    }

    const existingTemplates = await tx.notificationTemplate.findMany({
      where: { tenantId },
      select: { channel: true, code: true, language: true },
    });
    const existingKeys = new Set(existingTemplates.map((t) => `${t.channel}:${t.code}:${t.language}`));
    const missingTemplates = DEFAULT_NOTIFICATION_TEMPLATES.filter(
      (t) => !existingKeys.has(`${t.channel}:${t.code}:${t.language}`),
    );
    if (missingTemplates.length > 0) {
      await tx.notificationTemplate.createMany({
        data: missingTemplates.map((t) => ({
          tenantId,
          channel: t.channel,
          eventType: t.eventType,
          code: t.code,
          name: t.name,
          language: t.language,
          subject: t.subject ?? null,
          bodyText: t.bodyText,
          bodyHtml: t.bodyHtml ?? null,
          whatsappTemplateName: t.whatsappTemplateName ?? null,
          requiredVariables: extractTemplateVariables(`${t.subject ?? ''} ${t.bodyText} ${t.bodyHtml ?? ''}`),
          approvalStatus: t.approvalStatus,
          isActive: true,
        })),
        skipDuplicates: true,
      });
    }
  }

  /** Evaluates all enabled automation rules for one outbox event inside a tenant transaction. */
  async processOutboxEvent(tenantId: string, outboxJobId: string, now = new Date()): Promise<ProcessEventResult> {
    return this.db.tenant({ tenantId, userId: '' }, async (tx) => {
      const job = await tx.notificationJob.findFirst({
        where: { id: outboxJobId, tenantId },
        select: { id: true, eventType: true, template: true, payload: true, dedupeKey: true, status: true },
      });
      if (!job) {
        return { notificationsCreated: 0, deliveriesQueued: [], remindersScheduled: 0, remindersCancelled: 0 };
      }

      const eventType = normalizeNotificationEventType(job.eventType || job.template);
      if (!eventType) {
        await tx.notificationJob.update({
          where: { id: job.id },
          data: { status: 'SKIPPED', lockedAt: null, processedAt: now, lastError: 'Unknown notification event type' },
        });
        return { notificationsCreated: 0, deliveriesQueued: [], remindersScheduled: 0, remindersCancelled: 0 };
      }

      await this.ensureDefaults(tx, tenantId);

      const payload = (job.payload && typeof job.payload === 'object' ? job.payload : {}) as Record<string, unknown>;
      const appointmentId = typeof payload.appointmentId === 'string' ? payload.appointmentId : undefined;
      const doctorProfileId = typeof payload.doctorProfileId === 'string' ? payload.doctorProfileId : undefined;
      const branchId = typeof payload.branchId === 'string' ? payload.branchId : undefined;

      const clinic = await tx.clinic.findUnique({
        where: { id: tenantId },
        select: { name: true, timezone: true, addressLine: true, city: true, state: true },
      });
      const timezone = clinic?.timezone ?? 'Asia/Kolkata';

      const appt = appointmentId
        ? await tx.appointment.findFirst({
            where: { id: appointmentId, tenantId },
            select: {
              id: true,
              appointmentNumber: true,
              status: true,
              source: true,
              appointmentType: true,
              startsAt: true,
              endsAt: true,
              branchId: true,
              doctorProfileId: true,
              patientId: true,
              branch: { select: { name: true, addressLine: true, city: true } },
              doctorProfile: { select: { id: true, membershipId: true, membership: { select: { userId: true, displayName: true } } } },
              patient: { select: { id: true, fullName: true } },
            },
          })
        : null;

      const effectiveDoctorId = appt?.doctorProfileId ?? doctorProfileId;
      const effectiveBranchId = appt?.branchId ?? branchId;
      const doctor = appt?.doctorProfile ?? (effectiveDoctorId
        ? await tx.doctorProfile.findFirst({
            where: { id: effectiveDoctorId, tenantId },
            select: { id: true, membershipId: true, membership: { select: { userId: true, displayName: true } } },
          })
        : null);

      const rules = await tx.notificationRule.findMany({
        where: { tenantId, eventType, enabled: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });

      const facts = {
        source: appt?.source ?? (typeof payload.source === 'string' ? payload.source : null),
        appointmentType: appt?.appointmentType ?? null,
        branchId: effectiveBranchId ?? null,
        status: appt?.status ?? (typeof payload.status === 'string' ? payload.status : null),
      };

      const apptRef = appt?.appointmentNumber ?? (typeof payload.appointmentNumber === 'string' ? payload.appointmentNumber : '');
      const eventLink = appt ? `/c/${tenantId}/appointments` : eventType.startsWith('calendar.')
        ? `/c/${tenantId}/settings/google-calendar`
        : eventType.startsWith('doctor.')
          ? `/c/${tenantId}/schedule`
          : `/c/${tenantId}/settings/notifications`;
      const defaultBody = this.buildStaffSummary(eventType, apptRef, doctor?.membership.displayName, payload);

      let notificationsCreated = 0;
      let remindersScheduled = 0;
      let remindersCancelled = 0;
      const deliveriesQueued: string[] = [];

      for (const rule of rules) {
        const conditions = (rule.conditions && typeof rule.conditions === 'object' ? rule.conditions : {}) as AutomationConditions;
        if (!matchesConditions(conditions, facts)) continue;

        const actions = (Array.isArray(rule.actions) ? rule.actions : []) as unknown as AutomationAction[];
        for (const action of actions) {
          switch (action.type) {
            case 'cancel_reminders': {
              if (!appt) break;
              const cancelled = await tx.appointmentReminder.updateMany({
                where: { tenantId, appointmentId: appt.id, status: 'SCHEDULED' },
                data: { status: 'CANCELLED', cancelledReason: action.reason.slice(0, 160), processedAt: now },
              });
              remindersCancelled += cancelled.count;
              break;
            }
            case 'schedule_reminders': {
              if (!appt || appt.status !== 'CONFIRMED') break;
              for (const rem of action.reminders) {
                const offset = Math.max(5, Math.min(43_200, Math.round(rem.offsetMinutes)));
                const scheduledFor = new Date(appt.startsAt.getTime() - offset * 60_000);
                if (scheduledFor <= now) continue;
                const dedupeKey = `${appt.id}:${rem.kind}:${appt.startsAt.getTime()}:${offset}`;
                const created = await tx.appointmentReminder.createMany({
                  data: [{
                    tenantId,
                    appointmentId: appt.id,
                    patientId: appt.patientId,
                    doctorProfileId: appt.doctorProfileId,
                    ruleId: rule.id,
                    kind: rem.kind,
                    offsetMinutes: offset,
                    channels: rem.channels,
                    templateCode: rem.templateCode ?? null,
                    scheduledFor,
                    appointmentStartsAtSnapshot: appt.startsAt,
                    status: 'SCHEDULED',
                    dedupeKey,
                  }],
                  skipDuplicates: true,
                });
                remindersScheduled += created.count;
              }
              break;
            }
            case 'notify_doctor': {
              if (!doctor) break;
              const ok = await this.isUserInAppEnabled(tx, tenantId, doctor.membership.userId);
              if (!ok) break;
              const created = await this.createInAppNotification(tx, {
                tenantId,
                recipientUserId: doctor.membership.userId,
                recipientMembershipId: doctor.membershipId,
                doctorProfileId: doctor.id,
                appointmentId: appt?.id ?? null,
                eventType,
                severity: action.severity ?? 'INFO',
                title: action.title ?? defaultBody.title,
                body: action.body ?? defaultBody.body,
                linkPath: eventLink,
                dedupeKey: `${job.dedupeKey}:doc:${rule.id}`,
              });
              notificationsCreated += created;
              break;
            }
            case 'notify_receptionists': {
              const staff = await tx.membership.findMany({
                where: {
                  tenantId,
                  status: 'ACTIVE',
                  roles: { has: 'RECEPTIONIST' },
                  ...(effectiveBranchId
                    ? { OR: [{ branches: { none: {} } }, { branches: { some: { branchId: effectiveBranchId } } }] }
                    : {}),
                },
                select: { id: true, userId: true },
              });
              for (const member of staff) {
                if (!(await this.isUserInAppEnabled(tx, tenantId, member.userId))) continue;
                notificationsCreated += await this.createInAppNotification(tx, {
                  tenantId,
                  recipientUserId: member.userId,
                  recipientMembershipId: member.id,
                  doctorProfileId: doctor?.id ?? null,
                  appointmentId: appt?.id ?? null,
                  eventType,
                  severity: action.severity ?? 'INFO',
                  title: action.title ?? defaultBody.title,
                  body: action.body ?? defaultBody.body,
                  linkPath: eventLink,
                  dedupeKey: `${job.dedupeKey}:rec:${rule.id}:${member.userId}`,
                });
              }
              break;
            }
            case 'notify_admins': {
              const admins = await tx.membership.findMany({
                where: { tenantId, status: 'ACTIVE', roles: { has: 'CLINIC_ADMIN' } },
                select: { id: true, userId: true, user: { select: { email: true } } },
              });
              const wantsEmail = action.channels?.includes('EMAIL') ?? false;
              for (const admin of admins) {
                if (await this.isUserInAppEnabled(tx, tenantId, admin.userId)) {
                  notificationsCreated += await this.createInAppNotification(tx, {
                    tenantId,
                    recipientUserId: admin.userId,
                    recipientMembershipId: admin.id,
                    doctorProfileId: doctor?.id ?? null,
                    appointmentId: appt?.id ?? null,
                    eventType,
                    severity: action.severity ?? 'ALERT',
                    title: action.title ?? defaultBody.title,
                    body: action.body ?? defaultBody.body,
                    linkPath: eventLink,
                    dedupeKey: `${job.dedupeKey}:adm:${rule.id}:${admin.userId}`,
                  });
                }
                if (wantsEmail && admin.user.email) {
                  const idempotencyKey = `${job.dedupeKey}:adm-email:${rule.id}:${admin.userId}`.slice(0, 180);
                  const existing = await tx.notificationDelivery.findUnique({
                    where: { tenantId_idempotencyKey: { tenantId, idempotencyKey } },
                    select: { id: true },
                  });
                  if (!existing) {
                    const row = await tx.notificationDelivery.create({
                      data: {
                        tenantId,
                        ruleId: rule.id,
                        channel: 'EMAIL',
                        eventType,
                        recipientType: 'ADMIN',
                        recipientMasked: maskEmail(admin.user.email),
                        status: 'QUEUED',
                        scheduledFor: now,
                        idempotencyKey,
                        metadata: {
                          adminUserId: admin.userId,
                          title: (action.title ?? defaultBody.title).slice(0, 120),
                          summary: (action.body ?? defaultBody.body).slice(0, 240),
                        },
                      },
                      select: { id: true },
                    });
                    deliveriesQueued.push(row.id);
                  }
                }
              }
              break;
            }
            case 'notify_patient': {
              if (!appt) break;
              const scheduledFor = rule.quietHoursStart && rule.quietHoursEnd
                && isWithinQuietHours(localHourMinute(now, timezone), rule.quietHoursStart, rule.quietHoursEnd)
                ? nextQuietHoursEnd(now, timezone, rule.quietHoursStart, rule.quietHoursEnd)
                : now;

              const templateCode = action.templateCode ?? rule.templateCode ?? null;
              const language = await this.resolvePatientLanguage(tx, tenantId, appt.patientId);
              for (const channel of action.channels) {
                if (channel === 'IN_APP') continue;
                const template = await this.findTemplate(tx, tenantId, channel, eventType, templateCode, language);
                const idempotencyKey = `${job.dedupeKey}:pat:${rule.id}:${channel}`.slice(0, 180);
                const existing = await tx.notificationDelivery.findUnique({
                  where: { tenantId_idempotencyKey: { tenantId, idempotencyKey } },
                  select: { id: true },
                });
                if (existing) continue;
                const row = await tx.notificationDelivery.create({
                  data: {
                    tenantId,
                    appointmentId: appt.id,
                    patientId: appt.patientId,
                    ruleId: rule.id,
                    templateId: template?.id ?? null,
                    channel,
                    eventType,
                    language: template?.language ?? language,
                    recipientType: 'PATIENT',
                    status: 'QUEUED',
                    scheduledFor,
                    idempotencyKey,
                    metadata: { expectedStartsAt: appt.startsAt.toISOString() },
                  },
                  select: { id: true },
                });
                deliveriesQueued.push(row.id);
              }
              break;
            }
          }
        }
      }

      await tx.notificationJob.update({
        where: { id: job.id },
        data: { status: 'SENT', lockedAt: null, lastError: null, processedAt: now },
      });

      return { notificationsCreated, deliveriesQueued, remindersScheduled, remindersCancelled };
    });
  }

  /** Claims due `appointment_reminders`, revalidates appointment eligibility, and queues deliveries. */
  async enqueueDueReminders(tenantId: string, now = new Date(), limit = 100): Promise<{ processed: number; cancelled: number; deliveryIds: string[] }> {
    const staleBefore = new Date(now.getTime() - STALE_LOCK_MS);
    return this.db.tenant({ tenantId, userId: '' }, async (tx) => {
      const due = await tx.$queryRaw<{
        id: string;
        appointment_id: string;
        patient_id: string;
        rule_id: string | null;
        kind: ReminderKind;
        channels: NotificationChannel[];
        template_code: string | null;
        appointment_starts_at_snapshot: Date;
      }[]>`
        UPDATE appointment_reminders
        SET status = 'PROCESSING', updated_at = ${now}
        WHERE id IN (
          SELECT id FROM appointment_reminders
          WHERE tenant_id = ${tenantId}::uuid
            AND (
              (status = 'SCHEDULED' AND scheduled_for <= ${now})
              OR (status = 'PROCESSING' AND updated_at < ${staleBefore})
            )
          ORDER BY scheduled_for ASC, id ASC
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED
        )
        RETURNING id, appointment_id, patient_id, rule_id, kind, channels, template_code, appointment_starts_at_snapshot
      `;

      let cancelled = 0;
      const deliveryIds: string[] = [];

      for (const rem of due) {
        const appt = await tx.appointment.findFirst({
          where: { id: rem.appointment_id, tenantId },
          select: { id: true, status: true, startsAt: true },
        });
        if (!appt || appt.status !== 'CONFIRMED') {
          await tx.appointmentReminder.update({
            where: { id: rem.id },
            data: { status: 'CANCELLED', cancelledReason: `Appointment status is ${appt?.status ?? 'MISSING'}`, processedAt: now },
          });
          cancelled += 1;
          continue;
        }
        if (appt.startsAt.getTime() !== rem.appointment_starts_at_snapshot.getTime()) {
          await tx.appointmentReminder.update({
            where: { id: rem.id },
            data: { status: 'CANCELLED', cancelledReason: 'Appointment was rescheduled', processedAt: now },
          });
          cancelled += 1;
          continue;
        }
        if (appt.startsAt <= now) {
          await tx.appointmentReminder.update({
            where: { id: rem.id },
            data: { status: 'SKIPPED', cancelledReason: 'Appointment start time has already passed', processedAt: now },
          });
          cancelled += 1;
          continue;
        }

        const eventType = reminderEventTypeOf(rem.kind);
        const language = await this.resolvePatientLanguage(tx, tenantId, rem.patient_id);
        // @prisma/adapter-pg returns Postgres enum arrays from $queryRaw as "{WHATSAPP,EMAIL}" strings.
        const channelList: NotificationChannel[] = Array.isArray(rem.channels)
          ? rem.channels
          : String(rem.channels ?? '')
              .replace(/^\{|\}$/g, '')
              .split(',')
              .map((c) => c.trim())
              .filter(Boolean) as NotificationChannel[];
        for (const channel of channelList) {
          if (channel === 'IN_APP') continue;
          const template = await this.findTemplate(tx, tenantId, channel, eventType, rem.template_code, language);
          const idempotencyKey = `rem:${rem.id}:${channel}`.slice(0, 180);
          const existing = await tx.notificationDelivery.findUnique({
            where: { tenantId_idempotencyKey: { tenantId, idempotencyKey } },
            select: { id: true },
          });
          if (existing) continue;
          const row = await tx.notificationDelivery.create({
            data: {
              tenantId,
              appointmentId: appt.id,
              patientId: rem.patient_id,
              ruleId: rem.rule_id,
              templateId: template?.id ?? null,
              channel,
              eventType,
              language: template?.language ?? language,
              recipientType: 'PATIENT',
              status: 'QUEUED',
              scheduledFor: now,
              idempotencyKey,
              metadata: {
                reminderId: rem.id,
                expectedStartsAt: rem.appointment_starts_at_snapshot.toISOString(),
              },
            },
            select: { id: true },
          });
          deliveryIds.push(row.id);
        }

        await tx.appointmentReminder.update({
          where: { id: rem.id },
          data: { status: 'SENT', processedAt: now },
        });
      }

      return { processed: due.length, cancelled, deliveryIds };
    });
  }

  /**
   * Executes one outbound `notification_deliveries` row with live pre-send revalidation
   * of appointment eligibility, consent, channel preferences, suppressions, and templates.
   */
  async deliverById(tenantId: string, deliveryId: string, now = new Date()): Promise<DeliverResult> {
    const scope = { tenantId, userId: '' };
    const staleBefore = new Date(now.getTime() - STALE_LOCK_MS);
    const cipher = await this.crypto.forTenant(scope);

    const prep = await this.db.tenant(scope, async (tx) => {
      // Atomically claim the row lease so concurrent sweeps/workers never double-send.
      const claimed = await tx.$queryRaw<{ id: string }[]>`
        UPDATE notification_deliveries
        SET locked_at = ${now}, updated_at = ${now}
        WHERE id = ${deliveryId}::uuid
          AND tenant_id = ${tenantId}::uuid
          AND (
            (status = 'QUEUED' AND scheduled_for <= ${now})
            OR (status = 'FAILED' AND (next_retry_at IS NULL OR next_retry_at <= ${now}))
          )
          AND (locked_at IS NULL OR locked_at < ${staleBefore})
        RETURNING id
      `;
      if (claimed.length === 0) {
        return { skip: true as const, status: 'ALREADY_CLAIMED_OR_DONE' };
      }
      const row = await tx.notificationDelivery.findFirst({
        where: { id: deliveryId, tenantId },
        include: { template: true },
      });
      if (!row) {
        return { skip: true as const, status: 'MISSING' };
      }

      const meta = (row.metadata && typeof row.metadata === 'object' ? row.metadata : {}) as Record<string, unknown>;
      const isReminder = row.eventType.startsWith('appointment.reminder_');

      // Admin security alert email path (never needs patient consent).
      if (row.recipientType === 'ADMIN' && row.channel === 'EMAIL') {
        const adminUserId = typeof meta.adminUserId === 'string' ? meta.adminUserId : null;
        const user = adminUserId
          ? await tx.user.findUnique({ where: { id: adminUserId }, select: { email: true, fullName: true } })
          : null;
        const pref = adminUserId
          ? await tx.notificationPreference.findFirst({ where: { tenantId, subjectType: 'USER', userId: adminUserId }, select: { emailEnabled: true } })
          : null;
        if (pref && !pref.emailEnabled) {
          await tx.notificationDelivery.update({
            where: { id: row.id },
            data: { status: 'SKIPPED', lockedAt: null, failureCode: 'CHANNEL_DISABLED_BY_PREFERENCE', failureReason: 'Admin disabled email notifications.' },
          });
          return { skip: true as const, status: 'SKIPPED' };
        }
        return {
          skip: false as const,
          mode: 'admin_email' as const,
          row,
          to: user?.email ?? null,
          title: typeof meta.title === 'string' ? meta.title : 'Clinic security alert',
          summary: typeof meta.summary === 'string' ? meta.summary : 'Please review your clinic security logs.',
        };
      }

      // Live appointment status revalidation immediately before sending.
      const appt = row.appointmentId
        ? await tx.appointment.findFirst({
            where: { id: row.appointmentId, tenantId },
            select: {
              id: true,
              appointmentNumber: true,
              status: true,
              startsAt: true,
              branch: { select: { name: true, addressLine: true, city: true, state: true } },
              doctorProfile: { select: { membership: { select: { displayName: true } } } },
            },
          })
        : null;

      if (isReminder) {
        if (!appt || appt.status !== 'CONFIRMED') {
          await tx.notificationDelivery.update({
            where: { id: row.id },
            data: { status: 'CANCELLED', lockedAt: null, failureCode: 'APPOINTMENT_INELIGIBLE', failureReason: `Reminder cancelled (status: ${appt?.status ?? 'MISSING'}).` },
          });
          return { skip: true as const, status: 'CANCELLED' };
        }
        const expected = typeof meta.expectedStartsAt === 'string' ? new Date(meta.expectedStartsAt) : null;
        if (expected && appt.startsAt.getTime() !== expected.getTime()) {
          await tx.notificationDelivery.update({
            where: { id: row.id },
            data: { status: 'CANCELLED', lockedAt: null, failureCode: 'APPOINTMENT_RESCHEDULED', failureReason: 'Appointment time changed after scheduling.' },
          });
          return { skip: true as const, status: 'CANCELLED' };
        }
      }

      if (!row.patientId) {
        await tx.notificationDelivery.update({
          where: { id: row.id },
          data: { status: 'SKIPPED', lockedAt: null, failureCode: 'NO_PATIENT', failureReason: 'Delivery has no patient reference.' },
        });
        return { skip: true as const, status: 'SKIPPED' };
      }

      // Live consent & preference check (honors withdrawals made after scheduling).
      const consented = await isConsented(tx, tenantId, row.patientId, 'APPOINTMENT_MESSAGES');
      if (!consented) {
        await tx.notificationDelivery.update({
          where: { id: row.id },
          data: { status: 'SKIPPED', lockedAt: null, failureCode: 'NO_MESSAGE_CONSENT', failureReason: 'Patient has not granted or withdrew APPOINTMENT_MESSAGES consent.' },
        });
        return { skip: true as const, status: 'SKIPPED' };
      }

      const pref = await tx.notificationPreference.findFirst({
        where: { tenantId, subjectType: 'PATIENT', patientId: row.patientId },
        select: { emailEnabled: true, whatsappEnabled: true, smsEnabled: true },
      });
      if (pref) {
        const disabled = (row.channel === 'EMAIL' && !pref.emailEnabled)
          || (row.channel === 'WHATSAPP' && !pref.whatsappEnabled)
          || (row.channel === 'SMS' && !pref.smsEnabled);
        if (disabled) {
          await tx.notificationDelivery.update({
            where: { id: row.id },
            data: { status: 'SKIPPED', lockedAt: null, failureCode: 'CHANNEL_DISABLED_BY_PREFERENCE', failureReason: `Patient disabled ${row.channel} notifications.` },
          });
          return { skip: true as const, status: 'SKIPPED' };
        }
      }

      const patient = await tx.patient.findFirst({
        where: { id: row.patientId, tenantId, erasedAt: null },
        select: { id: true, fullName: true, phoneEncrypted: true, email: true },
      });
      if (!patient) {
        await tx.notificationDelivery.update({
          where: { id: row.id },
          data: { status: 'SKIPPED', lockedAt: null, failureCode: 'PATIENT_UNAVAILABLE', failureReason: 'Patient record was erased or removed.' },
        });
        return { skip: true as const, status: 'SKIPPED' };
      }

      const clinic = await tx.clinic.findUnique({
        where: { id: tenantId },
        select: { name: true, timezone: true, addressLine: true, city: true, state: true },
      });
      await this.ensureDefaults(tx, tenantId);
      const patientLanguage = await this.resolvePatientLanguage(tx, tenantId, row.patientId);
      const localizedTemplate = row.template?.isActive && row.template.language === patientLanguage
        ? row.template
        : await this.findTemplate(tx, tenantId, row.channel, row.eventType, row.template?.code ?? null, patientLanguage);
      const template = localizedTemplate ?? row.template;
      if (!template || !template.isActive) {
        await tx.notificationDelivery.update({
          where: { id: row.id },
          data: { status: 'SKIPPED', lockedAt: null, failureCode: 'TEMPLATE_UNAVAILABLE', failureReason: `No active ${row.channel} template for ${row.eventType}.` },
        });
        return { skip: true as const, status: 'SKIPPED' };
      }

      const effectiveLanguage: 'en' | 'hi' = normalizeSupportedLanguage(template.language) ?? 'en';
      if (row.language !== effectiveLanguage || row.templateId !== template.id) {
        await tx.notificationDelivery.update({
          where: { id: row.id },
          data: { language: effectiveLanguage, templateId: template.id },
        });
      }

      const timezone = clinic?.timezone ?? 'Asia/Kolkata';
      const addressParts = [
        appt?.branch.addressLine ?? clinic?.addressLine,
        appt?.branch.city ?? clinic?.city,
        appt?.branch.state ?? clinic?.state,
      ].filter(Boolean);
      const vars: TemplateVariableMap = {
        patient_name: patient.fullName,
        doctor_name: appt?.doctorProfile.membership.displayName ?? '',
        clinic_name: clinic?.name ?? 'Clinic',
        branch_name: appt?.branch.name ?? '',
        appointment_number: appt?.appointmentNumber ?? '',
        appointment_date: appt ? formatLocalDate(appt.startsAt, timezone, effectiveLanguage) : '',
        appointment_time: appt ? formatLocalTime(appt.startsAt, timezone, effectiveLanguage) : '',
        clinic_address: addressParts.join(', '),
      };
      const phone = patient.phoneEncrypted ? cipher.decrypt('patients.phone_encrypted', patient.id, patient.phoneEncrypted) : null;

      return {
        skip: false as const,
        mode: 'patient' as const,
        row,
        template,
        vars,
        phone,
        email: patient.email ?? null,
      };
    });

    if (prep.skip) return { status: prep.status };

    const { row } = prep;
    const attemptCount = row.attemptCount + 1;

    if (prep.mode === 'admin_email') {
      const res = await this.emailAdapter.send({
        tenantId,
        to: prep.to,
        subject: prep.title,
        text: prep.summary,
        html: `<p>${prep.summary.replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</p>`,
      });
      const retryable = await this.recordDeliveryOutcome(tenantId, row.id, attemptCount, row.maxAttempts, maskEmail(prep.to), res, now);
      return { status: res.status, providerMessageId: res.providerMessageId, retryable };
    }

    const { template, vars, phone, email } = prep;
    const masked = row.channel === 'EMAIL' ? maskEmail(email) : maskPhone(phone);

    let result: { status: 'ACCEPTED' | 'SKIPPED' | 'SUPPRESSED' | 'FAILED'; providerName: string; providerMessageId?: string; failureCode?: string; failureReason?: string };
    try {
      if (row.channel === 'EMAIL') {
        if (template.approvalStatus !== 'APPROVED') {
          result = { status: 'SKIPPED', providerName: 'email', failureCode: 'TEMPLATE_NOT_APPROVED', failureReason: 'Email template is not approved.' };
        } else {
          const rendered = renderTemplate({ subject: template.subject, bodyText: template.bodyText, bodyHtml: template.bodyHtml }, vars);
          result = await this.emailAdapter.send({
            tenantId,
            to: email,
            subject: rendered.subject ?? template.name,
            text: rendered.text,
            html: rendered.html,
          });
        }
      } else if (row.channel === 'SMS') {
        if (template.approvalStatus !== 'APPROVED') {
          result = { status: 'SKIPPED', providerName: 'sms', failureCode: 'TEMPLATE_NOT_APPROVED', failureReason: 'SMS template must be approved (DLT registered) before live sending.' };
        } else {
          const rendered = renderTemplate({ bodyText: template.bodyText }, vars);
          result = await this.smsAdapter.send({
            tenantId,
            to: phone,
            text: rendered.text,
            idempotencyKey: row.idempotencyKey,
          });
        }
      } else if (row.channel === 'WHATSAPP') {
        const waVars: Record<string, string> = {};
        for (const v of template.requiredVariables) {
          const val = vars[v as keyof TemplateVariableMap];
          if (val !== undefined) waVars[v] = val;
        }
        const rendered = renderTemplate({ bodyText: template.bodyText }, vars);
        result = await this.whatsappAdapter.send({
          tenantId,
          patientId: row.patientId ?? undefined,
          appointmentId: row.appointmentId ?? undefined,
          to: phone,
          templateName: template.whatsappTemplateName,
          renderedBodyText: rendered.text,
          templateApprovalStatus: template.approvalStatus,
          variables: waVars,
          idempotencyKey: row.idempotencyKey,
        });
      } else {
        result = { status: 'SKIPPED', providerName: 'in_app', failureCode: 'UNSUPPORTED_CHANNEL', failureReason: 'Channel handled by in-app center.' };
      }
    } catch (err) {
      result = { status: 'FAILED', providerName: row.channel.toLowerCase(), failureCode: 'DISPATCH_ERROR', failureReason: sanitizeNotificationError(err) };
    }

    const retryable = await this.recordDeliveryOutcome(tenantId, row.id, attemptCount, row.maxAttempts, masked, result, now);
    return { status: result.status, providerMessageId: result.providerMessageId, retryable };
  }

  private async recordDeliveryOutcome(
    tenantId: string,
    deliveryId: string,
    attemptCount: number,
    maxAttempts: number,
    recipientMasked: string | null,
    res: { status: 'ACCEPTED' | 'SKIPPED' | 'SUPPRESSED' | 'FAILED'; providerName: string; providerMessageId?: string; failureCode?: string; failureReason?: string },
    now: Date,
  ): Promise<boolean> {
    const retryable = res.status === 'FAILED'
      && attemptCount < maxAttempts
      && res.failureCode !== 'SMS_NOT_CONFIGURED'
      && res.failureCode !== 'EMAIL_NOT_CONFIGURED'
      && res.failureCode !== 'INVALID_CREDENTIALS';

    await this.db.tenant({ tenantId, userId: '' }, (tx) =>
      tx.notificationDelivery.update({
        where: { id: deliveryId },
        data: {
          status: res.status,
          lockedAt: null,
          providerName: res.providerName,
          ...(res.providerMessageId ? { providerMessageId: res.providerMessageId } : {}),
          ...(recipientMasked ? { recipientMasked } : {}),
          attemptCount,
          ...(res.status === 'ACCEPTED' ? { acceptedAt: now, nextRetryAt: null, failureCode: null, failureReason: null } : {}),
          ...(res.status === 'SKIPPED' || res.status === 'SUPPRESSED' ? { nextRetryAt: null, failureCode: res.failureCode ?? null, failureReason: res.failureReason ?? null } : {}),
          ...(res.status === 'FAILED'
            ? {
                failureCode: res.failureCode ?? 'SEND_FAILED',
                failureReason: res.failureReason ?? 'Delivery failed',
                nextRetryAt: retryable ? new Date(now.getTime() + computeNotificationBackoffMs(attemptCount)) : null,
              }
            : {}),
        },
      }),
    );
    return retryable;
  }

  /**
   * Resolves a patient's preferred communication language strictly from explicit choices:
   * patient NotificationPreference.locale -> Patient.preferredLanguage -> latest WhatsappConversation.language
   * -> WhatsappAccount.defaultLanguage -> 'en'. Never infers language from name or WhatsApp pushName.
   */
  private async resolvePatientLanguage(tx: Tx, tenantId: string, patientId: string): Promise<'en' | 'hi'> {
    const [pref, patient, conversation, account] = await Promise.all([
      tx.notificationPreference.findFirst({
        where: { tenantId, subjectType: 'PATIENT', patientId },
        select: { locale: true },
      }),
      tx.patient.findFirst({
        where: { id: patientId, tenantId },
        select: { preferredLanguage: true },
      }),
      tx.whatsappConversation.findFirst({
        where: { tenantId, patientId, language: { not: null } },
        orderBy: [{ updatedAt: 'desc' }],
        select: { language: true },
      }),
      tx.whatsappAccount.findFirst({
        where: { tenantId },
        orderBy: [{ createdAt: 'asc' }],
        select: { defaultLanguage: true },
      }),
    ]);
    return normalizeSupportedLanguage(patient?.preferredLanguage)
      ?? normalizeSupportedLanguage(conversation?.language)
      ?? normalizeSupportedLanguage(pref?.locale)
      ?? normalizeSupportedLanguage(account?.defaultLanguage)
      ?? 'en';
  }

  private async findTemplate(
    tx: Tx,
    tenantId: string,
    channel: NotificationChannel,
    eventType: string,
    preferredCode: string | null,
    language: 'en' | 'hi' = 'en',
  ) {
    const languages: string[] = language === 'en' ? ['en'] : [language, 'en'];
    for (const lang of languages) {
      if (preferredCode) {
        const approved = await tx.notificationTemplate.findFirst({
          where: { tenantId, channel, code: preferredCode, language: lang, isActive: true, approvalStatus: 'APPROVED' },
          orderBy: [{ updatedAt: 'desc' }],
        });
        if (approved) return approved;
        const byCode = await tx.notificationTemplate.findFirst({
          where: { tenantId, channel, code: preferredCode, language: lang, isActive: true },
          orderBy: [{ updatedAt: 'desc' }],
        });
        if (byCode) return byCode;
      }
      const approvedEvent = await tx.notificationTemplate.findFirst({
        where: { tenantId, channel, eventType, language: lang, isActive: true, approvalStatus: 'APPROVED' },
        orderBy: [{ updatedAt: 'desc' }],
      });
      if (approvedEvent) return approvedEvent;
      const byEvent = await tx.notificationTemplate.findFirst({
        where: { tenantId, channel, eventType, language: lang, isActive: true },
        orderBy: [{ updatedAt: 'desc' }],
      });
      if (byEvent) return byEvent;
    }
    return null;
  }

  private async isUserInAppEnabled(tx: Tx, tenantId: string, userId: string): Promise<boolean> {
    const pref = await tx.notificationPreference.findFirst({
      where: { tenantId, subjectType: 'USER', userId },
      select: { inAppEnabled: true },
    });
    return pref?.inAppEnabled ?? true;
  }

  private async createInAppNotification(
    tx: Tx,
    data: {
      tenantId: string;
      recipientUserId: string;
      recipientMembershipId: string;
      doctorProfileId: string | null;
      appointmentId: string | null;
      eventType: string;
      severity: NotificationSeverity;
      title: string;
      body: string;
      linkPath: string;
      dedupeKey: string;
    },
  ): Promise<number> {
    const res = await tx.notification.createMany({
      data: [{
        tenantId: data.tenantId,
        recipientUserId: data.recipientUserId,
        recipientMembershipId: data.recipientMembershipId,
        doctorProfileId: data.doctorProfileId,
        appointmentId: data.appointmentId,
        eventType: data.eventType,
        severity: data.severity,
        title: data.title.slice(0, 160),
        body: data.body.slice(0, 500),
        linkPath: data.linkPath.slice(0, 255),
        dedupeKey: data.dedupeKey.slice(0, 160),
      }],
      skipDuplicates: true,
    });
    return res.count;
  }

  private buildStaffSummary(
    eventType: NotificationEventType,
    apptRef: string,
    doctorName: string | undefined,
    payload: Record<string, unknown>,
  ): { title: string; body: string } {
    const refPart = apptRef ? ` ${apptRef}` : '';
    const docPart = doctorName ? ` (${doctorName})` : '';
    switch (eventType) {
      case 'appointment.confirmed':
        return { title: 'Appointment confirmed', body: `Appointment${refPart}${docPart} is confirmed.` };
      case 'appointment.pending_approval':
        return { title: 'Approval needed', body: `Appointment${refPart}${docPart} is waiting for approval.` };
      case 'appointment.rejected':
        return { title: 'Appointment rejected', body: `Appointment${refPart}${docPart} was rejected.` };
      case 'appointment.rescheduled':
        return { title: 'Appointment rescheduled', body: `Appointment${refPart}${docPart} was rescheduled.` };
      case 'appointment.cancelled':
        return { title: 'Appointment cancelled', body: `Appointment${refPart}${docPart} was cancelled.` };
      case 'appointment.expired':
        return { title: 'Approval expired', body: `Appointment${refPart}${docPart} expired before approval.` };
      case 'appointment.no_show':
        return { title: 'Appointment no-show', body: `Appointment${refPart}${docPart} was marked no-show.` };
      case 'doctor.schedule_changed':
        return { title: 'Schedule updated', body: `Working hours${docPart} were updated.` };
      case 'doctor.leave_approved':
        return { title: 'Leave approved', body: `A leave request${docPart} was approved.` };
      case 'doctor.leave_rejected':
        return { title: 'Leave rejected', body: `A leave request${docPart} was rejected.` };
      case 'calendar.conflict_detected':
        return { title: 'Calendar conflict', body: `An external Google Calendar event overlaps appointment${refPart}${docPart}.` };
      case 'calendar.sync_failed':
        return { title: 'Calendar sync failed', body: `Google Calendar sync failed${docPart}. Review connection status.` };
      case 'clinic.security_alert':
        return {
          title: 'Security alert',
          body: typeof payload.summary === 'string' ? payload.summary.slice(0, 240) : 'A security event requires administrator review.',
        };
      default:
        return { title: 'Notification', body: `Update for ${eventType}${refPart}.` };
    }
  }

  /** Safe tick for automated tests & worker daemon sweeps across active clinics. */
  async runSweepTick(now = new Date(), opts?: { tenantId?: string }): Promise<{ eventsProcessed: number; remindersProcessed: number; deliveriesAttempted: number }> {
    const clinics = opts?.tenantId
      ? [{ id: opts.tenantId }]
      : await this.db.platform('', (tx) => tx.clinic.findMany({ where: { status: 'ACTIVE' }, select: { id: true } }));
    const staleBefore = new Date(now.getTime() - STALE_LOCK_MS);
    let eventsProcessed = 0;
    let remindersProcessed = 0;
    let deliveriesAttempted = 0;

    for (const { id: tenantId } of clinics) {
      try {
        const scope = { tenantId, userId: '' };
        const eventRows = await this.db.tenant(scope, (tx) =>
          tx.$queryRaw<{ id: string; attempts: number; max_attempts: number }[]>`
            UPDATE notification_jobs
            SET status = 'PROCESSING', locked_at = ${now}, updated_at = ${now}
            WHERE id IN (
              SELECT id FROM notification_jobs
              WHERE tenant_id = ${tenantId}::uuid
                AND channel = 'NOTIFY_EVENT'
                AND (
                  (status IN ('PENDING', 'FAILED') AND run_at <= ${now})
                  OR (status = 'PROCESSING' AND locked_at < ${staleBefore})
                )
              ORDER BY run_at ASC, id ASC
              LIMIT 100
              FOR UPDATE SKIP LOCKED
            )
            RETURNING id, attempts, max_attempts
          `,
        );
        for (const ev of eventRows) {
          try {
            await this.processOutboxEvent(tenantId, ev.id, now);
            eventsProcessed += 1;
          } catch (err) {
            const nextAttempts = ev.attempts + 1;
            const dead = nextAttempts >= ev.max_attempts;
            this.logger.warn(`Notification event ${ev.id} failed: ${sanitizeNotificationError(err)}`);
            await this.db.tenant(scope, (tx) =>
              tx.notificationJob.updateMany({
                where: { id: ev.id, tenantId },
                data: {
                  status: dead ? 'DEAD' : 'FAILED',
                  attempts: nextAttempts,
                  lockedAt: null,
                  lastError: sanitizeNotificationError(err),
                  ...(dead ? {} : { runAt: new Date(now.getTime() + computeNotificationBackoffMs(nextAttempts)) }),
                },
              }),
            );
          }
        }

        const remOutcome = await this.enqueueDueReminders(tenantId, now, 100);
        remindersProcessed += remOutcome.processed;

        const dueDeliveries = await this.db.tenant(scope, (tx) =>
          tx.notificationDelivery.findMany({
            where: {
              tenantId,
              OR: [
                { status: 'QUEUED', scheduledFor: { lte: now } },
                { status: 'FAILED', nextRetryAt: { lte: now } },
              ],
            },
            orderBy: [{ scheduledFor: 'asc' }, { id: 'asc' }],
            take: 100,
            select: { id: true },
          }),
        );
        for (const d of dueDeliveries) {
          try {
            await this.deliverById(tenantId, d.id, now);
            deliveriesAttempted += 1;
          } catch (err) {
            this.logger.warn(`Notification delivery ${d.id} failed for clinic ${tenantId}: ${sanitizeNotificationError(err)}`);
          }
        }
      } catch (err) {
        this.logger.warn(`Notification sweep skipped clinic ${tenantId}: ${sanitizeNotificationError(err)}`);
      }
    }

    return { eventsProcessed, remindersProcessed, deliveriesAttempted };
  }
}
