import type { DbService, Tx } from '../../database/db.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import type { AppointmentStatus } from '../../generated/prisma/enums.js';
import type { AuditService } from '../audit/audit.service.js';
import type { OutboxService } from '../notifications/outbox.service.js';
import { processDueFeedbackForClinic } from '../operations/feedback.service.js';
import { flagEligibleNoShowsForClinic } from '../operations/no-show.service.js';
import { expireDueWaitlistOffersForClinic } from '../operations/waiting-list.service.js';
import type { AvailabilityService } from '../scheduling/availability.service.js';
import { APPOINTMENT_TRANSITIONS } from './appointments.port.js';

const BATCH = 100;
const STALE_LOCK_MS = 5 * 60_000;
const BASE_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 60 * 60_000;
const MAX_ERROR_LENGTH = 500;

export interface AppointmentWorkerResult {
  expiredApprovals: number;
  expiredReschedules: number;
  deletedHolds: number;
  deletedIdempotency: number;
  sentEvents: number;
  failedEvents: number;
  deadEvents: number;
  expiredWaitlistOffers: number;
  expiredWaitlistEntries: number;
  reOfferedWaitlist: number;
  flaggedNoShows: number;
  feedbackSent: number;
  feedbackReminded: number;
  feedbackSkipped: number;
  feedbackExpired: number;
}

export interface ClaimedOutboxJob {
  id: string;
  tenantId: string;
  channel: string;
  template: string;
  eventType: string;
  payload: Prisma.JsonValue;
  dedupeKey: string;
  attempts: number;
  maxAttempts: number;
}

export type OutboxDeliveryHandler = (job: ClaimedOutboxJob) => Promise<void>;

export interface AppointmentWorkerOptions {
  now?: Date;
  /** Optional delivery hook; defaults to no-op dispatch for INTERNAL events only. */
  deliver?: OutboxDeliveryHandler;
  /** Optional AvailabilityService used for waiting-list offer expiry re-matching. */
  availability?: AvailabilityService;
}

export function computeOutboxBackoffMs(attempts: number): number {
  return Math.min(BASE_BACKOFF_MS * 2 ** attempts, MAX_BACKOFF_MS);
}

interface ApprovalCandidate {
  id: string;
  doctor_profile_id: string;
}

interface LockedAppointment {
  id: string;
  status: AppointmentStatus;
  approval_expires_at: Date | null;
  branch_id: string;
  doctor_profile_id: string;
  appointment_number: string;
}

interface RescheduleCandidate {
  id: string;
  appointment_id: string;
  doctor_profile_id: string;
}

interface LockedReschedule {
  id: string;
  previous_status: AppointmentStatus;
  hold_id: string | null;
}

interface ClaimedRow {
  id: string;
  tenant_id: string;
  channel: string;
  template: string;
  event_type: string;
  payload: Prisma.JsonValue;
  dedupe_key: string;
  attempts: number;
  max_attempts: number;
}

function canTransition(from: AppointmentStatus, to: AppointmentStatus): boolean {
  return APPOINTMENT_TRANSITIONS[from].includes(to);
}

async function expireAppointment(
  tx: Tx,
  audit: AuditService,
  outbox: OutboxService,
  tenantId: string,
  appt: LockedAppointment,
  reason: string,
  metadata: Prisma.InputJsonObject,
  now: Date,
): Promise<void> {
  if (!canTransition(appt.status, 'EXPIRED')) return;
  await tx.appointment.update({
    where: { id: appt.id },
    data: { status: 'EXPIRED', approvalExpiresAt: null },
  });
  await tx.appointmentHold.deleteMany({
    where: { tenantId, appointmentId: appt.id },
  });
  const statusLog = await tx.appointmentStatusLog.create({
    data: {
      tenantId,
      appointmentId: appt.id,
      fromStatus: appt.status,
      toStatus: 'EXPIRED',
      actorType: 'SYSTEM',
      actorId: null,
      actorName: null,
      reason,
      metadata,
    },
  });
  await outbox.enqueueAppointmentEvent(tx, {
    tenantId,
    appointmentId: appt.id,
    statusLogId: statusLog.id,
    eventType: 'appointment.expired',
    runAt: now,
    metadata: {
      branchId: appt.branch_id,
      doctorProfileId: appt.doctor_profile_id,
      appointmentNumber: appt.appointment_number,
      status: 'EXPIRED',
      fromStatus: appt.status,
    },
  });
  await audit.record(tx, null, {
    action: 'appointment.expired',
    entityType: 'appointment',
    entityId: appt.id,
    tenantId,
    metadata: {
      appointmentNumber: appt.appointment_number,
      fromStatus: appt.status,
      toStatus: 'EXPIRED',
      ...metadata,
    },
  });
}

