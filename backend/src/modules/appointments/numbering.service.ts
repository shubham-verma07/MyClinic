import { Injectable } from '@nestjs/common';
import { AppError } from '../../common/errors.js';
import type { Tx } from '../../database/db.service.js';

const DATE_KEY_PATTERN = /^\d{8}$/;
const CLINIC_CODE_PATTERN = /^[A-Z0-9]{2,10}$/;

function assertDateKey(dateKey: string): void {
  if (!DATE_KEY_PATTERN.test(dateKey)) {
    throw AppError.badRequest('INVALID_DATE_KEY', 'Appointment date key must be in YYYYMMDD format.');
  }
}

function assertClinicCode(clinicCode: string): void {
  if (!CLINIC_CODE_PATTERN.test(clinicCode)) {
    throw AppError.badRequest('INVALID_CLINIC_CODE', 'Clinic code must be 2 to 10 uppercase alphanumeric characters.');
  }
}

/** Formats an immutable appointment number without truncating past 6 digits. */
export function formatAppointmentNumber(clinicCode: string, dateKey: string, seq: number): string {
  assertClinicCode(clinicCode);
  assertDateKey(dateKey);
  if (!Number.isInteger(seq) || seq < 1) {
    throw AppError.badRequest('INVALID_SEQUENCE_VALUE', 'Appointment sequence value must be a positive integer.');
  }
  return `${clinicCode}-${dateKey}-${String(seq).padStart(6, '0')}`;
}

@Injectable()
export class NumberingService {
  /** Atomically allocates the next clinic- and date-scoped appointment number inside `tx`. */
  async next(tx: Tx, tenantId: string, clinicCode: string, scheduledDateKey: string): Promise<string> {
    assertClinicCode(clinicCode);
    assertDateKey(scheduledDateKey);

    const rows = await tx.$queryRaw<{ last_value: number }[]>`
      INSERT INTO appointment_sequences (tenant_id, date_key, last_value)
      VALUES (${tenantId}::uuid, ${scheduledDateKey}, 1)
      ON CONFLICT (tenant_id, date_key)
      DO UPDATE SET last_value = appointment_sequences.last_value + 1
      RETURNING last_value
    `;

    let seq = Number(rows[0].last_value);

    // Avoid colliding with migration-backfilled LEGACY-YYYYMMDD-NNNNNN numbers when starting fresh.
    if (clinicCode === 'LEGACY' && seq === 1) {
      const legacyPattern = `LEGACY-${scheduledDateKey}-%`;
      const existing = await tx.$queryRaw<{ max_seq: number | null }[]>`
        SELECT MAX(substring(appointment_number FROM '^LEGACY-[0-9]{8}-([0-9]+)$')::int) AS max_seq
        FROM appointments
        WHERE tenant_id = ${tenantId}::uuid
          AND appointment_number LIKE ${legacyPattern}
      `;
      const maxSeq = existing[0]?.max_seq;
      if (maxSeq !== null && maxSeq !== undefined && maxSeq >= seq) {
        const bumped = await tx.$queryRaw<{ last_value: number }[]>`
          UPDATE appointment_sequences
          SET last_value = GREATEST(appointment_sequences.last_value, ${maxSeq}) + 1
          WHERE tenant_id = ${tenantId}::uuid AND date_key = ${scheduledDateKey}
          RETURNING last_value
        `;
        seq = Number(bumped[0].last_value);
      }
    }

    return formatAppointmentNumber(clinicCode, scheduledDateKey, seq);
  }
}
