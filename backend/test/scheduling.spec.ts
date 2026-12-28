import { describe, expect, it } from 'vitest';
import { addDays } from '../src/modules/scheduling/time.js';
import { ALL, book, day, harness, LUNCH, MON, mornings, newDoctor, NEXT_MON, receptionist, setup, today, TUE, useScheduling, withHours, type Setup } from './scheduling-fixture.js';

useScheduling();

describe('weekly hours', () => {
  it('produce slots with several sessions, breaks and days off', async () => {
    const s = await setup();
    const res = await s.admin.put(`/doctors/${s.doctor.id}/schedule`, {
      sessions: [
        { weekday: 1, branchId: s.main, start: '10:00', end: '13:00', breaks: [LUNCH, { start: '12:00', end: '12:30', kind: 'TEA' }] },
        { weekday: 1, branchId: s.second, start: '17:00', end: '18:00' },
      ],
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ kind: 'WEEKLY', status: 'APPROVED', effectiveFrom: today, effectiveTo: null });
    expect(await day(s, MON)).toEqual({ status: 'WORKING', slots: ['10:00', '10:30', '11:30', '12:30', '17:00', '17:30'] });
    expect(await day(s, MON, `&branchId=${s.second}`)).toMatchObject({ slots: ['17:00', '17:30'] });
    expect(await day(s, MON, '&duration=60')).toMatchObject({ slots: ['10:00', '17:00'] });
    expect(await day(s, TUE)).toEqual({ status: 'OFF', slots: [] });
  });

  it('respect buffer, interval and sizes of their own', async () => {
    const s = await setup({ bufferMinutes: 10 });
    const url = `/doctors/${s.doctor.id}/schedule`;
    const hours = [{ weekday: 1, branchId: s.main, start: '10:00', end: '12:00' }];
    await s.admin.put(url, { sessions: hours });
    expect((await day(s, MON)).slots).toEqual(['10:00', '10:40', '11:20']);
    await s.admin.put(url, { sessions: hours, slotIntervalMinutes: 45 });
    expect((await day(s, MON)).slots).toEqual(['10:00', '10:45', '11:30']);
    await s.admin.put(url, { sessions: hours, consultationMinutes: 20, bufferMinutes: 0 });
    expect((await day(s, MON)).slots).toHaveLength(6);
  });

  it('refuse impossible input and explain it', async () => {
    const s = await setup();
    const put = async (session: object, extra: object = {}) =>
      (await s.admin.put(`/doctors/${s.doctor.id}/schedule`, { sessions: [{ weekday: 1, branchId: s.main, start: '10:00', end: '13:00', ...session }], ...extra })).body.error;
    expect(await put({ end: '09:00' })).toMatchObject({ code: 'INVALID_SCHEDULE', message: 'Monday: working hours must end after they start.' });
    expect((await put({ breaks: [{ ...LUNCH, end: '13:30' }] })).message).toContain('within working hours');
    expect((await put({ breaks: [LUNCH, { ...LUNCH, start: '11:15', end: '11:45' }] })).message).toContain('breaks overlap');
    expect((await put({}, { slotIntervalMinutes: 20 })).message).toContain('slot starts');
    expect((await put({ start: '25:00' })).code).toBe('VALIDATION_FAILED');
    expect((await put({ weekday: 8 })).code).toBe('VALIDATION_FAILED');
    expect((await put({}, { effectiveFrom: '2030-02-30' })).code).toBe('VALIDATION_FAILED');
    expect((await put({}, { effectiveFrom: addDays(today, -1) })).code).toBe('DATE_PASSED');
    expect((await put({}, { effectiveFrom: TUE, effectiveTo: MON })).code).toBe('INVALID_DATES');
    const overlapping = await s.admin.put(`/doctors/${s.doctor.id}/schedule`, {
      sessions: [{ weekday: 1, branchId: s.main, start: '10:00', end: '13:00' }, { weekday: 1, branchId: s.second, start: '12:00', end: '14:00' }],
    });
    expect(overlapping.body.error.message).toBe('Monday: working hours overlap.');
    expect((await s.admin.get(`/doctors/${s.doctor.id}/schedule`)).body.current).toBeNull();
  });

  it('need a branch the doctor works at', async () => {
    const s = await setup();
    const third = (await s.admin.post('/clinic/branches', { name: 'Third' })).body.id;
    const put = (branchId: string) => s.admin.put(`/doctors/${s.doctor.id}/schedule`, { sessions: [{ weekday: 1, branchId, start: '10:00', end: '13:00' }] });
    expect((await put(third)).body.error.code).toBe('BRANCH_NOT_ASSIGNED');
    expect((await put(s.second)).status).toBe(200);
    expect((await s.admin.patch(`/doctors/${s.doctor.id}`, { branchIds: [s.main] })).body.error.code).toBe('BRANCH_IN_SCHEDULE');
  });

  it('change from a date on, keep the days before, and return when the change is withdrawn', async () => {
    const s = await withHours();
    const url = `/doctors/${s.doctor.id}/schedule`;
    const later = await s.admin.put(url, { effectiveFrom: NEXT_MON, effectiveTo: '2030-01-20', sessions: [{ weekday: 1, branchId: s.main, start: '15:00', end: '16:00' }] });
    expect((await day(s, MON)).slots).toEqual(ALL);
    expect((await day(s, NEXT_MON)).slots).toEqual(['15:00', '15:30']);
    expect((await day(s, '2030-01-21')).slots).toEqual(ALL);
    expect((await s.admin.get(url)).body).toMatchObject({ current: { effectiveFrom: today }, upcoming: [{ id: later.body.id }] });
    expect((await s.admin.call('delete', `${url}/${later.body.id}`)).body.status).toBe('CANCELLED');
    expect((await day(s, NEXT_MON)).slots).toEqual(ALL);
  });

  it('are changed one after another when two admins save at once', async () => {
    const s = await setup();
    const results = await Promise.all(Array.from({ length: 4 }, () => s.admin.put(`/doctors/${s.doctor.id}/schedule`, mornings(s))));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect((await day(s, MON)).slots).toEqual(ALL);
  });
});