async function expirePendingApprovalsForClinic(
  db: DbService,
  audit: AuditService,
  outbox: OutboxService,
  tenantId: string,
  now: Date,
): Promise<number> {
  let expired = 0;
  for (;;) {
    const candidates = await db.tenant({ tenantId, userId: '' }, (tx) =>
      tx.$queryRaw<ApprovalCandidate[]>`
        SELECT id, doctor_profile_id
        FROM appointments
        WHERE tenant_id = ${tenantId}::uuid
          AND status = 'PENDING_APPROVAL'
          AND approval_expires_at IS NOT NULL
          AND approval_expires_at <= ${now}
        ORDER BY approval_expires_at, id
        LIMIT ${BATCH}
      `,
    );
    if (candidates.length === 0) break;

    let processed = 0;
    for (const candidate of candidates) {
      const done = await db.tenant({ tenantId, userId: '' }, async (tx) => {
        // Match lifecycle lock ordering (doctor before appointment) with SKIP LOCKED.
        const [doctor] = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM doctor_profiles
          WHERE tenant_id = ${tenantId}::uuid AND id = ${candidate.doctor_profile_id}::uuid
          FOR UPDATE SKIP LOCKED
        `;
        if (!doctor) return false;

        const [appt] = await tx.$queryRaw<LockedAppointment[]>`
          SELECT id, status, approval_expires_at, branch_id, doctor_profile_id, appointment_number
          FROM appointments
          WHERE tenant_id = ${tenantId}::uuid
            AND id = ${candidate.id}::uuid
            AND status = 'PENDING_APPROVAL'
            AND approval_expires_at IS NOT NULL
            AND approval_expires_at <= ${now}
          FOR UPDATE SKIP LOCKED
        `;
        if (!appt) return false;

        await expireAppointment(tx, audit, outbox, tenantId, appt, 'Approval window expired.', { trigger: 'worker' }, now);
        return true;
      });
      if (done) {
        processed += 1;
        expired += 1;
      }
    }
    if (processed === 0 || candidates.length < BATCH) break;
  }
  return expired;
}

async function expireReschedulesForClinic(
  db: DbService,
  audit: AuditService,
  outbox: OutboxService,
  tenantId: string,
  now: Date,
): Promise<{ expiredReschedules: number; expiredApprovals: number }> {
  let expiredReschedules = 0;
  let expiredApprovals = 0;
  for (;;) {
    const candidates = await db.tenant({ tenantId, userId: '' }, (tx) =>
      tx.$queryRaw<RescheduleCandidate[]>`
        SELECT r.id, r.appointment_id, a.doctor_profile_id
        FROM appointment_reschedule_requests r
        JOIN appointments a
          ON a.tenant_id = r.tenant_id AND a.id = r.appointment_id
        WHERE r.tenant_id = ${tenantId}::uuid
          AND r.status = 'PENDING'
          AND r.expires_at IS NOT NULL
          AND r.expires_at <= ${now}
        ORDER BY r.expires_at, r.id
        LIMIT ${BATCH}
      `,
    );
    if (candidates.length === 0) break;

    let processed = 0;
    for (const candidate of candidates) {
      const outcome = await db.tenant({ tenantId, userId: '' }, async (tx) => {
        // Match lifecycle lock ordering (doctor before appointment) with SKIP LOCKED.
        const [doctor] = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM doctor_profiles
          WHERE tenant_id = ${tenantId}::uuid AND id = ${candidate.doctor_profile_id}::uuid
          FOR UPDATE SKIP LOCKED
        `;
        if (!doctor) return null;

        const [appt] = await tx.$queryRaw<LockedAppointment[]>`
          SELECT id, status, approval_expires_at, branch_id, doctor_profile_id, appointment_number
          FROM appointments
          WHERE tenant_id = ${tenantId}::uuid AND id = ${candidate.appointment_id}::uuid
          FOR UPDATE SKIP LOCKED
        `;
        if (!appt) return null;

        const [req] = await tx.$queryRaw<LockedReschedule[]>`
          SELECT id, previous_status, hold_id
          FROM appointment_reschedule_requests
          WHERE tenant_id = ${tenantId}::uuid
            AND id = ${candidate.id}::uuid
            AND status = 'PENDING'
            AND expires_at IS NOT NULL
            AND expires_at <= ${now}
          FOR UPDATE SKIP LOCKED
        `;
        if (!req) return null;

        await tx.appointmentRescheduleRequest.update({
          where: { id: req.id },
          data: {
            status: 'CANCELLED',
            decidedBy: null,
            decidedAt: now,
            decisionNote: 'Reschedule request expired before approval.',
          },
        });
        if (req.hold_id) {
          await tx.appointmentHold.deleteMany({ where: { id: req.hold_id, tenantId } });
        }

        if (appt.status !== 'RESCHEDULE_REQUESTED') {
          return { expiredApproval: false };
        }
        if (req.previous_status !== 'CONFIRMED' && req.previous_status !== 'PENDING_APPROVAL') {
          return { expiredApproval: false };
        }

        // If the underlying PENDING_APPROVAL lapsed while paused, transition to EXPIRED; otherwise restore previous_status.
        if (req.previous_status === 'PENDING_APPROVAL' && appt.approval_expires_at && appt.approval_expires_at <= now) {
          await expireAppointment(
            tx,
            audit,
            outbox,
            tenantId,
            appt,
            'Approval window expired while reschedule request expired.',
            { rescheduleRequestId: req.id, previousStatus: req.previous_status, action: 'reschedule_expired', trigger: 'worker' },
            now,
          );
          return { expiredApproval: true };
        }

        if (canTransition(appt.status, req.previous_status)) {
          await tx.appointment.update({
            where: { id: appt.id },
            data: { status: req.previous_status },
          });
          await tx.appointmentStatusLog.create({
            data: {
              tenantId,
              appointmentId: appt.id,
              fromStatus: appt.status,
              toStatus: req.previous_status,
              actorType: 'SYSTEM',
              actorId: null,
              actorName: null,
              reason: 'Reschedule request expired before approval.',
              metadata: { rescheduleRequestId: req.id, action: 'reschedule_expired', trigger: 'worker' },
            },
          });
          await audit.record(tx, null, {
            action: 'appointment.reschedule_expired',
            entityType: 'appointment',
            entityId: appt.id,
            tenantId,
            metadata: {
              appointmentNumber: appt.appointment_number,
              fromStatus: appt.status,
              toStatus: req.previous_status,
              rescheduleRequestId: req.id,
              trigger: 'worker',
            },
          });
        }
        return { expiredApproval: false };
      });
      if (outcome) {
        processed += 1;
        expiredReschedules += 1;
        if (outcome.expiredApproval) expiredApprovals += 1;
      }
    }
    if (processed === 0 || candidates.length < BATCH) break;
  }
  return { expiredReschedules, expiredApprovals };
}

