import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ClinicContext } from '../src/common/access.js';
import { permissionsFor } from '../src/common/permissions.js';
import { AppointmentsService } from '../src/modules/appointments/appointments.service.js';
import { localDay } from '../src/modules/scheduling/time.js';
import { Harness, uniqEmail, type Client, type ClinicFixture } from './harness.js';

const MON = '2030-01-07';
const TUE = '2030-01-08';
const TODAY = localDay(new Date(), 'Asia/Kolkata');

let h: Harness;
beforeAll(async () => {
  h = await Harness.start();
});
afterAll(() => h.stop());

interface Fixture {
  clinic: ClinicFixture;
  code: string;
  admin: Client;
  main: string;
  second: string;
  doctor: { id: string; membershipId: string; client: Client };
  otherDoctor: { id: string; membershipId: string; client: Client };
  reception: Client;
  branchReception: Client;
  dualRole: { id: string; client: Client };
  patient: { id: string; fullName: string; phone: string };
}

const at = (date: string, time: string) => new Date(`${date}T${time}:00+05:30`).toISOString();

async function clinicContextFor(clinicId: string, membershipId: string): Promise<ClinicContext> {
  const { rows: [row] } = await h.owner.query(
    `SELECT m.user_id, m.display_name, m.roles::text[] AS roles, m.manages_schedules, m.approves_appointments, u.is_super_admin
     FROM memberships m JOIN users u ON u.id = m.user_id
     WHERE m.tenant_id = $1 AND m.id = $2`,
    [clinicId, membershipId],
  );
  return {
    tenantId: clinicId,
    membershipId,
    userId: row.user_id,
    name: row.display_name,
    isPlatform: row.is_super_admin,
    permissions: permissionsFor(row.roles, row.manages_schedules, row.approves_appointments),
  };
}

async function setupFixture(): Promise<Fixture> {
  const clinic = await h.clinic();
  const profile = await clinic.admin.get('/clinic/profile');
  if (profile.status !== 200) throw new Error(JSON.stringify(profile.body));
  const code = profile.body.code as string;

  const mkBranch = async (name: string) => {
    const res = await clinic.admin.post('/clinic/branches', { name });
    if (res.status !== 201) throw new Error(JSON.stringify(res.body));
    return res.body.id as string;
  };
  const [main, second] = [await mkBranch('Main'), await mkBranch('Second')];

  const mkDoctor = async (displayName: string, branchIds: string[], consultationMinutes = 30, extraRoles: string[] = []) => {
    const res = await clinic.admin.post('/doctors', {
      email: uniqEmail('doc'),
      displayName,
      branchIds,
      consultationMinutes,
    });
    if (res.status !== 201) throw new Error(JSON.stringify(res.body));
    const docId = res.body.doctor.id as string;
    const membershipId = res.body.doctor.membershipId as string;
    if (extraRoles.length > 0) {
      const upd = await clinic.admin.patch(`/clinic/staff/${membershipId}`, { roles: ['DOCTOR', ...extraRoles] });
      if (upd.status !== 200) throw new Error(JSON.stringify(upd.body));
    }
    const client = await h.accept(res.body.invitation, clinic.id);
    return { id: docId, membershipId, client };
  };

  const doctor = await mkDoctor('Dr. Rao', [main, second], 30);
  const otherDoctor = await mkDoctor('Dr. Iyer', [second], 30);
  const dualRole = await mkDoctor('Dr. Dual', [main], 30, ['RECEPTIONIST']);

  const schedRes = await clinic.admin.put(`/doctors/${doctor.id}/schedule`, {
    effectiveFrom: TODAY,
    sessions: [
      {
        weekday: 1,
        branchId: main,
        start: '10:00',
        end: '13:00',
        breaks: [{ start: '11:00', end: '11:30', kind: 'LUNCH' }],
      },
      {
        weekday: 2,
        branchId: second,
        start: '14:00',
        end: '16:00',
      },
    ],
  });
  if (schedRes.status !== 200) throw new Error(JSON.stringify(schedRes.body));

  const otherSched = await clinic.admin.put(`/doctors/${otherDoctor.id}/schedule`, {
    effectiveFrom: TODAY,
    sessions: [{ weekday: 1, branchId: second, start: '10:00', end: '12:00' }],
  });
  if (otherSched.status !== 200) throw new Error(JSON.stringify(otherSched.body));

  const reception = (await h.staff(clinic, ['RECEPTIONIST'])).client;
  const brRes = await clinic.admin.post('/clinic/staff', {
    email: uniqEmail('brdesk'),
    displayName: 'Main Desk',
    roles: ['RECEPTIONIST'],
    branchIds: [main],
  });
  if (brRes.status !== 201) throw new Error(JSON.stringify(brRes.body));
  const branchReception = await h.accept(brRes.body.invitation, clinic.id);

  const phone = '+919876543210';
  const patRes = await clinic.admin.post('/clinic/patients', {
    fullName: 'Asha Verma',
    phone,
  });
  if (patRes.status !== 201) throw new Error(JSON.stringify(patRes.body));

  return {
    clinic,
    code,
    admin: clinic.admin,
    main,
    second,
    doctor,
    otherDoctor,
    reception,
    branchReception,
    dualRole,
    patient: { id: patRes.body.id as string, fullName: 'Asha Verma', phone },
  };
}