describe('single days', () => {
  it('replace the week on one date, or make it a day off', async () => {
    const s = await withHours();
    const url = `/doctors/${s.doctor.id}/schedule-overrides`;
    await s.admin.post(url, { date: MON, sessions: [{ branchId: s.main, start: '18:00', end: '19:00' }], note: 'Evening' });
    expect((await day(s, MON)).slots).toEqual(['18:00', '18:30']);
    const off = await s.admin.post(url, { date: MON, sessions: [] });
    expect([off.status, (await day(s, MON)).status]).toEqual([201, 'OFF']);
    await s.admin.post(url, { date: TUE, sessions: [{ branchId: s.main, start: '10:00', end: '11:00' }] });
    expect((await day(s, TUE)).slots).toEqual(['10:00', '10:30']);
    expect((await day(s, NEXT_MON)).slots).toEqual(ALL);
    expect((await s.admin.get(`/doctors/${s.doctor.id}/schedule`)).body.overrides).toHaveLength(2);
    await s.admin.call('delete', `/doctors/${s.doctor.id}/schedule/${off.body.id}`);
    expect((await day(s, MON)).slots).toEqual(ALL);
  });
});

describe('breaks', () => {
  it('can be added, moved and removed, and keep existing appointments', async () => {
    const s = await withHours();
    const url = `/doctors/${s.doctor.id}/breaks`;
    const appointment = await book(s, MON, '12:00', '12:30');
    const added = await s.admin.post(url, { weekday: 1, start: '12:00', end: '12:30', kind: 'PERSONAL', label: 'Call' });
    expect(added.status).toBe(201);
    expect((await day(s, MON)).slots).toEqual(['10:00', '10:30', '11:30', '12:30']);
    expect((await s.admin.get('/schedule-conflicts')).body.items).toMatchObject([{ appointmentId: appointment, reason: 'OUTSIDE_HOURS' }]);
    expect((await s.admin.patch(`${url}/${added.body.id}`, { start: '12:15' })).body).toMatchObject({ start: '12:15', end: '12:30', label: 'Call' });
    expect((await s.admin.get(url)).body).toHaveLength(2);
    expect((await s.admin.call('delete', `${url}/${added.body.id}`)).status).toBe(204);
    expect((await s.admin.call('delete', `${url}/${added.body.id}`)).status).toBe(404);
    const { rows } = await harness().owner.query('SELECT status FROM appointments WHERE id = $1', [appointment]);
    expect(rows).toEqual([{ status: 'CONFIRMED' }]);
    expect((await s.admin.get('/schedule-conflicts')).body.total).toBe(0);
  });
  it('must fit into the hours and not overlap', async () => {
    const s = await withHours();
    const code = async (body: object) => (await s.admin.post(`/doctors/${s.doctor.id}/breaks`, { weekday: 1, kind: 'TEA', ...body })).body.error.code;
    expect(await code({ start: '12:45', end: '13:15' })).toBe('INVALID_SCHEDULE');
    expect(await code({ start: '11:15', end: '11:45' })).toBe('INVALID_SCHEDULE');
    expect(await code({ start: '12:00', end: '11:50' })).toBe('INVALID_SCHEDULE');
    const id = (await s.admin.get(`/doctors/${s.doctor.id}/breaks`)).body[0].id;
    expect((await s.admin.patch(`/doctors/${s.doctor.id}/breaks/${id}`, { end: '14:00' })).body.error.code).toBe('INVALID_SCHEDULE');
    const other = await withHours();
    expect((await other.admin.patch(`/doctors/${other.doctor.id}/breaks/${id}`, { end: '11:20' })).status).toBe(404);
  });
});

