import { DbService, type Tx } from '../database/db.service.js';
import type { ClinicRole } from '../generated/prisma/enums.js';
import { deriveClinicCode } from '../modules/clinics/clinics.service.js';
import { PasswordService } from '../modules/identity/password.service.js';
import { parseTime, toDate } from '../modules/scheduling/time.js';

/**
 * Two sample clinics that share one doctor. Runs as the restricted runtime role, so it
 * obeys the same RLS policies as the API. Safe to repeat: existing clinics are skipped.
 */
const url = process.env.APP_DATABASE_URL;
const password = process.env.DEMO_PASSWORD;
if (process.env.ALLOW_DEMO_SEED !== 'true') throw new Error('Set ALLOW_DEMO_SEED=true to load demo data. Never do this in production.');
if (!url || !password || password.length < 12) throw new Error('APP_DATABASE_URL and DEMO_PASSWORD (12+ characters) are required');

interface DemoStaff { email: string; name: string; roles: ClinicRole[]; branch: number; specialization?: string; hours?: [start: string, end: string][] }
const CLINICS: { name: string; slug: string; city: string; state: string; phone: string; address: string; branches: string[]; staff: DemoStaff[] }[] = [
  {
    name: 'Sunrise Family Clinic', slug: 'sunrise-family', city: 'Pune', state: 'Maharashtra', phone: '+912025550101',
    address: '14 Law College Road', branches: ['Erandwane', 'Baner'],
    staff: [
      { email: 'asha@sunrise.example', name: 'Dr. Asha Kulkarni', roles: ['CLINIC_ADMIN', 'DOCTOR'], branch: 0, specialization: 'Family medicine', hours: [['09:30', '13:30'], ['17:00', '20:00']] },
      { email: 'vikram@doctors.example', name: 'Dr. Vikram Rao', roles: ['DOCTOR'], branch: 1, specialization: 'Dermatology', hours: [['10:00', '14:00']] },
      { email: 'neha@sunrise.example', name: 'Neha Patil', roles: ['RECEPTIONIST'], branch: 0 },
    ],
  },
  {
    name: 'Lakeside Dental', slug: 'lakeside-dental', city: 'Bengaluru', state: 'Karnataka', phone: '+918025550102',
    address: '7 Ulsoor Road', branches: ['Ulsoor'],
    staff: [
      { email: 'imran@lakeside.example', name: 'Imran Sheikh', roles: ['CLINIC_ADMIN'], branch: 0 },
      { email: 'vikram@doctors.example', name: 'Dr. Vikram Rao', roles: ['DOCTOR'], branch: 0, specialization: 'Oral dermatology' },
    ],
  },
];

/** Monday to Saturday, with a tea break in the middle of the first session. */
async function addHours(tx: Tx, tenantId: string, doctorProfileId: string, requestedBy: string, branchId: string, hours: [string, string][]): Promise<void> {
  const schedule = await tx.doctorSchedule.create({
    data: { tenantId, doctorProfileId, kind: 'WEEKLY', status: 'APPROVED', effectiveFrom: toDate('2026-01-01'), requestedBy, decidedBy: requestedBy, decidedAt: new Date() },
  });
  for (const weekday of [1, 2, 3, 4, 5, 6]) {
    for (const [i, [start, end]] of hours.entries()) {
      const session = await tx.doctorScheduleSession.create({
        data: { tenantId, scheduleId: schedule.id, branchId, weekday, startMinute: parseTime(start), endMinute: parseTime(end) },
      });
      if (i === 0) await tx.doctorBreak.create({ data: { tenantId, sessionId: session.id, kind: 'TEA', startMinute: parseTime('11:30'), endMinute: parseTime('11:45') } });
    }
  }
}

const db = new DbService(url);
const passwordHash = await new PasswordService().hash(password);
const NO_USER = '';

try {
  for (const c of CLINICS) {
    const clinic = await db.platform(NO_USER, async (tx) => {
      if (await tx.clinic.findUnique({ where: { slug: c.slug } })) return null;
      return tx.clinic.create({
        data: { name: c.name, slug: c.slug, code: deriveClinicCode(c.slug), city: c.city, state: c.state, phone: c.phone, addressLine: c.address },
      });
    });
    if (!clinic) {
      console.log(`${c.name} already exists. Skipped.`);
      continue;
    }
    const tenantId = clinic.id;
    await db.tenant({ tenantId, userId: NO_USER }, async (tx) => {
      const branches = [];
      for (const name of c.branches) {
        branches.push(await tx.branch.create({ data: { tenantId, name, city: c.city, state: c.state, phone: c.phone } }));
      }
      await tx.clinicHoliday.createMany({
        data: [['Republic Day', '2026-01-26'], ['Independence Day', '2026-08-15'], ['Gandhi Jayanti', '2026-10-02']]
          .map(([name, date]) => ({ tenantId, name, date: toDate(date), isAnnual: true })),
      });
      for (const s of c.staff) {
        const user = await db.withAuthScope(tx, async () => {
          await tx.user.createMany({ data: { email: s.email, fullName: s.name }, skipDuplicates: true });
          const row = await tx.user.findUniqueOrThrow({ where: { email: s.email } });
          await tx.userCredential.createMany({ data: { userId: row.id, passwordHash }, skipDuplicates: true });
          return row;
        });
        const member = await tx.membership.create({
          data: { tenantId, userId: user.id, displayName: s.name, roles: s.roles, status: 'ACTIVE', joinedAt: new Date() },
        });
        await tx.membershipBranch.createMany({ data: { tenantId, membershipId: member.id, branchId: branches[s.branch].id } });
        if (s.roles.includes('DOCTOR')) {
          const doctor = await tx.doctorProfile.create({ data: { tenantId, membershipId: member.id, specialization: s.specialization } });
          if (s.hours) await addHours(tx, tenantId, doctor.id, member.id, branches[s.branch].id, s.hours);
        }
      }
    });
    console.log(`${c.name} created.`);
  }
} finally {
  await db.onModuleDestroy();
}
