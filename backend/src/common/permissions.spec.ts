import { describe, expect, it } from 'vitest';
import { permissionsFor } from './permissions.js';

describe('permissionsFor', () => {
  it('grants nothing without a role', () => expect(permissionsFor([])).toEqual([]));
  it('keeps management away from doctors and receptionists', () => {
    for (const role of ['DOCTOR', 'RECEPTIONIST'] as const) {
      const allowed = role === 'RECEPTIONIST' ? ['patient:manage'] : [];
      expect(permissionsFor([role]).filter((p) => p.endsWith(':manage') || p.endsWith(':update') || p === 'audit:read')).toEqual(allowed);
    }
  });
  it('lets receptionists change schedules only when the clinic says so, and doctors never by that flag', () => {
    expect(permissionsFor(['RECEPTIONIST'], true)).toContain('schedule:manage');
    expect(permissionsFor(['RECEPTIONIST'], true)).not.toContain('schedule:approve');
    expect(permissionsFor(['DOCTOR'], true)).not.toContain('schedule:manage');
  });
  it('merges several roles without duplicates', () => {
    expect(permissionsFor(['DOCTOR', 'CLINIC_ADMIN'])).toEqual(permissionsFor(['CLINIC_ADMIN']));
  });
});
