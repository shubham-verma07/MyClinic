import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DbService } from '../src/database/db.service.js';
import { runAppointmentWorkerTick } from '../src/modules/appointments/appointments-worker.js';
import { AuditService } from '../src/modules/audit/audit.service.js';
import { OutboxService } from '../src/modules/notifications/outbox.service.js';
import { localDay } from '../src/modules/scheduling/time.js';
import { Harness, uniq, uniqEmail, type Client, type ClinicFixture } from './harness.js';

const MON = '2030-01-07';
const TUE = '2030-01-08';
const TODAY = localDay(new Date(), 'Asia/Kolkata');

let h: Harness;
let db: DbService;
let audit: AuditService;
let outbox: OutboxService;

beforeAll(async () => {
  h = await Harness.start();
  db = h.app.get(DbService);
  audit = h.app.get(AuditService);
  outbox = h.app.get(OutboxService);
});
afterAll(() => h.stop());

const at = (date: string, time: string) => new Date(`${date}T${time}:00+05:30`).toISOString();

interface WorkerFixture {
  clinic: ClinicFixture;
  admin: Client;
  main: string;
  doctorId: string;
  patientId: string;
  patientPhone: string;
}

async function setupFixture(requireApprovalForStaff = true): Promise<WorkerFixture> {
  const clinic = await h.clinic();
  const branchRes = await clinic.admin.post('/clinic/branches', { name: 'Main' });
  if (branchRes.status !== 201) throw new Error(JSON.stringify(branchRes.body));
  const main = branchRes.body.id as string;

  const docRes = await clinic.admin.post('/doctors', {
    email: uniqEmail('doc'),
    displayName: 'Dr. Worker',
    branchIds: [main],
    consultationMinutes: 30,
  });
  if (docRes.status !== 201) throw new Error(JSON.stringify(docRes.body));
  const doctorId = docRes.body.doctor.id as string;

  const schedRes = await clinic.admin.put(`/doctors/${doctorId}/schedule`, {
    effectiveFrom: TODAY,
    sessions: [
      { weekday: 1, branchId: main, start: '09:00', end: '13:00' },
      { weekday: 2, branchId: main, start: '09:00', end: '13:00' },
    ],
  });
  if (schedRes.status !== 200) throw new Error(JSON.stringify(schedRes.body));

  const rulesRes = await clinic.admin.patch('/scheduling-settings', {
    requireApprovalForStaff,
    approvalExpiryMinutes: 15,
    reschedulePolicy: 'APPROVAL',
  });
  if (rulesRes.status !== 200) throw new Error(JSON.stringify(rulesRes.body));

  const patientPhone = '+919811122233';
  const patRes = await clinic.admin.post('/clinic/patients', { fullName: 'Rhea Sen', phone: patientPhone });
  if (patRes.status !== 201) throw new Error(JSON.stringify(patRes.body));

  return { clinic, admin: clinic.admin, main, doctorId, patientId: patRes.body.id as string, patientPhone };
}