describe('appointments availability & review focus #4', () => {
  it('returns slots for authorized callers and 404 when a DOCTOR queries another doctor', async () => {
    const f = await setupFixture();

    const ok = await f.reception.get(`/appointments/availability?doctorId=${f.doctor.id}&from=${MON}&to=${MON}`);
    expect(ok.status).toBe(200);
    expect(ok.body.doctorId).toBe(f.doctor.id);
    expect(ok.body.days[0].slots).toHaveLength(5);

    const own = await f.doctor.client.get(`/appointments/availability?doctorId=${f.doctor.id}&from=${MON}&to=${MON}`);
    expect(own.status).toBe(200);
    expect(own.body.days[0].slots).toHaveLength(5);

    // Review Focus #4: DOCTOR calling GET /appointments/availability for another doctor -> 404
    const crossDoc = await f.doctor.client.get(`/appointments/availability?doctorId=${f.otherDoctor.id}&from=${MON}&to=${MON}`);
    expect(crossDoc.status).toBe(404);

    // Branch-scoped receptionist cannot see doctor assigned only to Second branch
    const crossBranch = await f.branchReception.get(`/appointments/availability?doctorId=${f.otherDoctor.id}&from=${MON}&to=${MON}`);
    expect(crossBranch.status).toBe(404);
  });

  it('rejects unknown appointment types including when appointment_types is empty', async () => {
    const f = await setupFixture();

    const res = await f.reception.get(`/appointments/availability?doctorId=${f.doctor.id}&from=${MON}&to=${MON}&appointmentType=FOLLOWUP`);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('UNKNOWN_APPOINTMENT_TYPE');

    const bookRes = await f.reception.post('/appointments', {
      doctorId: f.doctor.id,
      branchId: f.main,
      patientId: f.patient.id,
      startsAt: at(MON, '10:00'),
      appointmentType: 'FOLLOWUP',
    });
    expect(bookRes.status).toBe(400);
    expect(bookRes.body.error.code).toBe('UNKNOWN_APPOINTMENT_TYPE');
  });
});

