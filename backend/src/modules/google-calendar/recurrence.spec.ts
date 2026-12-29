import { describe, expect, it } from 'vitest';
import {
  buildAppointmentEventPayload,
  computePayloadHash,
  expandExternalEventToBusyPeriods,
  isValidGoogleEventId,
  parseGoogleEventTimes,
  sanitizeErrorMessage,
  toGoogleEventId,
} from './recurrence.js';

describe('toGoogleEventId', () => {
  it('generates deterministic valid RFC 2938 base32hex IDs', () => {
    const id = '01941234-5678-7abc-8def-1234567890ab';
    const first = toGoogleEventId(id);
    expect(first).toBe(toGoogleEventId(id));
    expect(isValidGoogleEventId(first)).toBe(true);
    expect(first).toMatch(/^[a-v0-9]{5,1024}$/);
  });

  it('produces unique IDs for distinct appointments', () => {
    expect(toGoogleEventId('01941234-5678-7abc-8def-1234567890ab'))
      .not.toBe(toGoogleEventId('01941234-5678-7abc-8def-1234567890ac'));
  });
});

describe('buildAppointmentEventPayload', () => {
  const base = {
    appointmentId: '01941234-5678-7abc-8def-1234567890ab',
    appointmentNumber: 'ABC-20261229-000042',
    doctorDisplayName: 'Amit Sharma',
    clinicName: 'MyClinic',
    branchName: 'Main Branch',
    clinicTimezone: 'Asia/Kolkata',
    startsAt: new Date('2026-12-29T04:30:00.000Z'),
    endsAt: new Date('2026-12-29T05:00:00.000Z'),
    appointmentType: 'Consultation',
    patientFullName: 'Rohan Verma',
  };

  it('omits patient identity by default in REFERENCE_ONLY mode', () => {
    const payload = buildAppointmentEventPayload({ ...base, privacyMode: 'REFERENCE_ONLY' });
    expect(payload.summary).toBe('Clinic Appointment — Dr. Amit Sharma');
    expect(payload.description).toContain('ABC-20261229-000042');
    expect(payload.description).not.toContain('Rohan');
    expect(payload.description).not.toContain('Verma');
    expect(payload.visibility).toBe('private');
    expect(payload.extendedProperties.private.docdinManaged).toBe('true');
  });

  it('includes appointment type without patient name in INCLUDE_TYPE mode', () => {
    const payload = buildAppointmentEventPayload({ ...base, privacyMode: 'INCLUDE_TYPE' });
    expect(payload.summary).toBe('Consultation — Dr. Amit Sharma');
    expect(payload.description).toContain('Type: Consultation');
    expect(payload.summary).not.toContain('Rohan');
  });

  it('includes only patient first name in INCLUDE_PATIENT_FIRST_NAME mode', () => {
    const payload = buildAppointmentEventPayload({ ...base, privacyMode: 'INCLUDE_PATIENT_FIRST_NAME' });
    expect(payload.summary).toContain('Rohan');
    expect(payload.summary).not.toContain('Verma');
  });

  it('changes payload hash when times or cancellation status change', () => {
    const p1 = buildAppointmentEventPayload({ ...base, privacyMode: 'REFERENCE_ONLY' });
    const p2 = buildAppointmentEventPayload({ ...base, privacyMode: 'REFERENCE_ONLY', statusPrefix: 'CANCELLED' });
    expect(computePayloadHash(p1)).not.toBe(computePayloadHash(p2));
    expect(p2.status).toBe('cancelled');
    expect(p2.transparency).toBe('transparent');
  });
});

describe('parseGoogleEventTimes', () => {
  it('parses timed events and all-day events in the calendar timezone', () => {
    const timed = parseGoogleEventTimes({
      id: 'ev1',
      start: { dateTime: '2026-12-29T10:00:00+05:30', timeZone: 'Asia/Kolkata' },
      end: { dateTime: '2026-12-29T11:00:00+05:30', timeZone: 'Asia/Kolkata' },
    }, 'Asia/Kolkata');
    expect(timed.isAllDay).toBe(false);
    expect(timed.startsAt?.toISOString()).toBe('2026-12-29T04:30:00.000Z');
    expect(timed.endsAt?.toISOString()).toBe('2026-12-29T05:30:00.000Z');

    const allDay = parseGoogleEventTimes({
      id: 'ev2',
      start: { date: '2026-12-29' },
      end: { date: '2026-12-30' },
    }, 'Asia/Kolkata');
    expect(allDay.isAllDay).toBe(true);
    expect(allDay.startsAt?.toISOString()).toBe('2026-12-28T18:30:00.000Z');
    expect(allDay.endsAt?.toISOString()).toBe('2026-12-29T18:30:00.000Z');
  });
});