describe('leave', () => {
  const leave = (s: Setup, body: object, client = s.admin) =>
    client.post(`/doctors/${s.doctor.id}/leaves`, { duration: 'FULL_DAY', category: 'PERSONAL', startDate: MON, ...body });

  it('takes full days, half days and hours off', async () => {
    const s = await withHours();
    const full = await leave(s, { startDate: '2030-01-05', endDate: MON });
    expect([full.status, full.body.status]).toEqual([201, 'APPROVED']);
    expect(await day(s, MON)).toEqual({ status: 'LEAVE', slots: [] });
    await s.admin.call('delete', `/doctors/${s.doctor.id}/leaves/${full.body.id}`);
    expect((await day(s, MON)).slots).toEqual(ALL);

    const custom = await leave(s, { duration: 'CUSTOM', start: '10:15', end: '11:00' });
    expect((await day(s, MON)).slots).toEqual(['11:30', '12:00', '12:30']);
    await s.admin.patch('/scheduling-settings', { halfDayTime: '12:00' });
    const half = await s.admin.patch(`/doctors/${s.doctor.id}/leaves/${custom.body.id}`, { duration: 'HALF_DAY', half: 'SECOND' });
    expect(half.body).toMatchObject({ half: 'SECOND', start: '12:00', end: '24:00' });
    expect((await day(s, MON)).slots).toEqual(['10:00', '10:30', '11:30']);
  });

  it('wins over a changed day', async () => {
    const s = await withHours();
    await s.admin.post(`/doctors/${s.doctor.id}/schedule-overrides`, { date: MON, sessions: [{ branchId: s.main, start: '18:00', end: '19:00' }] });
    await leave(s, {});
    expect((await day(s, MON)).status).toBe('LEAVE');
  });

  it('refuses overlaps and incomplete input', async () => {
    const s = await withHours();
    const code = async (body: object) => (await leave(s, body)).body.error?.code;
    expect(await code({ endDate: '2030-01-01' })).toBe('INVALID_DATES');
    expect(await code({ duration: 'HALF_DAY' })).toBe('HALF_REQUIRED');
    expect(await code({ duration: 'CUSTOM' })).toBe('TIMES_REQUIRED');
    expect(await code({ duration: 'CUSTOM', start: '12:00', end: '11:00' })).toBe('INVALID_DATES');
    expect(await code({ duration: 'HALF_DAY', half: 'FIRST', endDate: TUE })).toBe('INVALID_DATES');
    expect(await code({ duration: 'HALF_DAY', half: 'FIRST' })).toBeUndefined();
    expect(await code({ duration: 'HALF_DAY', half: 'SECOND' })).toBeUndefined();
    expect(await code({})).toBe('LEAVE_OVERLAP');
    const parallel = await Promise.all([1, 2, 3].map(() => leave(s, { startDate: TUE })));
    expect(parallel.map((r) => r.status).sort()).toEqual([201, 409, 409]);
  });

  it('lists the appointments in the way, without cancelling them', async () => {
    const s = await withHours();
    const id = await book(s, MON, '10:00', '10:30');
    await book(s, NEXT_MON, '10:00', '10:30');
    const res = await leave(s, { category: 'EMERGENCY' });
    expect(res.body.conflicts).toMatchObject([{ appointmentId: id, reason: 'LEAVE', doctor: { id: s.doctor.id } }]);
    expect(JSON.stringify(res.body)).not.toContain('Secret');
    const desk = await receptionist(s);
    expect((await desk.get('/schedule-conflicts')).body).toMatchObject({ total: 1, items: [{ appointmentId: id }] });
    const { rows } = await harness().owner.query('SELECT status FROM appointments WHERE id = $1', [id]);
    expect(rows).toEqual([{ status: 'CONFIRMED' }]);
    await harness().owner.query(`UPDATE appointments SET status = 'CANCELLED' WHERE id = $1`, [id]);
    expect((await desk.get('/schedule-conflicts')).body.total).toBe(0);
  });

  it('waits for approval when a doctor asks, and blocks only once approved', async () => {
    const s = await withHours();
    const asked = await leave(s, { note: 'Family' }, s.doctor.client);
    expect(asked.body).toMatchObject({ status: 'PENDING', conflicts: [] });
    expect((await day(s, MON)).slots).toEqual(ALL);
    expect((await s.admin.get('/clinic/dashboard')).body.pendingLeaves).toBe(1);
    expect((await s.doctor.client.post(`/leaves/${asked.body.id}/approve`)).status).toBe(403);
    expect((await s.admin.post(`/leaves/${asked.body.id}/approve`, { note: 'Enjoy' })).body).toMatchObject({ status: 'APPROVED', decisionNote: 'Enjoy' });
    expect((await day(s, MON)).status).toBe('LEAVE');
    expect((await s.admin.post(`/leaves/${asked.body.id}/reject`)).body.error.code).toBe('ALREADY_DECIDED');
    expect((await s.doctor.client.patch(`/doctors/${s.doctor.id}/leaves/${asked.body.id}`, { startDate: TUE })).body.error.code).toBe('ALREADY_DECIDED');
    const second = await leave(s, { startDate: TUE }, s.doctor.client);
    expect((await s.admin.post(`/leaves/${second.body.id}/reject`)).body.status).toBe('REJECTED');
    const history = (await s.doctor.client.get(`/doctors/${s.doctor.id}/leaves`)).body;
    expect(history.items.map((l: { status: string }) => l.status)).toEqual(['REJECTED', 'APPROVED']);
  });

  it('follows the clinic policy for doctors', async () => {
    const s = await withHours();
    await s.admin.patch('/scheduling-settings', { doctorLeave: 'DIRECT' });
    expect((await leave(s, {}, s.doctor.client)).body.status).toBe('APPROVED');
    await s.admin.patch('/scheduling-settings', { doctorLeave: 'NONE' });
    expect((await leave(s, { startDate: TUE }, s.doctor.client)).body.error.code).toBe('ASK_ADMIN');
  });

  it('filters by doctor, date and status, and keeps reasons private', async () => {
    const s = await withHours();
    const other = await newDoctor(s.clinic, [s.main]);
    await leave(s, { category: 'MEDICAL', note: 'Surgery' });
    await s.admin.post(`/doctors/${other.id}/leaves`, { duration: 'FULL_DAY', category: 'OTHER', startDate: NEXT_MON });
    const total = async (q: string) => (await s.admin.get(`/leaves${q}`)).body.total;
    expect(await total('')).toBe(2);
    expect(await total(`?doctorId=${other.id}`)).toBe(1);
    expect(await total(`?from=${TUE}`)).toBe(1);
    expect(await total(`?to=${MON}`)).toBe(1);
    expect(await total('?status=PENDING')).toBe(0);
    const desk = await receptionist(s);
    const seen = (await desk.get(`/leaves?doctorId=${s.doctor.id}`)).body.items[0];
    expect(seen).toMatchObject({ category: null, note: null, startDate: MON });
    expect((await other.client.get('/leaves')).body.total).toBe(1);
  });
});

