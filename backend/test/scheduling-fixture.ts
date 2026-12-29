import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll } from 'vitest';
import { localDay } from '../src/modules/scheduling/time.js';
import { Harness, uniqEmail, type Client, type ClinicFixture } from './harness.js';

/** Mondays far enough away that "now" does not matter. The clinics are in India: UTC+5:30, no clock changes. */
export const MON = '2030-01-07';
export const TUE = '2030-01-08';
export const NEXT_MON = '2030-01-14';
export const today = localDay(new Date(), 'Asia/Kolkata');

let h: Harness;
/** Call at the top of a test file. */
export function useScheduling(): void {
  beforeAll(async () => {
    h = await Harness.start();
  });
  afterAll(() => h.stop());
}
export const harness = () => h;

export interface Doctor { id: string; membershipId: string; client: Client }
export interface Setup { clinic: ClinicFixture; admin: Client; main: string; second: string; doctor: Doctor }

export async function newDoctor(clinic: ClinicFixture, branchIds: string[], body: object = {}): Promise<Doctor> {
  const res = await clinic.admin.post('/doctors', { email: uniqEmail('doc'), displayName: 'Dr. Rao', branchIds, consultationMinutes: 30, ...body });
  if (res.status !== 201) throw new Error(JSON.stringify(res.body));
  return { id: res.body.doctor.id, membershipId: res.body.doctor.membershipId, client: await h.accept(res.body.invitation, clinic.id) };
}
export async function setup(body: object = {}): Promise<Setup> {
  const clinic = await h.clinic();
  const branch = async (name: string) => (await clinic.admin.post('/clinic/branches', { name })).body.id as string;
  const [main, second] = [await branch('Main'), await branch('Second')];
  return { clinic, admin: clinic.admin, main, second, doctor: await newDoctor(clinic, [main, second], body) };
}
export const LUNCH = { start: '11:00', end: '11:30', kind: 'LUNCH' };
/** Mondays 10:00 to 13:00 with a break from 11:00 to 11:30: five slots of 30 minutes. */
export const mornings = (s: Setup, extra: object = {}) =>
  ({ effectiveFrom: today, sessions: [{ weekday: 1, branchId: s.main, start: '10:00', end: '13:00', breaks: [LUNCH] }], ...extra });
export async function withHours(body?: object): Promise<Setup> {
  const s = await setup(body);
  const res = await s.admin.put(`/doctors/${s.doctor.id}/schedule`, mornings(s));
  if (res.status !== 200) throw new Error(JSON.stringify(res.body));
  return s;
}
export const clock = (iso: string) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
export async function day(s: Setup, date: string, query = '', client = s.admin) {
  const res = await client.get(`/doctors/${s.doctor.id}/availability?from=${date}&to=${date}${query}`);
  if (res.status !== 200) throw new Error(JSON.stringify(res.body));
  const [d] = res.body.days;
  return { status: d.status, slots: d.slots.map((x: { startsAt: string }) => clock(x.startsAt)) };
}
export const ALL = ['10:00', '10:30', '11:30', '12:00', '12:30'];
export const at = (date: string, time: string) => new Date(`${date}T${time}:00+05:30`);
/** Phase 3 will create appointments; until then a row stands in for one. */
export async function book(s: Setup, date: string, start: string, end: string, status = 'CONFIRMED') {
  const [patient, id] = [randomUUID(), randomUUID()];
  const number = `FIX-${date.replaceAll('-', '')}-${id.slice(0, 6).toUpperCase()}`;
  await h.owner.query(`INSERT INTO patients (id, tenant_id, full_name) VALUES ($1, $2, 'Secret Patient')`, [patient, s.clinic.id]);
  await h.owner.query(`INSERT INTO appointments (id, tenant_id, branch_id, doctor_profile_id, patient_id, appointment_number, status, starts_at, ends_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [id, s.clinic.id, s.main, s.doctor.id, patient, number, status, at(date, start), at(date, end)]);
  return id;
}
export const receptionist = async (s: Setup, managesSchedules = false) => {
  const res = await s.admin.post('/clinic/staff', { email: uniqEmail('desk'), displayName: 'Desk', roles: ['RECEPTIONIST'], managesSchedules });
  return h.accept(res.body.invitation, s.clinic.id);
};

