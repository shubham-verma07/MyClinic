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
  it('merges several roles without duplicates', () => {
    expect(permissionsFor(['DOCTOR', 'CLINIC_ADMIN'])).toEqual(permissionsFor(['CLINIC_ADMIN']));
  });
});
