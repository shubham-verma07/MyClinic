import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { DbService } from '../src/database/db.service.js';
import { AvailabilityService } from '../src/modules/scheduling/availability.service.js';
import { weekdayOf } from '../src/modules/scheduling/time.js';
import { ALL, at, book, day, harness, MON, mornings, newDoctor, NEXT_MON, receptionist, setup, today, TUE, useScheduling, withHours, type Setup } from './scheduling-fixture.js';

useScheduling();
const availability = () => harness().app.get(AvailabilityService);

describe('availability', () => {
  it('leaves out occupied time and its buffer', async () => {
    const s = await withHours();
    await book(s, MON, '10:30', '11:00');
    await book(s, MON, '12:00', '12:30', 'PENDING_APPROVAL');
    await book(s, MON, '12:30', '13:00', 'CANCELLED');
    expect((await day(s, MON)).slots).toEqual(['10:00', '11:30', '12:30']);
  });

  it('offers nothing for deactivated doctors, disabled accounts or closed branches', async () => {
    const s = await withHours();
    await book(s, MON, '10:00', '10:30');
    await s.admin.post(`/doctors/${s.doctor.id}/deactivate`);
    expect(await day(s, MON)).toEqual({ status: 'INACTIVE', slots: [] });
    expect((await s.admin.get('/schedule-conflicts')).body.items).toMatchObject([{ reason: 'INACTIVE' }]);
    await s.admin.post(`/doctors/${s.doctor.id}/activate`);
    await s.admin.post(`/clinic/staff/${s.doctor.membershipId}/disable`);
    expect((await day(s, MON)).status).toBe('INACTIVE');
    await s.admin.post(`/clinic/staff/${s.doctor.membershipId}/enable`);
    expect((await day(s, MON)).status).toBe('WORKING');
    await harness().owner.query('UPDATE branches SET is_active = false WHERE id = $1', [s.main]);
    expect((await day(s, MON)).status).toBe('OFF');
  });

  it('limits the range', async () => {
    const s = await withHours();
    const get = (q: string) => s.admin.get(`/doctors/${s.doctor.id}/availability${q}`);
    expect((await get('')).body.days).toHaveLength(7);
    expect((await get('?from=2030-01-01&to=2030-01-31')).body.days).toHaveLength(31);
    expect((await get('?from=2030-01-01&to=2030-02-01')).body.error.code).toBe('RANGE_TOO_LONG');
    expect((await get(`?from=${TUE}&to=${MON}`)).body.error.code).toBe('INVALID_DATES');
    expect((await get('?from=soon')).status).toBe(400);
  });

  it('never offers the past', async () => {
    const s = await setup();
    await s.admin.put(`/doctors/${s.doctor.id}/schedule`, { sessions: [{ weekday: weekdayOf(today), branchId: s.main, start: '00:00', end: '24:00' }] });
    const res = await s.admin.get(`/doctors/${s.doctor.id}/availability?from=${today}&to=${today}`);
    for (const slot of res.body.days[0].slots) expect(Date.parse(slot.startsAt)).toBeGreaterThan(Date.now() - 5000);
  });

  it('keeps wall-clock hours when the clocks change', async () => {
    const s = await setup();
    await s.admin.patch('/clinic/profile', { timezone: 'Europe/Berlin' });
    await s.admin.put(`/doctors/${s.doctor.id}/schedule`, { sessions: [5, 7, 1].map((weekday) => ({ weekday, branchId: s.main, start: '09:00', end: '10:00' })) });
    // Sunday 2030-03-31: Berlin moves from UTC+1 to UTC+2
    const res = await s.admin.get(`/doctors/${s.doctor.id}/availability?from=2030-03-29&to=2030-04-01`);
    expect(res.body.timezone).toBe('Europe/Berlin');
    expect(res.body.days.map((d: { slots: { startsAt: string }[] }) => d.slots[0]?.startsAt.slice(11, 16))).toEqual(['08:00', undefined, '07:00', '07:00']);
  });
});

