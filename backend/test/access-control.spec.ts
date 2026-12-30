import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Harness, uniqEmail, type Client, type ClinicFixture } from './harness.js';

/** Walks every route the application really exposes, so a new route cannot dodge these checks. */
let h: Harness;
let clinic: ClinicFixture;
let doctor: Client;
let receptionist: Client;
let routes: { method: 'get' | 'post' | 'patch' | 'put' | 'delete'; path: string }[];

const PUBLIC = new Set([
  'post /auth/login', 'post /auth/refresh', 'post /auth/logout', 'post /auth/invitations/preview',
  'post /auth/invitations/accept', 'post /auth/password/reset', 'get /health/live', 'get /health/ready',
  'post /auth/mfa/login', 'post /auth/password/forgot', 'post /auth/email/verify', 'get /public/clinics/{slug}/privacy-notice',
  'get /integrations/google/callback', 'post /webhooks/google-calendar',
  'get /webhooks/whatsapp', 'post /webhooks/whatsapp',
  'post /webhooks/openwa',
  'post /webhooks/email', 'post /webhooks/sms', 'post /webhooks/razorpay',
  'post /public/clinics/{tenantId}/check-in',
  'post /public/clinics/{tenantId}/feedback/{id}',
  'get /public/queue/track/{token}',
  'get /public/queue/track/{token}/stream',
  'get /public/queue/display/{token}',
  'get /public/queue/display/{token}/stream',
]);
const STAFF_READABLE = new Set([
  'get /clinic/profile', 'get /clinic/billing/subscription', 'get /clinic/branches', 'get /clinic/staff', 'get /clinic/staff/{id}', 'get /clinic/dashboard', 'get /clinic/analytics',
  'get /clinic/patients', 'get /clinic/patients/search', 'get /clinic/patients/{id}',
  'get /clinic/patients/{id}/appointments', 'get /clinic/patients/{id}/communications', 'get /clinic/patients/{id}/consents', 'get /clinic/privacy/notices',
  'get /doctors', 'get /doctors/me', 'get /doctors/{id}', 'get /doctors/{id}/photo', 'get /doctors/{id}/schedule', 'get /doctors/{id}/availability',
  'get /doctors/{id}/breaks', 'get /doctors/{id}/leaves', 'get /leaves', 'get /holidays', 'get /calendar/day', 'get /calendar/week',
  'get /calendar/month', 'get /scheduling-settings',
  'get /calendar/conflicts', 'get /calendar/conflicts/{id}',
  'get /appointments', 'get /appointments/summary', 'get /appointments/pending-approval',
  'get /appointments/walk-in',
  'get /appointments/{id}', 'get /appointments/{id}/history', 'get /appointments/{id}/check-in',
  'get /patients/{id}/rebooking-options',
  'get /patients/{id}/appointment-preferences',
  'get /patient-queue', 'get /patient-queue/doctor/{doctorId}',
  'get /patient-queue/summary', 'get /patient-queue/eligible-appointments', 'get /patient-queue/{id}/history',
  'get /queue/settings',
  'get /no-show/analytics',
  'get /notifications', 'get /notifications/unread-count', 'get /notification-preferences',
]);
const STAFF_SELF_WRITABLE = new Set([
  'post /notifications/{id}/read', 'post /notifications/read-all', 'put /notification-preferences',
]);
const STAFF_READABLE_REQUIRES_QUERY = new Set([
  'get /appointments/availability',
  'get /appointments/alternatives',
]);
const RECEPTION_READABLE = new Set([
  'get /schedule-conflicts',
  'get /integrations/whatsapp/conversations',
  'get /integrations/whatsapp/conversations/staff',
  'get /integrations/whatsapp/clinic-info',
  'get /integrations/whatsapp/clinic-info/doctors',
  'get /integrations/whatsapp/patients/{id}/appointments',
  'get /notification-deliveries/escalations',
  'get /waiting-list', 'get /waiting-list/{id}',
  'get /no-show/reviews',
  'get /doctor-substitutions/appointments/{appointmentId}/suggest',
  'get /doctor-substitutions',
]);
const RECEPTION_READABLE_REQUIRES_QUERY = new Set([
  'get /doctor-substitutions/affected',
]);
/** Doctors reach these for themselves only; the walk below uses an unknown doctor. */
const DOCTOR_OWN = new Set([
  'put /doctors/{id}/schedule', 'delete /doctors/{id}/schedule/{scheduleId}', 'post /doctors/{id}/schedule-overrides', 'get /doctors/{id}/schedule-history',
  'post /doctors/{id}/breaks', 'patch /doctors/{id}/breaks/{breakId}', 'delete /doctors/{id}/breaks/{breakId}',
  'post /doctors/{id}/leaves', 'patch /doctors/{id}/leaves/{leaveId}', 'delete /doctors/{id}/leaves/{leaveId}',
  'get /doctors/{id}/google/connect', 'get /doctors/{id}/google/status', 'delete /doctors/{id}/google',
  'get /doctors/{id}/google/calendars', 'put /doctors/{id}/google/calendar', 'patch /doctors/{id}/google/settings',
  'post /doctors/{id}/google/sync', 'get /doctors/{id}/google/sync-status',
  'post /calendar/conflicts/{id}/resolve', 'post /calendar/conflicts/{id}/dismiss',
  'post /appointments/{id}/approve', 'post /appointments/{id}/reject',
  'post /appointments/{id}/complete', 'post /appointments/{id}/no-show',
  'post /appointments/{id}/reschedule-request', 'post /appointments/{id}/suggest-alternative',
  'post /appointments/{id}/approve-reschedule', 'post /appointments/{id}/cancel',
  'post /patient-queue/call-next', 'post /patient-queue/{id}/call', 'post /patient-queue/{id}/start-consultation',
  'post /patient-queue/{id}/complete', 'post /patient-queue/{id}/return-to-waiting',
  'post /patient-queue/{id}/recall', 'post /patient-queue/{id}/skip', 'post /patient-queue/{id}/cancel',
  'post /patient-queue/{id}/no-show', 'post /queue/sessions/status',
]);
const RECEPTION_WRITABLE = new Set([
  'post /clinic/patients', 'patch /clinic/patients/{id}', 'post /clinic/patients/{id}/verify', 'post /clinic/patients/{id}/consents',
  'post /clinic/patients/{id}/erasure-requests',
  'get /integrations/whatsapp/conversations/{id}/messages', 'patch /integrations/whatsapp/conversations/{id}',
  'post /integrations/whatsapp/conversations/{id}/reply',
  'post /integrations/whatsapp/conversations/{id}/takeover',
  'post /integrations/whatsapp/conversations/{id}/handback',
  'post /integrations/whatsapp/conversations/{id}/assign',
  'post /integrations/whatsapp/conversations/{id}/notes',
  'post /integrations/whatsapp/conversations/{id}/resume',
  'post /appointments', 'post /appointments/holds', 'delete /appointments/holds/{id}',
  'post /appointments/{id}/complete', 'post /appointments/{id}/no-show',
  'post /appointments/{id}/reschedule-request', 'post /appointments/{id}/cancel',
  'post /appointments/{id}/reassign-patient',
  'post /appointments/walk-in',
  'post /appointments/rebook',
  'post /appointments/release-slot',
  'put /patients/{id}/appointment-preferences',
  'delete /patients/{id}/appointment-preferences',
  'post /doctor-substitutions/bulk-preview',
  'post /doctor-substitutions/bulk',
  'post /doctor-substitutions',
  'post /doctor-substitutions/{id}/accept',
  'post /doctor-substitutions/{id}/reject',
  'post /feedback/{id}/respond',
  'post /appointments/{id}/check-in', 'post /appointments/{id}/check-out', 'post /appointments/{id}/check-in-token',
  'post /appointments/{id}/no-show/review', 'post /appointments/{id}/no-show/confirm', 'post /appointments/{id}/no-show/excuse',
  'post /waiting-list', 'patch /waiting-list/{id}', 'post /waiting-list/{id}/pause', 'post /waiting-list/{id}/resume',
  'post /waiting-list/{id}/cancel', 'post /waiting-list/{id}/offer',
  'post /waiting-list/offers/{id}/accept', 'post /waiting-list/offers/{id}/decline',
  'post /patient-queue/call-next', 'post /patient-queue/{id}/call', 'post /patient-queue/{id}/start-consultation',
  'post /patient-queue/{id}/complete', 'post /patient-queue/{id}/return-to-waiting', 'post /patient-queue/{id}/priority',
  'post /patient-queue/{id}/recall', 'post /patient-queue/{id}/skip', 'post /patient-queue/{id}/cancel',
  'post /patient-queue/{id}/no-show', 'post /patient-queue/{id}/reorder', 'post /patient-queue/{id}/tracking-link',
  'post /queue/sessions/status',
  'post /notification-deliveries/{id}/retry',
  'post /notification-deliveries/escalations/{id}/resolve',
]);
const key = (r: { method: string; path: string }) => `${r.method} ${r.path}`;
const concrete = (path: string) => path.replace(/\{\w+\}/g, '00000000-0000-4000-8000-000000000000');