async function processOutboxForClinic(
  db: DbService,
  tenantId: string,
  now: Date,
  deliver?: OutboxDeliveryHandler,
): Promise<{ sentEvents: number; failedEvents: number; deadEvents: number }> {
  let sentEvents = 0;
  let failedEvents = 0;
  let deadEvents = 0;
  const staleBefore = new Date(now.getTime() - STALE_LOCK_MS);
  // Leave WHATSAPP rows for the WhatsApp worker (unless custom handler) and never claim Phase 6 NOTIFY_EVENT rows.
  const channelFilter = deliver
    ? Prisma.sql`AND channel <> 'NOTIFY_EVENT'`
    : Prisma.sql`AND channel = 'INTERNAL'`;
  const handler: OutboxDeliveryHandler = deliver ?? (async () => {});

  for (;;) {
    const { deadIds, claimed } = await db.tenant({ tenantId, userId: '' }, async (tx) => {
      const deadRows = await tx.$queryRaw<{ id: string }[]>`
        WITH stale_dead AS (
          SELECT id
          FROM notification_jobs
          WHERE tenant_id = ${tenantId}::uuid
            AND status = 'PROCESSING'
            AND locked_at < ${staleBefore}
            AND attempts >= max_attempts
            ${channelFilter}
          ORDER BY locked_at, id
          LIMIT ${BATCH}
          FOR UPDATE SKIP LOCKED
        )
        UPDATE notification_jobs nj
        SET status = 'DEAD',
            locked_at = NULL,
            last_error = 'Processing lock expired after reaching max attempts.',
            updated_at = ${now}
        FROM stale_dead
        WHERE nj.id = stale_dead.id
        RETURNING nj.id
      `;

      const rows = await tx.$queryRaw<ClaimedRow[]>`
        WITH eligible AS (
          SELECT id
          FROM notification_jobs
          WHERE tenant_id = ${tenantId}::uuid
            AND (
              (status IN ('PENDING', 'FAILED') AND run_at <= ${now} AND attempts < max_attempts)
              OR (status = 'PROCESSING' AND locked_at < ${staleBefore} AND attempts < max_attempts)
            )
            ${channelFilter}
          ORDER BY run_at, created_at, id
          LIMIT ${BATCH}
          FOR UPDATE SKIP LOCKED
        )
        UPDATE notification_jobs nj
        SET status = 'PROCESSING',
            locked_at = ${now},
            attempts = nj.attempts + 1,
            updated_at = ${now}
        FROM eligible
        WHERE nj.id = eligible.id
        RETURNING nj.id, nj.tenant_id, nj.channel, nj.template, nj.event_type, nj.payload, nj.dedupe_key, nj.attempts, nj.max_attempts
      `;

      return {
        deadIds: deadRows,
        claimed: rows.map<ClaimedOutboxJob>((r) => ({
          id: r.id,
          tenantId: r.tenant_id,
          channel: r.channel,
          template: r.template,
          eventType: r.event_type,
          payload: r.payload,
          dedupeKey: r.dedupe_key,
          attempts: r.attempts,
          maxAttempts: r.max_attempts,
        })),
      };
    });

    deadEvents += deadIds.length;
    if (claimed.length === 0 && deadIds.length < BATCH) break;

    for (const job of claimed) {
      let failure: string | null = null;
      try {
        await handler(job);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        failure = message.slice(0, MAX_ERROR_LENGTH) || 'Delivery failed';
      }

      if (failure === null) {
        const updated = await db.tenant({ tenantId, userId: '' }, (tx) =>
          tx.notificationJob.updateMany({
            where: { id: job.id, tenantId, status: 'PROCESSING', lockedAt: now, attempts: job.attempts },
            data: { status: 'SENT', processedAt: now, lockedAt: null, lastError: null },
          }),
        );
        if (updated.count === 1) sentEvents += 1;
      } else if (job.attempts >= job.maxAttempts) {
        const updated = await db.tenant({ tenantId, userId: '' }, (tx) =>
          tx.notificationJob.updateMany({
            where: { id: job.id, tenantId, status: 'PROCESSING', lockedAt: now, attempts: job.attempts },
            data: { status: 'DEAD', lockedAt: null, lastError: failure },
          }),
        );
        if (updated.count === 1) deadEvents += 1;
      } else {
        const nextRunAt = new Date(now.getTime() + computeOutboxBackoffMs(job.attempts));
        const updated = await db.tenant({ tenantId, userId: '' }, (tx) =>
          tx.notificationJob.updateMany({
            where: { id: job.id, tenantId, status: 'PROCESSING', lockedAt: now, attempts: job.attempts },
            data: { status: 'FAILED', lockedAt: null, lastError: failure, runAt: nextRunAt },
          }),
        );
        if (updated.count === 1) failedEvents += 1;
      }
    }

    if (claimed.length < BATCH && deadIds.length < BATCH) break;
  }

  return { sentEvents, failedEvents, deadEvents };
}