describe('double booking', () => {
  const wanted = (s: Setup, time = '10:00', date = MON) => ({ doctorId: s.doctor.id, branchId: s.main, startsAt: at(date, time) });

  it('gives a slot to exactly one of many simultaneous requests', async () => {
    const s = await withHours();
    const scope = { tenantId: s.clinic.id, userId: randomUUID() };
    const results = await Promise.allSettled(Array.from({ length: 12 }, () => availability().hold(scope, wanted(s))));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results) if (r.status === 'rejected') expect(r.reason).toMatchObject({ code: 'SLOT_TAKEN' });
    expect((await day(s, MON)).slots).toEqual(ALL.slice(1));
  });

  it('revalidates everything, not only other bookings', async () => {
    const s = await withHours();
    const scope = { tenantId: s.clinic.id, userId: randomUUID() };
    const taken = { code: 'SLOT_TAKEN' };
    await expect(availability().hold(scope, wanted(s, '10:10'))).rejects.toMatchObject(taken);
    await expect(availability().hold(scope, wanted(s, '11:00'))).rejects.toMatchObject(taken);
    await expect(availability().hold(scope, { ...wanted(s), branchId: s.second })).rejects.toMatchObject(taken);
    await s.admin.post(`/doctors/${s.doctor.id}/leaves`, { duration: 'FULL_DAY', category: 'OTHER', startDate: MON });
    await expect(availability().hold(scope, wanted(s))).rejects.toMatchObject(taken);
    const other = await harness().clinic();
    await expect(availability().hold({ tenantId: other.id, userId: randomUUID() }, wanted(s))).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('frees the slot when a hold is released or expires', async () => {
    const s = await withHours();
    const scope = { tenantId: s.clinic.id, userId: randomUUID() };
    const hold = await availability().hold(scope, wanted(s));
    await harness().app.get(DbService).tenant(scope, (tx) => availability().releaseHold(tx, s.clinic.id, hold.id));
    const again = await availability().hold(scope, wanted(s));
    await harness().owner.query(`UPDATE appointment_holds SET expires_at = now() - interval '1 second' WHERE id = $1`, [again.id]);
    expect((await day(s, MON)).slots).toEqual(ALL);
    await expect(availability().hold(scope, wanted(s))).resolves.toBeTruthy();
  });

  it('is refused by the database even without the check', async () => {
    const s = await withHours();
    await book(s, MON, '10:00', '10:30');
    await expect(book(s, MON, '10:15', '10:45')).rejects.toThrow(/appointments_no_overlap/);
    await expect(book(s, MON, '10:30', '11:00')).resolves.toBeTruthy();
  });

  it('serialises a hold against leave entered at the same moment', async () => {
    const s = await withHours();
    const [hold, leave] = await Promise.allSettled([
      availability().hold({ tenantId: s.clinic.id, userId: randomUUID() }, wanted(s)),
      s.admin.post(`/doctors/${s.doctor.id}/leaves`, { duration: 'FULL_DAY', category: 'OTHER', startDate: MON }).then((r) => r),
    ]);
    expect(leave).toMatchObject({ value: { status: 201 } });
    // Either order is fine, a crash or deadlock is not
    if (hold.status === 'rejected') expect(hold.reason).toMatchObject({ code: 'SLOT_TAKEN' });
  });
});

describe('requests for other hours', () => {
  it('wait for the admin, replace each other and take effect once approved', async () => {
    const s = await withHours();
    const url = `/doctors/${s.doctor.id}/schedule`;
    const evening = { sessions: [{ weekday: 1, branchId: s.main, start: '18:00', end: '19:00' }], note: 'Evenings please' };
    await s.doctor.client.put(url, mornings(s));
    const asked = await s.doctor.client.put(url, evening);
    expect(asked.body.status).toBe('PENDING');
    const requests = (await s.admin.get('/schedule-requests')).body;
    expect(requests).toMatchObject({ total: 1, items: [{ id: asked.body.id, note: 'Evenings please', doctor: { displayName: 'Dr. Rao' } }] });
    expect((await day(s, MON)).slots).toEqual(ALL);
    expect((await s.doctor.client.post(`/schedule-requests/${asked.body.id}/approve`)).status).toBe(403);
    expect((await s.admin.post(`/schedule-requests/${asked.body.id}/approve`)).body.status).toBe('APPROVED');
    expect((await day(s, MON)).slots).toEqual(['18:00', '18:30']);
    const off = await s.doctor.client.post(`/doctors/${s.doctor.id}/schedule-overrides`, { date: MON, sessions: [] });
    expect((await s.admin.post(`/schedule-requests/${off.body.id}/reject`, { note: 'Busy day' })).body).toMatchObject({ status: 'REJECTED', decisionNote: 'Busy day' });
    expect((await day(s, MON)).slots).toEqual(['18:00', '18:30']);
  });

  it('can be withdrawn by the doctor, who cannot touch approved hours', async () => {
    const s = await withHours();
    const url = `/doctors/${s.doctor.id}/schedule`;
    const asked = await s.doctor.client.put(url, { sessions: [] });
    expect((await s.doctor.client.call('delete', `${url}/${asked.body.id}`)).body.status).toBe('CANCELLED');
    const current = (await s.doctor.client.get(url)).body.current.id;
    expect((await s.doctor.client.call('delete', `${url}/${current}`)).body.error.code).toBe('ASK_ADMIN');
    expect((await s.doctor.client.post(`/doctors/${s.doctor.id}/breaks`, { weekday: 1, start: '12:00', end: '12:10', kind: 'TEA' })).body.error.code).toBe('ASK_ADMIN');
    await s.admin.patch('/scheduling-settings', { doctorSchedule: 'DIRECT' });
    expect((await s.doctor.client.post(`/doctors/${s.doctor.id}/breaks`, { weekday: 1, start: '12:00', end: '12:10', kind: 'TEA' })).status).toBe(201);
  });
});

describe('receptionists', () => {
  it('only look, unless the clinic lets them change schedules', async () => {
    const s = await withHours();
    const desk = await receptionist(s);
    const url = `/doctors/${s.doctor.id}`;
    expect((await desk.get(`${url}/schedule`)).status).toBe(200);
    expect((await day(s, MON, '', desk)).slots).toEqual(ALL);
    const body = { duration: 'FULL_DAY', category: 'OTHER', startDate: MON };
    expect((await desk.put(`${url}/schedule`, mornings(s))).status).toBe(403);
    expect((await desk.post(`${url}/leaves`, body)).status).toBe(403);
    expect((await desk.post('/holidays', { name: 'Extra', date: MON })).status).toBe(403);
    expect((await desk.get(`${url}/schedule-history`)).status).toBe(403);

    const trusted = await receptionist(s, true);
    expect((await trusted.put(`${url}/schedule`, mornings(s))).body.status).toBe('APPROVED');
    // They enter leave; the admin approves it
    const leave = await trusted.post(`${url}/leaves`, body);
    expect(leave.body.status).toBe('PENDING');
    expect((await trusted.post(`/leaves/${leave.body.id}/approve`)).status).toBe(403);
    expect((await trusted.post('/holidays', { name: 'Extra', date: MON })).status).toBe(403);
  });
});

describe('history', () => {
  it('records who changed what, in the schedule history and in the activity', async () => {
    const s = await withHours();
    await s.admin.post(`/doctors/${s.doctor.id}/leaves`, { duration: 'FULL_DAY', category: 'MEDICAL', startDate: MON, note: 'Private reason' });
    const history = (await s.admin.get(`/doctors/${s.doctor.id}/schedule-history`)).body;
    expect(history.items.map((i: { action: string }) => i.action)).toEqual(['leave.added', 'schedule.changed']);
    expect(history.items[1]).toMatchObject({ actorName: 'Clinic Admin', snapshot: { sessions: [{ start: '10:00', breaks: [{ kind: 'LUNCH' }] }] } });
    const activity = JSON.stringify((await s.admin.get('/clinic/audit-logs')).body);
    expect(activity).toContain('leave.added');
    expect(activity).not.toContain('Private reason');
  });
});

describe('calendar', () => {
  it('shows hours, breaks, leave, holidays, changes and occupied time, without patients', async () => {
    const s = await withHours();
    const id = await book(s, MON, '10:00', '10:30');
    await s.admin.post('/holidays', { name: 'Fair', date: NEXT_MON, branchId: s.main });
    await s.admin.post(`/doctors/${s.doctor.id}/leaves`, { duration: 'CUSTOM', category: 'MEDICAL', startDate: MON, start: '12:00', end: '13:00' });
    await s.admin.post(`/doctors/${s.doctor.id}/schedule-overrides`, { date: TUE, sessions: [{ branchId: s.main, start: '09:00', end: '10:00' }], note: 'Extra' });
    const month = await s.admin.get(`/calendar/month?date=${TUE}`);
    expect(month.body).toMatchObject({ view: 'month', from: '2030-01-01', to: '2030-01-31', holidays: [{ date: NEXT_MON, name: 'Fair', branch: { name: 'Main' } }] });
    const days = month.body.doctors.items[0].days;
    expect(days).toHaveLength(31);
    expect(days[6]).toMatchObject({
      date: MON, status: 'WORKING', override: null, leaves: [{ start: '12:00', end: '13:00' }],
      sessions: [{ start: '10:00', end: '13:00', branch: { name: 'Main' }, breaks: [{ start: '11:00', end: '11:30', kind: 'LUNCH' }] }],
      appointmentCount: 1, appointments: [],
    });
    const week = await s.admin.get(`/calendar/week?date=${TUE}&branchId=${s.main}`);
    expect(week.body).toMatchObject({ from: MON, to: '2030-01-13' });
    expect(week.body.doctors.items[0].days[0]).toMatchObject({ appointmentCount: 1, appointments: [{ id, start: '10:00', end: '10:30', status: 'CONFIRMED' }] });
    expect(week.text).not.toMatch(/Secret|patient|MEDICAL/i);
    expect((await s.admin.get(`/calendar/month?date=${MON}&branchId=${s.second}`)).body.doctors.items[0].days[6].appointmentCount).toBe(0);
    expect(days[7]).toMatchObject({ override: { note: 'Extra' }, status: 'WORKING' });
    expect(days[13]).toMatchObject({ status: 'HOLIDAY', sessions: [{ holiday: 'Fair' }] });
    expect(month.text).not.toMatch(/Secret|patient|MEDICAL/i);
    expect((await s.admin.get(`/calendar/day?date=${MON}`)).body.doctors.items[0].days).toHaveLength(1);
  });

  it('filters by doctor and branch, and shows doctors only themselves', async () => {
    const s = await withHours();
    const other = await newDoctor(s.clinic, [s.second], { displayName: 'Dr. Aarti' });
    const seen = async (q: string, client = s.admin) => (await client.get(`/calendar/day${q}`)).body.doctors.items.map((d: { id: string }) => d.id);
    expect(await seen('')).toEqual([other.id, s.doctor.id]);
    expect(await seen(`?doctorId=${other.id}`)).toEqual([other.id]);
    expect(await seen(`?branchId=${s.main}`)).toEqual([s.doctor.id]);
    expect(await seen('', other.client)).toEqual([other.id]);
    expect(await seen('?pageSize=1&page=2')).toEqual([s.doctor.id]);
  });

  it('exposes appointmentNumber, source and lifecycle statuses without patient PII, and gates CANCELLED on includeCancelled', async () => {
    const s = await withHours();
    const confirmedId = await book(s, MON, '10:00', '10:30', 'CONFIRMED');
    const pendingId = await book(s, MON, '10:30', '11:00', 'PENDING_APPROVAL');
    const rescheduleId = await book(s, MON, '11:30', '12:00', 'RESCHEDULE_REQUESTED');
    const completedId = await book(s, MON, '12:00', '12:30', 'COMPLETED');
    const noShowId = await book(s, MON, '12:30', '13:00', 'NO_SHOW');
    const cancelledId = await book(s, MON, '10:00', '10:30', 'CANCELLED');
    await harness().owner.query(`UPDATE appointments SET source = 'WHATSAPP' WHERE id = $1`, [pendingId]);
    await harness().owner.query(`UPDATE appointments SET source = 'ONLINE' WHERE id = $1`, [cancelledId]);

    const expectedNumber = (id: string) => `FIX-${MON.replaceAll('-', '')}-${id.slice(0, 6).toUpperCase()}`;
    const expectedKeys = ['appointmentNumber', 'branchId', 'end', 'id', 'source', 'start', 'status'];
    const piiLeak = /Secret|patient|patientId|fullName|phone/i;

    const dayRes = await s.admin.get(`/calendar/day?date=${MON}`);
    expect(dayRes.status).toBe(200);
    expect(dayRes.text).not.toMatch(piiLeak);
    const dayEntry = dayRes.body.doctors.items[0].days[0];
    expect(dayEntry.appointmentCount).toBe(5);
    expect(dayEntry.appointments).toHaveLength(5);
    for (const appt of dayEntry.appointments) expect(Object.keys(appt).sort()).toEqual(expectedKeys);
    expect(dayEntry.appointments.map((a: { id: string }) => a.id).sort()).toEqual(
      [confirmedId, pendingId, rescheduleId, completedId, noShowId].sort(),
    );
    expect(dayEntry.appointments.find((a: { id: string }) => a.id === confirmedId)).toEqual({
      id: confirmedId, appointmentNumber: expectedNumber(confirmedId), status: 'CONFIRMED', source: 'INTERNAL_API',
      branchId: s.main, start: '10:00', end: '10:30',
    });
    expect(dayEntry.appointments.find((a: { id: string }) => a.id === pendingId)).toEqual({
      id: pendingId, appointmentNumber: expectedNumber(pendingId), status: 'PENDING_APPROVAL', source: 'WHATSAPP',
      branchId: s.main, start: '10:30', end: '11:00',
    });

    const weekFalse = await s.admin.get(`/calendar/week?date=${TUE}&includeCancelled=false`);
    expect(weekFalse.status).toBe(200);
    expect(weekFalse.text).not.toMatch(piiLeak);
    expect(weekFalse.body.doctors.items[0].days[0].appointmentCount).toBe(5);
    expect(weekFalse.body.doctors.items[0].days[0].appointments.some((a: { status: string }) => a.status === 'CANCELLED')).toBe(false);

    const weekTrue = await s.admin.get(`/calendar/week?date=${TUE}&includeCancelled=true`);
    expect(weekTrue.status).toBe(200);
    expect(weekTrue.text).not.toMatch(piiLeak);
    const weekTrueDay = weekTrue.body.doctors.items[0].days[0];
    expect(weekTrueDay.appointmentCount).toBe(6);
    for (const appt of weekTrueDay.appointments) expect(Object.keys(appt).sort()).toEqual(expectedKeys);
    expect(weekTrueDay.appointments.find((a: { id: string }) => a.id === cancelledId)).toEqual({
      id: cancelledId, appointmentNumber: expectedNumber(cancelledId), status: 'CANCELLED', source: 'ONLINE',
      branchId: s.main, start: '10:00', end: '10:30',
    });

    const monthDefault = await s.admin.get(`/calendar/month?date=${MON}`);
    expect(monthDefault.status).toBe(200);
    expect(monthDefault.body.doctors.items[0].days[6].appointmentCount).toBe(5);
    expect(monthDefault.body.doctors.items[0].days[6].appointments).toEqual([]);

    const monthWithCancelled = await s.admin.get(`/calendar/month?date=${MON}&includeCancelled=true`);
    expect(monthWithCancelled.status).toBe(200);
    expect(monthWithCancelled.body.doctors.items[0].days[6].appointmentCount).toBe(6);
    expect(monthWithCancelled.body.doctors.items[0].days[6].appointments).toEqual([]);

    const invalid = await s.admin.get(`/calendar/day?date=${MON}&includeCancelled=yes`);
    expect(invalid.status).toBe(400);
  });
});