beforeAll(async () => {
  h = await Harness.start();
  clinic = await h.clinic();
  doctor = (await h.staff(clinic, ['DOCTOR'])).client;
  receptionist = (await h.staff(clinic, ['RECEPTIONIST'])).client;
  const document = SwaggerModule.createDocument(h.app, new DocumentBuilder().build());
  routes = Object.entries(document.paths).flatMap(([path, methods]) =>
    Object.keys(methods).map((method) => ({ method: method as 'get', path: path.replace('/api/v1', '') })));
});
afterAll(() => h.stop());

it('finds the routes', () => {
  expect(routes.length).toBeGreaterThan(60);
  for (const p of [...PUBLIC, ...STAFF_READABLE, ...STAFF_SELF_WRITABLE, ...STAFF_READABLE_REQUIRES_QUERY, ...RECEPTION_WRITABLE, ...RECEPTION_READABLE, ...DOCTOR_OWN]) expect(routes.map(key)).toContain(p);
});

it('describes every doctor and scheduling route in the API documentation', () => {
  const document = SwaggerModule.createDocument(h.app, new DocumentBuilder().build());
  const described = Object.entries(document.paths).filter(([p]) => /\/(doctors|leaves|holidays|calendar|schedul)/.test(p));
  // 40 Phase 2 routes + 8 /doctors/:id/google/* + 4 /calendar/conflicts* + 1 /integrations/whatsapp/clinic-info/doctors
  expect(described.flatMap(([, methods]) => Object.values(methods)).length).toBe(53);
  for (const [path, methods] of described) for (const op of Object.values(methods)) expect((op as { summary?: string }).summary, path).toBeTruthy();
  const gcal = Object.entries(document.paths).filter(([p]) => p.includes('/integrations/google') || p.includes('/webhooks/google-calendar'));
  expect(gcal.flatMap(([, methods]) => Object.values(methods)).length).toBe(5);
  for (const [path, methods] of gcal) for (const op of Object.values(methods)) expect((op as { summary?: string }).summary, path).toBeTruthy();
});

