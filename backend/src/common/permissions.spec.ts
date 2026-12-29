import { describe, expect, it } from 'vitest';
import { PERMISSIONS, permissionsFor } from './permissions.js';

describe('permissionsFor', () => {
  it('grants nothing without a role', () => expect(permissionsFor([])).toEqual([]));
  it('keeps management away from doctors and receptionists', () => {
    for (const role of ['DOCTOR', 'RECEPTIONIST'] as const) {
      const allowed = role === 'RECEPTIONIST' ? ['patient:manage', 'appointment:manage'] : [];
      expect(permissionsFor([role]).filter((p) => p.endsWith(':manage') || p.endsWith(':update') || p === 'audit:read')).toEqual(allowed);
    }
  });
  it('gives clinic admins every permission including phase 3 rights', () => {
    expect(permissionsFor(['CLINIC_ADMIN'])).toEqual([...PERMISSIONS]);
    for (const p of ['patient:merge', 'appointment:read', 'appointment:read-all', 'appointment:create', 'appointment:approve', 'appointment:manage'] as const) {
      expect(permissionsFor(['CLINIC_ADMIN'])).toContain(p);
    }
  });
  it('scopes doctors to own appointment read and approve only', () => {
    const perms = permissionsFor(['DOCTOR']);
    expect(perms).toContain('appointment:read');
    expect(perms).toContain('appointment:approve');
    for (const p of ['appointment:read-all', 'appointment:create', 'appointment:manage', 'patient:merge'] as const) {
      expect(perms).not.toContain(p);
    }
  });
  it('lets receptionists change schedules only when the clinic says so, and doctors never by that flag', () => {
    expect(permissionsFor(['RECEPTIONIST'], true)).toContain('schedule:manage');
    expect(permissionsFor(['RECEPTIONIST'], true)).not.toContain('schedule:approve');
    expect(permissionsFor(['RECEPTIONIST'], true)).not.toContain('appointment:approve');
    expect(permissionsFor(['DOCTOR'], true)).not.toContain('schedule:manage');
  });
  it('lets receptionists approve appointments only when approvesAppointments is true', () => {
    const without = permissionsFor(['RECEPTIONIST']);
    expect(without).toContain('appointment:read');
    expect(without).toContain('appointment:read-all');
    expect(without).toContain('appointment:create');
    expect(without).toContain('appointment:manage');
    expect(without).not.toContain('appointment:approve');
    expect(without).not.toContain('patient:merge');

    const withApproval = permissionsFor(['RECEPTIONIST'], false, true);
    expect(withApproval).toContain('appointment:approve');
    expect(withApproval).not.toContain('schedule:manage');
    expect(withApproval).not.toContain('schedule:approve');
    expect(withApproval).not.toContain('patient:merge');

    const withBoth = permissionsFor(['RECEPTIONIST'], true, true);
    expect(withBoth).toContain('schedule:manage');
    expect(withBoth).toContain('appointment:approve');

    const doctorWithFlags = permissionsFor(['DOCTOR'], true, true);
    expect(doctorWithFlags).not.toContain('schedule:manage');
    expect(doctorWithFlags).not.toContain('appointment:read-all');
    expect(doctorWithFlags).not.toContain('appointment:create');
    expect(doctorWithFlags).not.toContain('patient:merge');
  });
  it('merges several roles without duplicates', () => {
    expect(permissionsFor(['DOCTOR', 'CLINIC_ADMIN'])).toEqual(permissionsFor(['CLINIC_ADMIN']));
  });
});