describe('booking, validation, duration precedence & numbering', () => {
  it('creates an appointment with immutable CLINICCODE-YYYYMMDD-000001 number, logs, and outbox events', async () => {
    const f = await setupFixture();

    const res = await f.reception.post('/appointments', {
      doctorId: f.doctor.id,
      branchId: f.main,
      patientId: f.patient.id,
      startsAt: at(MON, '10:00'),
      notes: 'Initial checkup',
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      appointmentNumber: `${f.code}-20300107-000001`,
      status: 'PENDING_APPROVAL',
      source: 'RECEPTIONIST',
      notes: 'Initial checkup',
      doctor: { id: f.doctor.id, displayName: 'Dr. Rao' },
      branch: { id: f.main, name: 'Main' },
      patient: { id: f.patient.id, fullName: 'Asha Verma', phone: '••••3210' },
    });
    expect(res.body.approvalExpiresAt).toBeTruthy();

    const id = res.body.id as string;

    // Second booking increments sequence for the same date
    const res2 = await f.admin.post('/appointments', {
      doctorId: f.doctor.id,
      branchId: f.main,
      patientId: f.patient.id,
      startsAt: at(MON, '10:30'),
    });
    expect(res2.status).toBe(201);
    expect(res2.body.appointmentNumber).toBe(`${f.code}-20300107-000002`);
    expect(res2.body.source).toBe('ADMIN');

    // Outbox events written without raw phone or notes
    const { rows: jobs } = await h.owner.query(
      `SELECT event_type, channel, payload FROM notification_jobs WHERE tenant_id = $1 AND channel = 'INTERNAL' AND payload->>'appointmentId' = $2 ORDER BY event_type`,
      [f.clinic.id, id],
    );
    expect(jobs.map((j) => j.event_type)).toEqual(['appointment.created', 'appointment.pending_approval']);
    expect(jobs.every((j) => j.channel === 'INTERNAL')).toBe(true);
    expect(JSON.stringify(jobs)).not.toContain('9876543210');
    expect(JSON.stringify(jobs)).not.toContain('Initial checkup');

    // Audit log written without raw phone or notes
    const { rows: audits } = await h.owner.query(
      `SELECT action, entity_type, entity_id, metadata FROM audit_logs WHERE tenant_id = $1 AND entity_id = $2`,
      [f.clinic.id, id],
    );
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ action: 'appointment.created', entity_type: 'appointment', entity_id: id });
    expect(JSON.stringify(audits[0].metadata)).not.toContain('9876543210');

    // Patient access log records UPDATE on booking
    const { rows: pal } = await h.owner.query(
      `SELECT action FROM patient_access_logs WHERE tenant_id = $1 AND patient_id = $2`,
      [f.clinic.id, f.patient.id],
    );
    expect(pal.map((p) => p.action)).toContain('UPDATE');

    // History returns initial status log
    const hist = await f.reception.get(`/appointments/${id}/history`);
    expect(hist.status).toBe(200);
    expect(hist.body.statusLogs).toHaveLength(1);
    expect(hist.body.statusLogs[0]).toMatchObject({ fromStatus: null, toStatus: 'PENDING_APPROVAL' });
  });

  it('uses scheduled startsAt date in clinic timezone (even across UTC midnight)', async () => {
    const f = await setupFixture();
    // Monday 00:30 IST = Sunday 2030-01-06T19:00:00Z
    await f.admin.put(`/doctors/${f.doctor.id}/schedule`, {
      effectiveFrom: TODAY,
      sessions: [{ weekday: 1, branchId: f.main, start: '00:00', end: '02:00' }],
    });
    const res = await f.admin.post('/appointments', {
      doctorId: f.doctor.id,
      branchId: f.main,
      patientId: f.patient.id,
      startsAt: '2030-01-06T19:00:00.000Z',
    });
    expect(res.status).toBe(201);
    expect(res.body.appointmentNumber).toBe(`${f.code}-20300107-000001`);
  });

  it('respects requireApprovalForStaff and requireApprovalForExternal policies and blocks staff source spoofing', async () => {
    const f = await setupFixture();
    await f.admin.patch('/scheduling-settings', {
      requireApprovalForStaff: false,
      requireApprovalForExternal: true,
    });

    const staffBook = await f.reception.post('/appointments', {
      doctorId: f.doctor.id,
      branchId: f.main,
      patientId: f.patient.id,
      startsAt: at(MON, '10:00'),
    });
    expect(staffBook.status).toBe(201);
    expect(staffBook.body.status).toBe('CONFIRMED');
    expect(staffBook.body.approvalExpiresAt).toBeNull();

    const { rows: staffJobs } = await h.owner.query(
      `SELECT event_type FROM notification_jobs WHERE tenant_id = $1 AND channel = 'INTERNAL' AND payload->>'appointmentId' = $2 ORDER BY event_type`,
      [f.clinic.id, staffBook.body.id],
    );
    expect(staffJobs.map((j) => j.event_type)).toEqual(['appointment.approved', 'appointment.created']);

    // HTTP staff cannot spoof external sources (WHATSAPP/ONLINE)
    const spoofed = await f.reception.post('/appointments', {
      doctorId: f.doctor.id,
      branchId: f.main,
      patientId: f.patient.id,
      startsAt: at(MON, '10:30'),
      source: 'WHATSAPP',
    });
    expect(spoofed.status).toBe(400);

    const { rows: [adminMembership] } = await h.owner.query(
      `SELECT id FROM memberships WHERE tenant_id = $1 AND 'CLINIC_ADMIN' = ANY(roles) LIMIT 1`,
      [f.clinic.id],
    );
    const adminCtx = await clinicContextFor(f.clinic.id, adminMembership.id);
    const appointmentsService = h.app.get(AppointmentsService);

    // Internal service path honors requireApprovalForExternal: true -> PENDING_APPROVAL
    const extPending = await appointmentsService.createWithScope(
      adminCtx,
      {
        doctorId: f.doctor.id,
        branchId: f.main,
        patientId: f.patient.id,
        startsAt: at(MON, '10:30'),
        source: 'WHATSAPP',
      },
      { allowExternalSource: true },
    );
    expect(extPending.status).toBe('PENDING_APPROVAL');
    expect(extPending.approvalExpiresAt).toBeTruthy();

    // Flip policies: staff requires approval, external does not
    await f.admin.patch('/scheduling-settings', {
      requireApprovalForStaff: true,
      requireApprovalForExternal: false,
    });

    // Staff booking (even with INTERNAL_API) stays PENDING_APPROVAL
    const staffPending = await f.reception.post('/appointments', {
      doctorId: f.doctor.id,
      branchId: f.main,
      patientId: f.patient.id,
      startsAt: at(MON, '11:30'),
      source: 'INTERNAL_API',
    });
    expect(staffPending.status).toBe(201);
    expect(staffPending.body.status).toBe('PENDING_APPROVAL');

    // Internal service path with WHATSAPP honors requireApprovalForExternal: false -> CONFIRMED
    const extConfirmed = await appointmentsService.createWithScope(
      adminCtx,
      {
        doctorId: f.doctor.id,
        branchId: f.main,
        patientId: f.patient.id,
        startsAt: at(MON, '12:00'),
        source: 'WHATSAPP',
      },
      { allowExternalSource: true },
    );
    expect(extConfirmed.status).toBe('CONFIRMED');
    expect(extConfirmed.approvalExpiresAt).toBeNull();
  });

  it('applies duration precedence: appointment_type -> doctor_schedule -> doctor_profile', async () => {
    const f = await setupFixture();
    // doctor_profile has 30m default
    const fromProfile = await f.admin.post('/appointments', {
      doctorId: f.doctor.id,
      branchId: f.main,
      patientId: f.patient.id,
      startsAt: at(MON, '10:00'),
    });
    expect(fromProfile.status).toBe(201);
    expect(Date.parse(fromProfile.body.endsAt) - Date.parse(fromProfile.body.startsAt)).toBe(30 * 60_000);

    // Override via doctor_schedule to 20m
    await f.admin.put(`/doctors/${f.doctor.id}/schedule`, {
      effectiveFrom: TODAY,
      consultationMinutes: 20,
      sessions: [{ weekday: 1, branchId: f.main, start: '10:00', end: '13:00' }],
    });
    const fromSchedule = await f.admin.post('/appointments', {
      doctorId: f.doctor.id,
      branchId: f.main,
      patientId: f.patient.id,
      startsAt: at(MON, '10:40'),
    });
    expect(fromSchedule.status).toBe(201);
    expect(Date.parse(fromSchedule.body.endsAt) - Date.parse(fromSchedule.body.startsAt)).toBe(20 * 60_000);

    // Override via appointment_type to 45m
    const settingsRes = await f.admin.patch('/scheduling-settings', {
      appointmentTypes: [{ code: 'CONSULT_LONG', label: 'Long Consultation', durationMinutes: 45 }],
    });
    expect(settingsRes.status).toBe(200);

    const fromType = await f.admin.post('/appointments', {
      doctorId: f.doctor.id,
      branchId: f.main,
      patientId: f.patient.id,
      startsAt: at(MON, '11:30'),
      appointmentType: 'CONSULT_LONG',
    });
    expect(fromType.status).toBe(201);
    expect(fromType.body.appointmentType).toBe('CONSULT_LONG');
    expect(Date.parse(fromType.body.endsAt) - Date.parse(fromType.body.startsAt)).toBe(45 * 60_000);
  });

  it('rejects invalid doctor, branch, and inactive/erased/merged patients', async () => {
    const f = await setupFixture();
    const otherClinic = await h.clinic();
    const missingId = randomUUID();

    // Missing / cross-tenant doctor
    expect((await f.reception.post('/appointments', { doctorId: missingId, branchId: f.main, patientId: f.patient.id, startsAt: at(MON, '10:00') })).status).toBe(404);
    expect((await otherClinic.admin.post('/appointments', { doctorId: f.doctor.id, branchId: f.main, patientId: f.patient.id, startsAt: at(MON, '10:00') })).status).toBe(404);

    // Missing branch & inactive branch
    expect((await f.reception.post('/appointments', { doctorId: f.doctor.id, branchId: missingId, patientId: f.patient.id, startsAt: at(MON, '10:00') })).status).toBe(404);
    const closedBranch = (await f.admin.post('/clinic/branches', { name: 'Closed' })).body.id as string;
    await h.owner.query('UPDATE branches SET is_active = false WHERE id = $1', [closedBranch]);
    const closedRes = await f.reception.post('/appointments', { doctorId: f.doctor.id, branchId: closedBranch, patientId: f.patient.id, startsAt: at(MON, '10:00') });
    expect(closedRes.status).toBe(409);
    expect(closedRes.body.error.code).toBe('BRANCH_INACTIVE');

    // Missing patient
    expect((await f.reception.post('/appointments', { doctorId: f.doctor.id, branchId: f.main, patientId: missingId, startsAt: at(MON, '10:00') })).status).toBe(404);

    // Inactive patient
    const inactive = (await f.reception.post('/clinic/patients', { fullName: 'Inactive Pat' })).body.id as string;
    await f.reception.patch(`/clinic/patients/${inactive}`, { isActive: false });
    const inactiveRes = await f.reception.post('/appointments', { doctorId: f.doctor.id, branchId: f.main, patientId: inactive, startsAt: at(MON, '10:00') });
    expect(inactiveRes.status).toBe(409);
    expect(inactiveRes.body.error.code).toBe('PATIENT_INACTIVE');

    // Erased patient
    const erased = (await f.reception.post('/clinic/patients', { fullName: 'Erased Pat' })).body.id as string;
    await h.owner.query('UPDATE patients SET erased_at = now() WHERE id = $1', [erased]);
    const erasedRes = await f.reception.post('/appointments', { doctorId: f.doctor.id, branchId: f.main, patientId: erased, startsAt: at(MON, '10:00') });
    expect(erasedRes.status).toBe(409);
    expect(erasedRes.body.error.code).toBe('PATIENT_ERASED');

    // Merged patient
    const mergedSrc = (await f.reception.post('/clinic/patients', { fullName: 'Dup Pat' })).body.id as string;
    const mergeRes = await f.admin.post(`/clinic/patients/${mergedSrc}/merge`, { targetPatientId: f.patient.id, reason: 'Duplicate record' });
    expect(mergeRes.status).toBe(200);
    const mergedRes = await f.reception.post('/appointments', { doctorId: f.doctor.id, branchId: f.main, patientId: mergedSrc, startsAt: at(MON, '10:00') });
    expect(mergedRes.status).toBe(409);
    expect(mergedRes.body.error.code).toBe('PATIENT_MERGED');
  });

  it('rejects outside hours, breaks, holidays, doctor leave, and concurrent double-booking', async () => {
    const f = await setupFixture();

    // Outside hours
    const offHours = await f.reception.post('/appointments', { doctorId: f.doctor.id, branchId: f.main, patientId: f.patient.id, startsAt: at(MON, '09:00') });
    expect(offHours.status).toBe(409);
    expect(offHours.body.error.code).toBe('SLOT_TAKEN');

    // During break (11:00 - 11:30)
    const onBreak = await f.reception.post('/appointments', { doctorId: f.doctor.id, branchId: f.main, patientId: f.patient.id, startsAt: at(MON, '11:00') });
    expect(onBreak.status).toBe(409);
    expect(onBreak.body.error.code).toBe('SLOT_TAKEN');

    // Holiday on Tuesday
    await f.admin.post('/holidays', { name: 'Festival', date: TUE, branchId: f.second });
    const onHoliday = await f.reception.post('/appointments', { doctorId: f.doctor.id, branchId: f.second, patientId: f.patient.id, startsAt: at(TUE, '14:00') });
    expect(onHoliday.status).toBe(409);
    expect(onHoliday.body.error.code).toBe('SLOT_TAKEN');

    // Doctor leave at 12:00-12:30 on Monday
    await f.admin.post(`/doctors/${f.doctor.id}/leaves`, {
      duration: 'CUSTOM',
      category: 'PERSONAL',
      startDate: MON,
      start: '12:00',
      end: '12:30',
    });
    const onLeave = await f.reception.post('/appointments', { doctorId: f.doctor.id, branchId: f.main, patientId: f.patient.id, startsAt: at(MON, '12:00') });
    expect(onLeave.status).toBe(409);
    expect(onLeave.body.error.code).toBe('SLOT_TAKEN');

    // Concurrent bookings for same slot -> exactly 1 succeeds, rest get 409 SLOT_TAKEN
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        f.reception.post('/appointments', { doctorId: f.doctor.id, branchId: f.main, patientId: f.patient.id, startsAt: at(MON, '10:00') }),
      ),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    for (const r of results.filter((x) => x.status !== 201)) {
      expect(r.status).toBe(409);
      expect(r.body.error.code).toBe('SLOT_TAKEN');
    }
  });
});

