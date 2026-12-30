import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CryptoService } from '../src/crypto/crypto.service.js';
import { AppointmentsService } from '../src/modules/appointments/appointments.service.js';
import { WhatsappBookingService } from '../src/modules/whatsapp/whatsapp-booking.service.js';
import type { Harness as HarnessType } from './harness.js';

let h: HarnessType;
let booking: WhatsappBookingService;
let appointments: AppointmentsService;
let uniqEmail: (p: string) => string;

async function makeDoctor(admin: Awaited<ReturnType<HarnessType['clinic']>>['admin'], clinicId: string, branchIds: string[], name: string, withSchedule = true) {
  const res = await admin.post('/doctors', {
    email: uniqEmail('p1-doc'),
    displayName: name,
    specialization: 'General medicine',
    branchIds,
  });
  expect(res.status).toBe(201);
  await h.accept(res.body.invitation, clinicId);
  if (withSchedule) {
    const sched = await admin.put(`/doctors/${res.body.doctor.id}/schedule`, {
      effectiveFrom: new Date().toISOString().slice(0, 10),
      consultationMinutes: 30,
      bufferMinutes: 0,
      slotIntervalMinutes: 30,
      sessions: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
        weekday,
        branchId: branchIds[0],
        start: '09:00',
        end: '17:00',
      })),
    });
    expect(sched.status, JSON.stringify(sched.body)).toBe(200);
  }
  return res.body.doctor.id as string;
}

beforeAll(async () => {
  const { Harness, uniqEmail: mkEmail } = await import('./harness.js');
  uniqEmail = mkEmail;
  h = await Harness.start();
  booking = h.app.get(WhatsappBookingService);
  appointments = h.app.get(AppointmentsService);
});

afterAll(() => h.stop());