describe('holidays', () => {
  it('close the clinic, or one branch without touching the others', async () => {
    const s = await setup();
    await s.admin.put(`/doctors/${s.doctor.id}/schedule`, {
      sessions: [{ weekday: 1, branchId: s.main, start: '10:00', end: '11:00' }, { weekday: 1, branchId: s.second, start: '15:00', end: '16:00' }],
    });
    const local = await s.admin.post('/holidays', { name: 'Local fair', date: MON, branchId: s.main });
    expect(local.status).toBe(201);
    expect(await day(s, MON)).toEqual({ status: 'WORKING', slots: ['15:00', '15:30'] });
    await s.admin.post('/holidays', { name: 'Everyone off', date: MON });
    expect(await day(s, MON)).toEqual({ status: 'HOLIDAY', slots: [] });
    expect((await s.admin.post('/holidays', { name: 'Again', date: MON })).body.error.code).toBe('HOLIDAY_EXISTS');
  });

  it('repeat every year, can be switched off and removed', async () => {
    const s = await withHours();
    const { id } = (await s.admin.post('/holidays', { name: 'Founding day', date: '2027-01-07', isAnnual: true, description: 'Yearly' })).body;
    expect((await day(s, MON)).status).toBe('HOLIDAY');
    expect((await s.admin.get('/holidays?year=2030')).body.items).toMatchObject([{ id, date: '2027-01-07', isAnnual: true }]);
    expect((await s.admin.get('/holidays?year=2026')).body.total).toBe(0);
    await s.admin.patch(`/holidays/${id}`, { isActive: false });
    expect((await day(s, MON)).slots).toEqual(ALL);
    await s.admin.patch(`/holidays/${id}`, { isActive: true, isAnnual: false });
    expect((await day(s, MON)).status).toBe('WORKING');
    expect((await s.admin.call('delete', `/holidays/${id}`)).status).toBe(204);
    expect((await s.admin.get('/holidays')).body.total).toBe(0);
  });

  it('stay within their clinic', async () => {
    const [s, other] = [await withHours(), await withHours()];
    const { id } = (await s.admin.post('/holidays', { name: 'Ours', date: MON })).body;
    expect((await day(other, MON)).slots).toEqual(ALL);
    expect((await other.admin.patch(`/holidays/${id}`, { name: 'Hacked' })).status).toBe(404);
    expect((await other.admin.call('delete', `/holidays/${id}`)).status).toBe(404);
    expect((await other.admin.post('/holidays', { name: 'Extra', date: MON, branchId: s.main })).body.error.code).toBe('UNKNOWN_BRANCH');
  });
});