it('describes every appointment route and exposes all patient routes in the API documentation', () => {
  const document = SwaggerModule.createDocument(h.app, new DocumentBuilder().build());
  const appointments = Object.entries(document.paths).filter(([p]) => p.startsWith('/api/v1/appointments'));
  expect(appointments.flatMap(([, methods]) => Object.values(methods)).length).toBe(30);
  for (const [path, methods] of appointments) {
    for (const op of Object.values(methods)) expect((op as { summary?: string }).summary, path).toBeTruthy();
  }
  const patients = Object.entries(document.paths).filter(([p]) => p.startsWith('/api/v1/clinic/patients'));
  expect(patients.flatMap(([, methods]) => Object.values(methods)).length).toBe(14);
});

it('describes every Phase 6 notification and automation route in Swagger', () => {
  const document = SwaggerModule.createDocument(h.app, new DocumentBuilder().build());
  const notifyRoutes = Object.entries(document.paths).filter(([p]) =>
    /\/(notifications|notification-preferences|notification-templates|automation-rules|notification-deliveries|notification-providers|webhooks\/email|webhooks\/sms)/.test(p));
  expect(notifyRoutes.flatMap(([, methods]) => Object.values(methods)).length).toBe(30);
  for (const [path, methods] of notifyRoutes) {
    for (const op of Object.values(methods)) expect((op as { summary?: string }).summary, path).toBeTruthy();
  }
});

it('hides another doctor\'s appointment availability from a DOCTOR (404)', async () => {
  const branch = await clinic.admin.post('/clinic/branches', { name: 'Availability Branch' });
  expect(branch.status).toBe(201);
  const otherDoc = await clinic.admin.post('/doctors', {
    email: uniqEmail('other-doc'),
    displayName: 'Other Doctor',
    branchIds: [branch.body.id],
  });
  expect(otherDoc.status).toBe(201);
  const res = await doctor.get(`/appointments/availability?doctorId=${otherDoc.body.doctor.id}&from=2030-01-07&to=2030-01-07`);
  expect(res.status).toBe(404);
});