describe('CHECKOUT holds & Idempotency-Key', () => {
  it('creates, consumes, and releases CHECKOUT holds, and rejects expired or mismatched holds', async () => {
    const f = await setupFixture();

    // Create hold
    const holdRes = await f.reception.post('/appointments/holds', {
      doctorId: f.doctor.id,
      branchId: f.main,
      startsAt: at(MON, '10:00'),
    });
    expect(holdRes.status).toBe(201);
    expect(holdRes.body.id).toBeTruthy();
    const holdId = holdRes.body.id as string;

    // Held slot is unavailable to others
    const blocked = await f.reception.post('/appointments', {
      doctorId: f.doctor.id,
      branchId: f.main,
      patientId: f.patient.id,
      startsAt: at(MON, '10:00'),
    });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('SLOT_TAKEN');

    // Mismatched hold rejected
    const mismatch = await f.reception.post('/appointments', {
      doctorId: f.doctor.id,
      branchId: f.main,
      patientId: f.patient.id,
      startsAt: at(MON, '10:30'),
      holdId,
    });
    expect(mismatch.status).toBe(409);
    expect(mismatch.body.error.code).toBe('HOLD_MISMATCH');

    // Consume hold
    const booked = await f.reception.post('/appointments', {
      doctorId: f.doctor.id,
      branchId: f.main,
      patientId: f.patient.id,
      startsAt: at(MON, '10:00'),
      holdId,
    });
    expect(booked.status).toBe(201);

    // Create and release hold
    const hold2 = await f.reception.post('/appointments/holds', {
      doctorId: f.doctor.id,
      branchId: f.main,
      startsAt: at(MON, '10:30'),
    });
    expect(hold2.status).toBe(201);
    const del = await f.reception.call('delete', `/appointments/holds/${hold2.body.id}`);
    expect(del.status).toBe(204);
    const delAgain = await f.reception.call('delete', `/appointments/holds/${hold2.body.id}`);
    expect(delAgain.status).toBe(404);

    // Expired hold rejected with HOLD_EXPIRED
    const hold3 = await f.reception.post('/appointments/holds', {
      doctorId: f.doctor.id,
      branchId: f.main,
      startsAt: at(MON, '10:30'),
    });
    expect(hold3.status).toBe(201);
    await h.owner.query(`UPDATE appointment_holds SET expires_at = now() - interval '1 second' WHERE id = $1`, [hold3.body.id]);
    const expiredRes = await f.reception.post('/appointments', {
      doctorId: f.doctor.id,
      branchId: f.main,
      patientId: f.patient.id,
      startsAt: at(MON, '10:30'),
      holdId: hold3.body.id,
    });
    expect(expiredRes.status).toBe(409);
    expect(expiredRes.body.error.code).toBe('HOLD_EXPIRED');
  });

  it('replays identical Idempotency-Key and rejects mismatched payload with 409 IDEMPOTENCY_KEY_REUSED', async () => {
    const f = await setupFixture();
    const key = `idem-${randomUUID()}`;
    const body = {
      doctorId: f.doctor.id,
      branchId: f.main,
      patientId: f.patient.id,
      startsAt: at(MON, '10:00'),
      notes: 'Retry test',
    };

    const first = await f.reception.call('post', '/appointments', body, { 'Idempotency-Key': key });
    expect(first.status).toBe(201);

    const replay = await f.reception.call('post', '/appointments', body, { 'Idempotency-Key': key });
    expect(replay.status).toBe(201);
    expect(replay.body.id).toBe(first.body.id);
    expect(replay.body.appointmentNumber).toBe(first.body.appointmentNumber);

    const conflict = await f.reception.call('post', '/appointments', { ...body, notes: 'Changed' }, { 'Idempotency-Key': key });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');

    const { rows } = await h.owner.query('SELECT count(*)::int AS c FROM appointments WHERE tenant_id = $1', [f.clinic.id]);
    expect(rows[0].c).toBe(1);
  });
});