/**
 * Expires overdue approvals and reschedule requests, purges stale holds and idempotency
 * keys, and dispatches due notification outbox rows one clinic at a time without widening RLS.
 */
export async function runAppointmentWorkerTick(
  db: DbService,
  audit: AuditService,
  outbox: OutboxService,
  opts: AppointmentWorkerOptions = {},
): Promise<AppointmentWorkerResult> {
  const now = opts.now ?? new Date();
  const result: AppointmentWorkerResult = {
    expiredApprovals: 0,
    expiredReschedules: 0,
    deletedHolds: 0,
    deletedIdempotency: 0,
    sentEvents: 0,
    failedEvents: 0,
    deadEvents: 0,
    expiredWaitlistOffers: 0,
    expiredWaitlistEntries: 0,
    reOfferedWaitlist: 0,
    flaggedNoShows: 0,
    feedbackSent: 0,
    feedbackReminded: 0,
    feedbackSkipped: 0,
    feedbackExpired: 0,
  };

  const clinics = await db.platform('', (tx) => tx.clinic.findMany({ select: { id: true } }));
  for (const { id: tenantId } of clinics) {
    result.expiredApprovals += await expirePendingApprovalsForClinic(db, audit, outbox, tenantId, now);

    const reschedules = await expireReschedulesForClinic(db, audit, outbox, tenantId, now);
    result.expiredReschedules += reschedules.expiredReschedules;
    // Also includes any underlying PENDING_APPROVAL that lapsed while the reschedule was pending.
    result.expiredApprovals += reschedules.expiredApprovals;

    const purged = await db.tenant({ tenantId, userId: '' }, async (tx) => ({
      holds: (await tx.appointmentHold.deleteMany({ where: { tenantId, expiresAt: { lte: now } } })).count,
      idempotency: (await tx.idempotencyRecord.deleteMany({ where: { tenantId, expiresAt: { lte: now } } })).count,
    }));
    result.deletedHolds += purged.holds;
    result.deletedIdempotency += purged.idempotency;

    const dispatched = await processOutboxForClinic(db, tenantId, now, opts.deliver);
    result.sentEvents += dispatched.sentEvents;
    result.failedEvents += dispatched.failedEvents;
    result.deadEvents += dispatched.deadEvents;

    if (opts.availability) {
      const wl = await expireDueWaitlistOffersForClinic(db, audit, outbox, opts.availability, tenantId, now);
      result.expiredWaitlistOffers += wl.expiredOffers;
      result.expiredWaitlistEntries += wl.expiredEntries;
      result.reOfferedWaitlist += wl.reOffered;
    }

    result.flaggedNoShows += await flagEligibleNoShowsForClinic(db, audit, tenantId, now);

    const fb = await processDueFeedbackForClinic(db, audit, outbox, tenantId, now);
    result.feedbackSent += fb.sent;
    result.feedbackReminded += fb.reminded;
    result.feedbackSkipped += fb.skipped;
    result.feedbackExpired += fb.expired;
  }

  return result;
}