describe('appointment expiry & outbox worker', () => {
  it('expires overdue PENDING_APPROVAL, emits appointment.expired without PII, and frees slot for rebooking', async () => {
    const f = await setupFixture(true);
    const created = await f.admin.post('/appointments', {
      branchId: f.main,
      doctorId: f.doctorId,
      patientId: f.patientId,
      startsAt: at(MON, '10:00'),
      notes: 'Confidential patient complaint',
    });
    expect(created.status).toBe(201);
    expect(created.body.status).toBe('PENDING_APPROVAL');
    const apptId = created.body.id as string;

    // A second pending appointment with a future expiry must remain untouched.
    const active = await f.admin.post('/appointments', {
      branchId: f.main,
      doctorId: f.doctorId,
      patientId: f.patientId,
      startsAt: at(MON, '10:30'),
    });
    expect(active.status).toBe(201);
    const activeId = active.body.id as string;

    const now = new Date();
    const past = new Date(now.getTime() - 60_000);
    const future = new Date(now.getTime() + 60 * 60_000);

    await h.owner.query(
      'UPDATE appointments SET approval_expires_at = $1 WHERE id = $2',
      [past, apptId],
    );
    await h.owner.query(
      'UPDATE appointments SET approval_expires_at = $1 WHERE id = $2',
      [future, activeId],
    );
    // Attach an APPROVAL hold to verify it is cleaned up alongside the expiry.
    const holdId = randomUUID();
    await h.owner.query(
      `INSERT INTO appointment_holds (id, tenant_id, doctor_profile_id, branch_id, appointment_id, kind, starts_at, ends_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, 'APPROVAL', $6, $7, $8)`,
      [
        holdId,
        f.clinic.id,
        f.doctorId,
        f.main,
        apptId,
        at(MON, '10:00'),
        at(MON, '10:30'),
        future,
      ],
    );

    const tick = await runAppointmentWorkerTick(db, audit, outbox, { now });
    expect(tick.expiredApprovals).toBeGreaterThanOrEqual(1);

    const apptRows = await h.owner.query(
      'SELECT status, approval_expires_at FROM appointments WHERE id = ANY($1::uuid[]) ORDER BY id',
      [[apptId, activeId]],
    );
    const byId = new Map(apptRows.rows.map((r) => [r.status, r]));
    expect((await h.owner.query('SELECT status, approval_expires_at FROM appointments WHERE id = $1', [apptId])).rows[0]).toEqual({
      status: 'EXPIRED',
      approval_expires_at: null,
    });
    expect((await h.owner.query('SELECT status FROM appointments WHERE id = $1', [activeId])).rows[0].status).toBe('PENDING_APPROVAL');
    expect(byId.has('EXPIRED')).toBe(true);

    // Approval hold is deleted.
    const holdRows = await h.owner.query('SELECT id FROM appointment_holds WHERE id = $1', [holdId]);
    expect(holdRows.rowCount).toBe(0);

    // Status log recorded as SYSTEM.
    const logs = await h.owner.query(
      `SELECT from_status, to_status, actor_type FROM appointment_status_logs
       WHERE tenant_id = $1 AND appointment_id = $2 AND to_status = 'EXPIRED'`,
      [f.clinic.id, apptId],
    );
    expect(logs.rowCount).toBe(1);
    expect(logs.rows[0]).toEqual({
      from_status: 'PENDING_APPROVAL',
      to_status: 'EXPIRED',
      actor_type: 'SYSTEM',
    });

    // Outbox event appointment.expired was emitted, processed to SENT, and contains no raw PII.
    const events = await h.owner.query(
      `SELECT event_type, status, payload, processed_at, locked_at FROM notification_jobs
       WHERE tenant_id = $1 AND channel = 'INTERNAL' AND event_type = 'appointment.expired' AND payload->>'appointmentId' = $2`,
      [f.clinic.id, apptId],
    );
    expect(events.rowCount).toBe(1);
    expect(events.rows[0].status).toBe('SENT');
    expect(events.rows[0].processed_at).not.toBeNull();
    expect(events.rows[0].locked_at).toBeNull();
    const serialized = JSON.stringify(events.rows[0].payload);
    expect(serialized).not.toContain(f.patientPhone);
    expect(serialized).not.toContain('9811122233');
    expect(serialized).not.toContain('Confidential patient complaint');

    // Audit log recorded.
    const audits = await h.owner.query(
      `SELECT action, actor_type FROM audit_logs WHERE tenant_id = $1 AND entity_id = $2 AND action = 'appointment.expired'`,
      [f.clinic.id, apptId],
    );
    expect(audits.rowCount).toBe(1);
    expect(audits.rows[0].actor_type).toBe('SYSTEM');

    // Slot is now free for a new booking.
    const rebook = await f.admin.post('/appointments', {
      branchId: f.main,
      doctorId: f.doctorId,
      patientId: f.patientId,
      startsAt: at(MON, '10:00'),
    });
    expect(rebook.status).toBe(201);

    // Re-running the worker is idempotent and does not duplicate logs or events.
    const replay = await runAppointmentWorkerTick(db, audit, outbox, { now: new Date(now.getTime() + 1_000) });
    expect(replay.expiredApprovals).toBe(0);
    const logsAfter = await h.owner.query(
      `SELECT id FROM appointment_status_logs WHERE tenant_id = $1 AND appointment_id = $2 AND to_status = 'EXPIRED'`,
      [f.clinic.id, apptId],
    );
    const eventsAfter = await h.owner.query(
      `SELECT id FROM notification_jobs WHERE tenant_id = $1 AND channel = 'INTERNAL' AND event_type = 'appointment.expired' AND payload->>'appointmentId' = $2`,
      [f.clinic.id, apptId],
    );
    expect(logsAfter.rowCount).toBe(1);
    expect(eventsAfter.rowCount).toBe(1);
  });

  it('expires reschedule on CONFIRMED appointment by restoring CONFIRMED (never EXPIRED) and freeing proposed hold', async () => {
    const f = await setupFixture(false);
    const created = await f.admin.post('/appointments', {
      branchId: f.main,
      doctorId: f.doctorId,
      patientId: f.patientId,
      startsAt: at(MON, '11:00'),
    });
    expect(created.status).toBe(201);
    expect(created.body.status).toBe('CONFIRMED');
    const apptId = created.body.id as string;

    const suggested = await f.admin.post(`/appointments/${apptId}/suggest-alternative`, {
      branchId: f.main,
      startsAt: at(TUE, '10:00'),
      reason: 'Doctor shifted morning clinic',
    });
    expect(suggested.status).toBe(200);
    expect(suggested.body.status).toBe('RESCHEDULE_REQUESTED');
    const reqId = suggested.body.rescheduleRequest.id as string;

    const now = new Date();
    await h.owner.query(
      'UPDATE appointment_reschedule_requests SET expires_at = $1 WHERE id = $2',
      [new Date(now.getTime() - 60_000), reqId],
    );

    const tick = await runAppointmentWorkerTick(db, audit, outbox, { now });
    expect(tick.expiredReschedules).toBeGreaterThanOrEqual(1);

    const appt = await h.owner.query('SELECT status, starts_at FROM appointments WHERE id = $1', [apptId]);
    expect(appt.rows[0].status).toBe('CONFIRMED');
    expect(new Date(appt.rows[0].starts_at).toISOString()).toBe(at(MON, '11:00'));

    const reqRow = await h.owner.query(
      'SELECT status, decided_by, hold_id FROM appointment_reschedule_requests WHERE id = $1',
      [reqId],
    );
    expect(reqRow.rows[0].status).toBe('CANCELLED');
    expect(reqRow.rows[0].decided_by).toBeNull();

    const holdRows = await h.owner.query('SELECT id FROM appointment_holds WHERE id = $1', [reqRow.rows[0].hold_id]);
    expect(holdRows.rowCount).toBe(0);

    // Must NOT emit appointment.expired.
    const expiredEvents = await h.owner.query(
      `SELECT id FROM notification_jobs WHERE tenant_id = $1 AND event_type = 'appointment.expired' AND payload->>'appointmentId' = $2`,
      [f.clinic.id, apptId],
    );
    expect(expiredEvents.rowCount).toBe(0);

    const audits = await h.owner.query(
      `SELECT action, metadata FROM audit_logs WHERE tenant_id = $1 AND entity_id = $2 AND action = 'appointment.reschedule_expired'`,
      [f.clinic.id, apptId],
    );
    expect(audits.rowCount).toBe(1);
    expect(audits.rows[0].metadata.toStatus).toBe('CONFIRMED');

    // Proposed slot is now free for another booking.
    const bookProposed = await f.admin.post('/appointments', {
      branchId: f.main,
      doctorId: f.doctorId,
      patientId: f.patientId,
      startsAt: at(TUE, '10:00'),
    });
    expect(bookProposed.status).toBe(201);
  });

  it('expires reschedule on PENDING_APPROVAL: restores PENDING_APPROVAL if unexpired, moves to EXPIRED if approval lapsed', async () => {
    const f = await setupFixture(true);
    const stillValid = await f.admin.post('/appointments', {
      branchId: f.main,
      doctorId: f.doctorId,
      patientId: f.patientId,
      startsAt: at(MON, '09:00'),
    });
    const lapsed = await f.admin.post('/appointments', {
      branchId: f.main,
      doctorId: f.doctorId,
      patientId: f.patientId,
      startsAt: at(MON, '09:30'),
    });
    expect(stillValid.status).toBe(201);
    expect(lapsed.status).toBe(201);

    const req1 = await f.admin.post(`/appointments/${stillValid.body.id}/suggest-alternative`, {
      branchId: f.main,
      startsAt: at(TUE, '10:30'),
    });
    const req2 = await f.admin.post(`/appointments/${lapsed.body.id}/suggest-alternative`, {
      branchId: f.main,
      startsAt: at(TUE, '11:00'),
    });
    expect(req1.status).toBe(200);
    expect(req2.status).toBe(200);

    const now = new Date();
    const past = new Date(now.getTime() - 60_000);
    const future = new Date(now.getTime() + 30 * 60_000);

    await h.owner.query('UPDATE appointments SET approval_expires_at = $1 WHERE id = $2', [future, stillValid.body.id]);
    await h.owner.query('UPDATE appointments SET approval_expires_at = $1 WHERE id = $2', [past, lapsed.body.id]);
    await h.owner.query(
      'UPDATE appointment_reschedule_requests SET expires_at = $1 WHERE id = ANY($2::uuid[])',
      [past, [req1.body.rescheduleRequest.id, req2.body.rescheduleRequest.id]],
    );

    const tick = await runAppointmentWorkerTick(db, audit, outbox, { now });
    expect(tick.expiredReschedules).toBeGreaterThanOrEqual(2);

    const row1 = (await h.owner.query('SELECT status, approval_expires_at FROM appointments WHERE id = $1', [stillValid.body.id])).rows[0];
    expect(row1.status).toBe('PENDING_APPROVAL');
    expect(new Date(row1.approval_expires_at).getTime()).toBe(future.getTime());

    const row2 = (await h.owner.query('SELECT status, approval_expires_at FROM appointments WHERE id = $1', [lapsed.body.id])).rows[0];
    expect(row2.status).toBe('EXPIRED');
    expect(row2.approval_expires_at).toBeNull();

    // Unexpired PENDING_APPROVAL must not emit appointment.expired; lapsed one must.
    const ev1 = await h.owner.query(
      `SELECT id FROM notification_jobs WHERE tenant_id = $1 AND event_type = 'appointment.expired' AND payload->>'appointmentId' = $2`,
      [f.clinic.id, stillValid.body.id],
    );
    const ev2 = await h.owner.query(
      `SELECT id FROM notification_jobs WHERE tenant_id = $1 AND channel = 'INTERNAL' AND event_type = 'appointment.expired' AND payload->>'appointmentId' = $2`,
      [f.clinic.id, lapsed.body.id],
    );
    expect(ev1.rowCount).toBe(0);
    expect(ev2.rowCount).toBe(1);

    // Lapsed appointment's original slot is freed.
    const rebookLapsed = await f.admin.post('/appointments', {
      branchId: f.main,
      doctorId: f.doctorId,
      patientId: f.patientId,
      startsAt: at(MON, '09:30'),
    });
    expect(rebookLapsed.status).toBe(201);
  });

  it('purges expired holds and idempotency records while preserving unexpired rows', async () => {
    const f = await setupFixture(true);
    const now = new Date();
    const past = new Date(now.getTime() - 60_000);
    const future = new Date(now.getTime() + 60 * 60_000);

    const expiredHoldId = randomUUID();
    const freshHoldId = randomUUID();
    await h.owner.query(
      `INSERT INTO appointment_holds (id, tenant_id, doctor_profile_id, branch_id, kind, starts_at, ends_at, expires_at)
       VALUES
         ($1, $3, $4, $5, 'CHECKOUT', $6, $7, $8),
         ($2, $3, $4, $5, 'CHECKOUT', $9, $10, $11)`,
      [
        expiredHoldId,
        freshHoldId,
        f.clinic.id,
        f.doctorId,
        f.main,
        at(MON, '12:00'),
        at(MON, '12:30'),
        past,
        at(MON, '12:30'),
        at(MON, '13:00'),
        future,
      ],
    );

    const expiredKey = uniq('idem-old');
    const freshKey = uniq('idem-new');
    await h.owner.query(
      `INSERT INTO idempotency_records (id, tenant_id, scope, idempotency_key, request_hash, status_code, response_body, expires_at)
       VALUES
         ($1, $3, 'appointments.create', $4, $6, 201, '{}'::jsonb, $7),
         ($2, $3, 'appointments.create', $5, $6, 201, '{}'::jsonb, $8)`,
      [
        randomUUID(),
        randomUUID(),
        f.clinic.id,
        expiredKey,
        freshKey,
        'a'.repeat(64),
        past,
        future,
      ],
    );

    const tick = await runAppointmentWorkerTick(db, audit, outbox, { now });
    expect(tick.deletedHolds).toBeGreaterThanOrEqual(1);
    expect(tick.deletedIdempotency).toBeGreaterThanOrEqual(1);

    expect((await h.owner.query('SELECT id FROM appointment_holds WHERE id = $1', [expiredHoldId])).rowCount).toBe(0);
    expect((await h.owner.query('SELECT id FROM appointment_holds WHERE id = $1', [freshHoldId])).rowCount).toBe(1);
    expect((await h.owner.query('SELECT id FROM idempotency_records WHERE tenant_id = $1 AND idempotency_key = $2', [f.clinic.id, expiredKey])).rowCount).toBe(0);
    expect((await h.owner.query('SELECT id FROM idempotency_records WHERE tenant_id = $1 AND idempotency_key = $2', [f.clinic.id, freshKey])).rowCount).toBe(1);
  });

  it('reclaims stale PROCESSING rows (>5m), retries with exponential backoff, caps at 1h, and marks DEAD at max_attempts', async () => {
    const f = await setupFixture(true);
    const t0 = new Date('2030-01-01T10:00:00.000Z');
    const staleId = randomUUID();
    const freshLockId = randomUUID();
    const exhaustedStaleId = randomUUID();
    const retryId = randomUUID();
    const capId = randomUUID();
    const whatsappId = randomUUID();

    // Default worker tick (no custom deliver) leaves due WHATSAPP rows untouched.
    await h.owner.query(
      `INSERT INTO notification_jobs (id, tenant_id, channel, template, event_type, payload, dedupe_key, status, attempts, max_attempts, run_at, locked_at)
       VALUES ($1, $2, 'WHATSAPP', 'booking_confirmed', 'booking_confirmed', '{}'::jsonb, $3, 'PENDING', 0, 5, $4, NULL)`,
      [whatsappId, f.clinic.id, uniq('whatsapp'), t0],
    );
    await runAppointmentWorkerTick(db, audit, outbox, { now: t0 });
    expect((await h.owner.query('SELECT status FROM notification_jobs WHERE id = $1', [whatsappId])).rows[0].status).toBe('PENDING');

    await h.owner.query(
      `INSERT INTO notification_jobs (id, tenant_id, channel, template, event_type, payload, dedupe_key, status, attempts, max_attempts, run_at, locked_at)
       VALUES
         ($1, $6, 'INTERNAL', 'appointment.created', 'appointment.created', '{}'::jsonb, $7, 'PROCESSING', 1, 5, $12, $13),
         ($2, $6, 'INTERNAL', 'appointment.created', 'appointment.created', '{}'::jsonb, $8, 'PROCESSING', 1, 5, $12, $14),
         ($3, $6, 'INTERNAL', 'appointment.created', 'appointment.created', '{}'::jsonb, $9, 'PROCESSING', 3, 3, $12, $13),
         ($4, $6, 'INTERNAL', 'appointment.approved', 'appointment.approved', '{}'::jsonb, $10, 'PENDING', 0, 3, $12, NULL),
         ($5, $6, 'INTERNAL', 'appointment.approved', 'appointment.approved', '{}'::jsonb, $11, 'FAILED', 10, 20, $12, NULL)`,
      [
        staleId,
        freshLockId,
        exhaustedStaleId,
        retryId,
        capId,
        f.clinic.id,
        uniq('stale'),
        uniq('fresh-lock'),
        uniq('exhausted-stale'),
        uniq('retry'),
        uniq('cap'),
        t0,
        new Date(t0.getTime() - 6 * 60_000), // >5m stale
        new Date(t0.getTime() - 2 * 60_000), // <5m fresh lock
      ],
    );

    const delivered: string[] = [];
    const failError = `boom-${'x'.repeat(600)}`;
    const tick1 = await runAppointmentWorkerTick(db, audit, outbox, {
      now: t0,
      deliver: async (job) => {
        delivered.push(job.id);
        if (job.id === retryId || job.id === capId) throw new Error(failError);
      },
    });

    // staleId succeeds; freshLockId untouched; exhaustedStaleId marked DEAD; retryId & capId fail.
    expect(delivered).toContain(staleId);
    expect(delivered).toContain(retryId);
    expect(delivered).toContain(capId);
    expect(delivered).not.toContain(freshLockId);
    expect(delivered).not.toContain(exhaustedStaleId);
    expect(tick1.sentEvents).toBeGreaterThanOrEqual(1);
    expect(tick1.failedEvents).toBeGreaterThanOrEqual(2);
    expect(tick1.deadEvents).toBeGreaterThanOrEqual(1);

    const staleRow = (await h.owner.query('SELECT status, attempts, locked_at, processed_at FROM notification_jobs WHERE id = $1', [staleId])).rows[0];
    expect(staleRow.status).toBe('SENT');
    expect(staleRow.attempts).toBe(2);
    expect(staleRow.locked_at).toBeNull();
    expect(staleRow.processed_at).not.toBeNull();

    expect((await h.owner.query('SELECT status FROM notification_jobs WHERE id = $1', [freshLockId])).rows[0].status).toBe('PROCESSING');
    expect((await h.owner.query('SELECT status, locked_at FROM notification_jobs WHERE id = $1', [exhaustedStaleId])).rows[0]).toEqual({
      status: 'DEAD',
      locked_at: null,
    });

    // retryId: attempts=1 -> backoff min(30s * 2^1, 1h) = 60s; last_error truncated to 500 chars.
    const retry1 = (await h.owner.query('SELECT status, attempts, run_at, locked_at, last_error FROM notification_jobs WHERE id = $1', [retryId])).rows[0];
    expect(retry1.status).toBe('FAILED');
    expect(retry1.attempts).toBe(1);
    expect(retry1.locked_at).toBeNull();
    expect(new Date(retry1.run_at).getTime()).toBe(t0.getTime() + 60_000);
    expect(retry1.last_error.length).toBeLessThanOrEqual(500);

    // capId: attempts=11 -> backoff capped at 1h (3_600_000ms).
    const cap1 = (await h.owner.query('SELECT status, attempts, run_at FROM notification_jobs WHERE id = $1', [capId])).rows[0];
    expect(cap1.status).toBe('FAILED');
    expect(cap1.attempts).toBe(11);
    expect(new Date(cap1.run_at).getTime()).toBe(t0.getTime() + 3_600_000);

    // Before backoff elapses, retryId is NOT retried.
    delivered.length = 0;
    await runAppointmentWorkerTick(db, audit, outbox, {
      now: new Date(t0.getTime() + 59_000),
      deliver: async (job) => {
        delivered.push(job.id);
        if (job.id === retryId) throw new Error('should not run yet');
      },
    });
    expect(delivered).not.toContain(retryId);

    // At t0 + 60s, retryId attempts #2 fails -> backoff min(30s * 2^2, 1h) = 120s.
    const t2 = new Date(t0.getTime() + 60_000);
    await runAppointmentWorkerTick(db, audit, outbox, {
      now: t2,
      deliver: async (job) => {
        if (job.id === retryId) throw new Error('fail-2');
      },
    });
    const retry2 = (await h.owner.query('SELECT status, attempts, run_at, last_error FROM notification_jobs WHERE id = $1', [retryId])).rows[0];
    expect(retry2.status).toBe('FAILED');
    expect(retry2.attempts).toBe(2);
    expect(new Date(retry2.run_at).getTime()).toBe(t2.getTime() + 120_000);
    expect(retry2.last_error).toBe('fail-2');

    // At t2 + 120s, retryId attempts #3 (= max_attempts) fails -> DEAD.
    const t3 = new Date(t2.getTime() + 120_000);
    const tick3 = await runAppointmentWorkerTick(db, audit, outbox, {
      now: t3,
      deliver: async (job) => {
        if (job.id === retryId) throw new Error('fail-3');
      },
    });
    expect(tick3.deadEvents).toBeGreaterThanOrEqual(1);
    const retry3 = (await h.owner.query('SELECT status, attempts, locked_at, last_error FROM notification_jobs WHERE id = $1', [retryId])).rows[0];
    expect(retry3.status).toBe('DEAD');
    expect(retry3.attempts).toBe(3);
    expect(retry3.locked_at).toBeNull();
    expect(retry3.last_error).toBe('fail-3');

    // Replaying later never re-delivers SENT or DEAD rows.
    delivered.length = 0;
    await runAppointmentWorkerTick(db, audit, outbox, {
      now: new Date(t3.getTime() + 2 * 3_600_000),
      deliver: async (job) => {
        delivered.push(job.id);
      },
    });
    expect(delivered).not.toContain(staleId);
    expect(delivered).not.toContain(retryId);
    expect(delivered).not.toContain(exhaustedStaleId);
  });

  it('does not overwrite a reclaimed outbox lease when a stalled worker finishes late', async () => {
    const f = await setupFixture(true);
    const jobId = randomUUID();
    const t0 = new Date('2030-02-01T10:00:00.000Z');
    const tReclaim = new Date(t0.getTime() + 6 * 60_000);
    await h.owner.query(
      `INSERT INTO notification_jobs (id, tenant_id, channel, template, event_type, status, payload, dedupe_key, run_at, attempts, max_attempts)
       VALUES ($1, $2, 'INTERNAL', 'appointment.created', 'appointment.created', 'PENDING', '{}'::jsonb, $3, $4, 0, 3)`,
      [jobId, f.clinic.id, uniq('lease-fence'), t0],
    );

    const lateTick = await runAppointmentWorkerTick(db, audit, outbox, {
      now: t0,
      deliver: async (job) => {
        if (job.id === jobId) {
          // Simulate Worker B reclaiming the lease after 5m while Worker A is still running.
          await h.owner.query(
            `UPDATE notification_jobs SET status = 'PROCESSING', locked_at = $2, attempts = 2 WHERE id = $1`,
            [jobId, tReclaim],
          );
        }
      },
    });
    expect(lateTick.sentEvents).toBe(0);

    const row = (await h.owner.query('SELECT status, locked_at, attempts FROM notification_jobs WHERE id = $1', [jobId])).rows[0];
    expect(row.status).toBe('PROCESSING');
    expect(new Date(row.locked_at).getTime()).toBe(tReclaim.getTime());
    expect(row.attempts).toBe(2);
  });
});