describe('read APIs: list masking, detail decryption + VIEW log, summary, pending-approval & scoping', () => {
  it('masks phone in list, decrypts + logs VIEW in detail, filters/searches, summarizes, and orders pending-approval', async () => {
    const f = await setupFixture();

    const a1 = await f.reception.post('/appointments', {
      doctorId: f.doctor.id,
      branchId: f.main,
      patientId: f.patient.id,
      startsAt: at(MON, '10:00'),
    });
    const { rows: [adminMembership] } = await h.owner.query(
      `SELECT id FROM memberships WHERE tenant_id = $1 AND 'CLINIC_ADMIN' = ANY(roles) LIMIT 1`,
      [f.clinic.id],
    );
    const a2Body = await h.app.get(AppointmentsService).createWithScope(
      await clinicContextFor(f.clinic.id, adminMembership.id),
      {
        doctorId: f.doctor.id,
        branchId: f.second,
        patientId: f.patient.id,
        startsAt: at(TUE, '14:00'),
        source: 'WHATSAPP',
      },
      { allowExternalSource: true },
    );
    expect(a1.status).toBe(201);
    const a2 = { body: a2Body };

    // Make a2 expire sooner than a1 so pending-approval orders a2 first
    await h.owner.query(`UPDATE appointments SET approval_expires_at = now() + interval '5 minutes' WHERE id = $1`, [a2.body.id]);
    await h.owner.query(`UPDATE appointments SET approval_expires_at = now() + interval '30 minutes' WHERE id = $1`, [a1.body.id]);

    // List returns masked phone only
    const list = await f.reception.get('/appointments');
    expect(list.status).toBe(200);
    expect(list.body.total).toBe(2);
    expect(list.body.items[0].patient.phone).toBe('••••3210');
    expect(JSON.stringify(list.body)).not.toContain('9876543210');

    // Search by appointment number, patient name, full phone
    expect((await f.reception.get(`/appointments?search=${encodeURIComponent(a1.body.appointmentNumber)}`)).body.items.map((x: { id: string }) => x.id)).toEqual([a1.body.id]);
    expect((await f.reception.get('/appointments?search=Asha')).body.total).toBe(2);
    expect((await f.reception.get(`/appointments?search=${encodeURIComponent(f.patient.phone)}`)).body.total).toBe(2);

    // Filter by source, branch, date range
    expect((await f.reception.get('/appointments?source=WHATSAPP')).body.items.map((x: { id: string }) => x.id)).toEqual([a2.body.id]);
    expect((await f.reception.get(`/appointments?from=${MON}&to=${MON}`)).body.items.map((x: { id: string }) => x.id)).toEqual([a1.body.id]);

    // Branch-scoped receptionist only sees Main branch appointment
    const brList = await f.branchReception.get('/appointments');
    expect(brList.status).toBe(200);
    expect(brList.body.items.map((x: { id: string }) => x.id)).toEqual([a1.body.id]);
    expect((await f.branchReception.get(`/appointments/${a2.body.id}`)).status).toBe(404);

    // Dual-role DOCTOR+RECEPTIONIST without approvesAppointments sees both, canApprove is false for Dr. Rao
    const dualList = await f.dualRole.client.get('/appointments');
    expect(dualList.status).toBe(200);
    expect(dualList.body.items.map((x: { id: string }) => x.id)).toEqual([a1.body.id]); // dualRole is assigned to main branch
    const dualPending = await f.dualRole.client.get('/appointments/pending-approval');
    expect(dualPending.status).toBe(200);
    expect(dualPending.body.items[0].canApprove).toBe(false);

    // Doctor sees own appointments with canApprove = true
    const docDetail = await f.doctor.client.get(`/appointments/${a1.body.id}`);
    expect(docDetail.status).toBe(200);
    expect(docDetail.body.canApprove).toBe(true);
    expect(docDetail.body.patient.phone).toBe(f.patient.phone);
    expect(docDetail.body.rescheduleRequests).toEqual([]);
    expect(docDetail.body.cancellation).toBeNull();

    // Detail VIEW was logged in patient_access_logs
    const { rows: viewLogs } = await h.owner.query(
      `SELECT action FROM patient_access_logs WHERE tenant_id = $1 AND patient_id = $2 AND action = 'VIEW'`,
      [f.clinic.id, f.patient.id],
    );
    expect(viewLogs).toHaveLength(1);

    // Other doctor cannot view Dr. Rao's appointment
    expect((await f.otherDoctor.client.get(`/appointments/${a1.body.id}`)).status).toBe(404);

    // pending-approval orders soonest approvalExpiresAt first (a2 before a1) and logs LIST access
    const { rows: [listBefore] } = await h.owner.query(
      `SELECT count(*)::int AS c FROM patient_access_logs WHERE tenant_id = $1 AND patient_id = $2 AND action = 'LIST'`,
      [f.clinic.id, f.patient.id],
    );
    const pending = await f.reception.get('/appointments/pending-approval');
    expect(pending.status).toBe(200);
    expect(pending.body.items.map((x: { id: string }) => x.id)).toEqual([a2.body.id, a1.body.id]);
    expect(pending.body.items[0].patient.phone).toBe('••••3210');
    const { rows: [listAfter] } = await h.owner.query(
      `SELECT count(*)::int AS c FROM patient_access_logs WHERE tenant_id = $1 AND patient_id = $2 AND action = 'LIST'`,
      [f.clinic.id, f.patient.id],
    );
    expect(listAfter.c).toBe(listBefore.c + 1);

    // Summary counts
    const summary = await f.reception.get('/appointments/summary');
    expect(summary.status).toBe(200);
    expect(summary.body).toEqual({
      today: 0,
      total: 2,
      pendingApproval: 2,
      approvablePendingApproval: 0,
      confirmed: 0,
      cancelled: 0,
      completed: 0,
      noShow: 0,
      upcoming: 2,
    });
  });
});