describe('expandExternalEventToBusyPeriods', () => {
  const windowStart = new Date('2026-12-28T00:00:00.000Z');
  const windowEnd = new Date('2027-01-15T00:00:00.000Z');

  it('ignores transparent (free), cancelled, deleted, and DocDin-managed events', () => {
    const base = {
      startsAt: new Date('2026-12-29T05:00:00.000Z'),
      endsAt: new Date('2026-12-29T06:00:00.000Z'),
      isAllDay: false,
      originalTimezone: 'Asia/Kolkata',
      recurrence: [],
      status: 'confirmed',
      transparency: 'opaque',
      isDocdinManaged: false,
      deletedAt: null,
    };
    expect(expandExternalEventToBusyPeriods(base, 'Asia/Kolkata', windowStart, windowEnd)).toHaveLength(1);
    expect(expandExternalEventToBusyPeriods({ ...base, transparency: 'transparent' }, 'Asia/Kolkata', windowStart, windowEnd)).toEqual([]);
    expect(expandExternalEventToBusyPeriods({ ...base, status: 'cancelled' }, 'Asia/Kolkata', windowStart, windowEnd)).toEqual([]);
    expect(expandExternalEventToBusyPeriods({ ...base, deletedAt: new Date() }, 'Asia/Kolkata', windowStart, windowEnd)).toEqual([]);
    expect(expandExternalEventToBusyPeriods({ ...base, isDocdinManaged: true }, 'Asia/Kolkata', windowStart, windowEnd)).toEqual([]);
  });

  it('expands weekly recurring events while honoring EXDATE and overridden exception starts', () => {
    const start = new Date('2026-12-29T04:30:00.000Z'); // Tue 10:00 IST
    const end = new Date('2026-12-29T05:30:00.000Z');   // Tue 11:00 IST
    const exdate = new Date('2027-01-05T04:30:00.000Z'); // Next Tue excluded via override
    const periods = expandExternalEventToBusyPeriods(
      {
        startsAt: start,
        endsAt: end,
        isAllDay: false,
        originalTimezone: 'Asia/Kolkata',
        recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU,TH;COUNT=5'],
        status: 'confirmed',
        transparency: 'opaque',
        isDocdinManaged: false,
        deletedAt: null,
      },
      'Asia/Kolkata',
      windowStart,
      windowEnd,
      new Set([exdate.getTime()]),
    );
    // Tue Dec 29, Thu Dec 31, (Tue Jan 5 excluded), Thu Jan 7, Tue Jan 12 => 4 busy periods
    expect(periods).toHaveLength(4);
    expect(periods.some((p) => p.startsAt.getTime() === exdate.getTime())).toBe(false);
  });

  it('expands monthly ordinal BYDAY rules (e.g. first Monday)', () => {
    const periods = expandExternalEventToBusyPeriods(
      {
        startsAt: new Date('2027-01-04T04:30:00.000Z'), // First Monday of Jan 2027
        endsAt: new Date('2027-01-04T05:30:00.000Z'),
        isAllDay: false,
        originalTimezone: 'Asia/Kolkata',
        recurrence: ['RRULE:FREQ=MONTHLY;BYDAY=1MO'],
        status: 'confirmed',
        transparency: 'opaque',
        isDocdinManaged: false,
        deletedAt: null,
      },
      'Asia/Kolkata',
      new Date('2027-01-01T00:00:00.000Z'),
      new Date('2027-03-15T00:00:00.000Z'),
    );
    expect(periods.map((p) => p.startsAt.toISOString())).toEqual([
      '2027-01-04T04:30:00.000Z',
      '2027-02-01T04:30:00.000Z',
      '2027-03-01T04:30:00.000Z',
    ]);
  });
});

describe('sanitizeErrorMessage', () => {
  it('redacts bearer tokens and OAuth query secrets', () => {
    const scrubbed = sanitizeErrorMessage(new Error('Failed with Bearer secret-token-123 and refresh_token=1//abc&client_secret=xyz'));
    expect(scrubbed).not.toContain('secret-token-123');
    expect(scrubbed).not.toContain('1//abc');
    expect(scrubbed).not.toContain('xyz');
    expect(scrubbed).toContain('[REDACTED]');
  });
});