it('requires sign-in on everything that is not deliberately public', async () => {
  for (const r of routes.filter((r) => !PUBLIC.has(key(r)))) {
    expect((await h.client(clinic.id).call(r.method, concrete(r.path))).status, key(r)).toBe(401);
  }
});

it('keeps every platform route from clinic staff, admins included', async () => {
  const platform = routes.filter((r) => r.path.startsWith('/platform'));
  expect(platform.length).toBeGreaterThan(8);
  for (const r of platform) {
    for (const client of [clinic.admin, doctor, receptionist]) {
      expect((await client.call(r.method, concrete(r.path))).status, key(r)).toBe(403);
    }
  }
});

it('lets doctors read and receptionists also keep the patient register, and nothing more', async () => {
  for (const r of routes.filter((r) => !PUBLIC.has(key(r)) && !/^\/(auth|platform)/.test(r.path) && !key(r).endsWith('/stream'))) {
    for (const client of [doctor, receptionist]) {
      const { status } = await client.call(r.method, concrete(r.path));
      if (STAFF_READABLE.has(key(r)) || STAFF_SELF_WRITABLE.has(key(r)) || (client === receptionist && RECEPTION_READABLE.has(key(r)))) expect([200, 404], key(r)).toContain(status);
      else if (STAFF_READABLE_REQUIRES_QUERY.has(key(r)) || (client === receptionist && RECEPTION_READABLE_REQUIRES_QUERY.has(key(r)))) expect([400, 404], key(r)).toContain(status);
      else if (client === doctor && DOCTOR_OWN.has(key(r))) expect([400, 404], key(r)).toContain(status);
      else if (client === receptionist && RECEPTION_WRITABLE.has(key(r))) expect([400, 404], key(r)).toContain(status);
      else expect(status, key(r)).toBe(403);
    }
  }
});

describe('role changes', () => {
  it('apply to sessions that are already open', async () => {
    const { id, client } = await h.staff(clinic, ['RECEPTIONIST']);
    expect((await client.post('/clinic/branches', { name: 'Too early' })).status).toBe(403);
    await clinic.admin.patch(`/clinic/staff/${id}`, { roles: ['CLINIC_ADMIN'] });
    expect((await client.post('/clinic/branches', { name: 'Allowed now' })).status).toBe(201);
    await clinic.admin.patch(`/clinic/staff/${id}`, { roles: ['RECEPTIONIST'] });
    expect((await client.post('/clinic/branches', { name: 'Too late' })).status).toBe(403);
  });

  it('grants appointment approval routes only while approvesAppointments is enabled on a receptionist', async () => {
    const { id, client } = await h.staff(clinic, ['RECEPTIONIST']);
    const missing = '00000000-0000-4000-8000-000000000000';
    const approvalPaths = [
      `/appointments/${missing}/approve`,
      `/appointments/${missing}/reject`,
      `/appointments/${missing}/suggest-alternative`,
      `/appointments/${missing}/approve-reschedule`,
    ];
    for (const path of approvalPaths) expect((await client.post(path, {})).status, `before ${path}`).toBe(403);
    expect((await clinic.admin.patch(`/clinic/staff/${id}`, { approvesAppointments: true })).status).toBe(200);
    for (const path of approvalPaths) expect([400, 404], `granted ${path}`).toContain((await client.post(path, {})).status);
    // Merge and privacy remain forbidden even for an approving receptionist.
    expect((await client.post(`/clinic/patients/${missing}/merge`, {})).status).toBe(403);
    expect((await client.get(`/clinic/patients/${missing}/export`)).status).toBe(403);
    expect((await clinic.admin.patch(`/clinic/staff/${id}`, { approvesAppointments: false })).status).toBe(200);
    for (const path of approvalPaths) expect((await client.post(path, {})).status, `revoked ${path}`).toBe(403);
  });
});

it('never returns secrets', async () => {
  const bodies = await Promise.all([
    clinic.admin.get('/auth/me'), clinic.admin.get('/clinic/staff'), clinic.admin.get('/clinic/audit-logs?pageSize=100'),
    h.superAdmin.get(`/platform/clinics/${clinic.id}`), h.superAdmin.get('/platform/audit-logs?pageSize=100'),
  ]);
  for (const res of bodies) {
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toMatch(/argon2|passwordHash|tokenHash|#token=/i);
  }
});