describe('DocDin Phase 1 — smart conditional booking, concurrency & approval conflicts', () => {
  it('skips branch & doctor selection when only 1 active branch and 1 bookable doctor exist, and still shows both in confirmation summary', async () => {
    const c = await h.clinic();
    const br = await c.admin.post('/clinic/branches', { name: 'Single Branch', city: 'Pune' });
    expect(br.status).toBe(201);
    await makeDoctor(c.admin, c.id, [br.body.id], 'Dr. Solo');
    // Inactive/unscheduled doctor must NOT count as eligible
    await makeDoctor(c.admin, c.id, [br.body.id], 'Dr. Unscheduled', false);

    const phone = '+919876511101';
    const cipher = await h.app.get(CryptoService).forTenant({ tenantId: c.id, userId: '' });
    const phoneIndex = cipher.lookup('patients.phone_encrypted', phone);
    const send = (text: string) =>
      booking.handleInboundMessage({ tenantId: c.id, accountId: null, fromPhone: phone, phoneIndex, text, now: new Date() });

    const welcome = await send('Hi');
    expect(welcome!.reply).toContain('Which language would you prefer?');
    expect(welcome!.reply).toContain('आप किस भाषा में बात करना चाहेंगे?');
    await send('2'); // Hindi
    const afterBook = await send('1'); // Book Appointment -> skips BOTH branch AND doctor!
    expect(afterBook!.reply).toContain('उपलब्ध तारीखें');
    expect(afterBook!.reply).not.toContain('ब्रांच चुनें');
    expect(afterBook!.reply).not.toContain('डॉक्टर चुनें');

    await send('1'); // date
    await send('1'); // slot
    const summary = await send('Ravi Kumar');
    expect(summary!.reply).toContain('Single Branch');
    expect(summary!.reply).toContain('Dr. Solo');
    expect(summary!.reply).toContain('Ravi Kumar');
    expect(summary!.reply).toContain('क्या आप अपॉइंटमेंट बुक करना चाहते हैं?');

    // Language change from main menu switches to English cleanly
    await send('3'); // cancel flow back to menu
    await send('6'); // change language
    const enMenu = await send('1'); // English
    expect(enMenu!.reply).toContain('How can we help you today?');
  });

  it('skips branch only when 1 branch + 2 doctors, and skips doctor only when selected branch in multi-branch clinic has 1 doctor', async () => {
    // Case A: 1 branch, 2 bookable doctors -> skip branch, show doctor selection
    const c1 = await h.clinic();
    const b1 = await c1.admin.post('/clinic/branches', { name: 'Main Branch' });
    await makeDoctor(c1.admin, c1.id, [b1.body.id], 'Dr. One');
    await makeDoctor(c1.admin, c1.id, [b1.body.id], 'Dr. Two');
    const cipher1 = await h.app.get(CryptoService).forTenant({ tenantId: c1.id, userId: '' });
    const phone1 = '+919876511102';
    const idx1 = cipher1.lookup('patients.phone_encrypted', phone1);
    await booking.handleInboundMessage({ tenantId: c1.id, accountId: null, fromPhone: phone1, phoneIndex: idx1, text: 'Hi' });
    await booking.handleInboundMessage({ tenantId: c1.id, accountId: null, fromPhone: phone1, phoneIndex: idx1, text: '1' }); // EN
    const c1Book = await booking.handleInboundMessage({ tenantId: c1.id, accountId: null, fromPhone: phone1, phoneIndex: idx1, text: '1' });
    expect(c1Book!.reply).toContain('Choose a doctor at Main Branch');
    expect(c1Book!.reply).not.toContain('select a branch');

    // Case B: 2 branches (Alpha has 1 doctor, Beta has 2 doctors)
    const c2 = await h.clinic();
    const alpha = await c2.admin.post('/clinic/branches', { name: 'Alpha' });
    const beta = await c2.admin.post('/clinic/branches', { name: 'Beta' });
    await makeDoctor(c2.admin, c2.id, [alpha.body.id], 'Dr. Alpha Only');
    const dBeta1 = await makeDoctor(c2.admin, c2.id, [beta.body.id], 'Dr. Beta 1');
    const dBeta2 = await makeDoctor(c2.admin, c2.id, [beta.body.id], 'Dr. Beta 2');
    // Assign schedules to Beta branch specifically (makeDoctor used branchIds[0], which is beta)
    expect(dBeta1 && dBeta2).toBeTruthy();

    const cipher2 = await h.app.get(CryptoService).forTenant({ tenantId: c2.id, userId: '' });
    const phone2 = '+919876511103';
    const idx2 = cipher2.lookup('patients.phone_encrypted', phone2);
    await booking.handleInboundMessage({ tenantId: c2.id, accountId: null, fromPhone: phone2, phoneIndex: idx2, text: 'Hi' });
    await booking.handleInboundMessage({ tenantId: c2.id, accountId: null, fromPhone: phone2, phoneIndex: idx2, text: '1' }); // EN
    const brPrompt = await booking.handleInboundMessage({ tenantId: c2.id, accountId: null, fromPhone: phone2, phoneIndex: idx2, text: '1' });
    expect(brPrompt!.reply).toContain('Alpha');
    expect(brPrompt!.reply).toContain('Beta');

    // Pick Alpha (1 bookable doctor) -> skips doctor selection straight to dates!
    const alphaAfter = await booking.handleInboundMessage({ tenantId: c2.id, accountId: null, fromPhone: phone2, phoneIndex: idx2, text: '1' });
    expect(alphaAfter!.reply).toContain('Available dates for Dr. Alpha Only');
    expect(alphaAfter!.reply).not.toContain('Choose a doctor');

    // Return to menu and pick Beta (2 bookable doctors) -> shows doctor selection!
    await booking.handleInboundMessage({ tenantId: c2.id, accountId: null, fromPhone: phone2, phoneIndex: idx2, text: '0' });
    await booking.handleInboundMessage({ tenantId: c2.id, accountId: null, fromPhone: phone2, phoneIndex: idx2, text: '1' });
    const betaAfter = await booking.handleInboundMessage({ tenantId: c2.id, accountId: null, fromPhone: phone2, phoneIndex: idx2, text: '2' });
    expect(betaAfter!.reply).toContain('Choose a doctor at Beta');
    expect(betaAfter!.reply).toContain('Dr. Beta 1');
    expect(betaAfter!.reply).toContain('Dr. Beta 2');
  });

  it('prevents concurrent same-patient duplicate bookings and reports specific approval conflict reasons with alternatives', async () => {
    const c = await h.clinic();
    const br = await c.admin.post('/clinic/branches', { name: 'Conflict Branch' });
    const docId = await makeDoctor(c.admin, c.id, [br.body.id], 'Dr. Conflict');
    const pat = await c.admin.post('/clinic/patients', { fullName: 'Concurrent Patient', phone: '+919876511104' });
    expect(pat.status).toBe(201);

    const d1 = new Date(Date.now() + 2 * 86_400_000);
    d1.setUTCHours(5, 0, 0, 0); // 10:30 IST
    const d2 = new Date(Date.now() + 3 * 86_400_000);
    d2.setUTCHours(5, 30, 0, 0); // 11:00 IST

    // Concurrent booking attempts for the SAME patient on different days -> exactly 1 wins!
    const results = await Promise.allSettled([
      appointments.createExternalBooking(c.id, {
        branchId: br.body.id, doctorId: docId, patientId: pat.body.id, startsAt: d1, source: 'WHATSAPP', idempotencyKey: `conc-1-${randomUUID()}`,
      }),
      appointments.createExternalBooking(c.id, {
        branchId: br.body.id, doctorId: docId, patientId: pat.body.id, startsAt: d2, source: 'WHATSAPP', idempotencyKey: `conc-2-${randomUUID()}`,
      }),
    ]);
    const ok = results.filter((r) => r.status === 'fulfilled');
    const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(1);
    expect((failed[0].reason as { code?: string }).code).toBe('DUPLICATE_ACTIVE_APPOINTMENT');

    const apptId = (ok[0] as PromiseFulfilledResult<{ id: string }>).value.id;
    const apptRow = (await h.owner.query('SELECT starts_at, ends_at FROM appointments WHERE id = $1', [apptId])).rows[0];

    // 1. Active hold on the same slot returns specific ACTIVE_HOLD + alternativeSlots
    const activeHoldId = randomUUID();
    await h.owner.query(
      `INSERT INTO appointment_holds (id, tenant_id, doctor_profile_id, branch_id, kind, starts_at, ends_at, expires_at)
       VALUES ($1, $2, $3, $4, 'CHECKOUT', $5, $6, now() + interval '10 minutes')`,
      [activeHoldId, c.id, docId, br.body.id, apptRow.starts_at, apptRow.ends_at],
    );
    const holdErr = await c.admin.post(`/appointments/${apptId}/approve`, {});
    expect(holdErr.status).toBe(409);
    expect(holdErr.body.error.code).toBe('SLOT_CONFLICT');
    expect(holdErr.body.error.details.reason).toBe('ACTIVE_HOLD');
    expect(Array.isArray(holdErr.body.error.details.alternativeSlots)).toBe(true);
    expect(holdErr.body.error.details.alternativeSlots.length).toBeGreaterThan(0);
    await h.owner.query('DELETE FROM appointment_holds WHERE id = $1', [activeHoldId]);

    // 2. Past start time while approval window still open returns PAST_START + alternativeSlots
    await h.owner.query(
      `UPDATE appointments SET starts_at = now() - interval '2 minutes', ends_at = now() + interval '28 minutes', approval_expires_at = now() + interval '10 minutes' WHERE id = $1`,
      [apptId],
    );
    const pastErr = await c.admin.post(`/appointments/${apptId}/approve`, {});
    expect(pastErr.status).toBe(409);
    expect(pastErr.body.error.code).toBe('SLOT_CONFLICT');
    expect(pastErr.body.error.details.reason).toBe('PAST_START');
    expect(pastErr.body.error.message).toContain('start time has already passed');
    expect(pastErr.body.error.details.alternativeSlots.length).toBeGreaterThan(0);

    // 3. Expired hold on the same slot MUST NOT block approval (purged automatically in approve)
    await h.owner.query(
      `INSERT INTO appointment_holds (id, tenant_id, doctor_profile_id, branch_id, kind, starts_at, ends_at, expires_at)
       VALUES ($1, $2, $3, $4, 'CHECKOUT', $5, $6, now() - interval '5 minutes')`,
      [randomUUID(), c.id, docId, br.body.id, apptRow.starts_at, apptRow.ends_at],
    );
    await h.owner.query(
      `UPDATE appointments SET starts_at = $2, ends_at = $3, approval_expires_at = now() + interval '10 minutes' WHERE id = $1`,
      [apptId, apptRow.starts_at, apptRow.ends_at],
    );
    const approved = await c.admin.post(`/appointments/${apptId}/approve`, {});
    expect(approved.status).toBe(200);
    expect(approved.body.status).toBe('CONFIRMED');
  });
});
