import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { Tx } from '../../database/db.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { OutboxService } from '../notifications/outbox.service.js';
import { canonicalRequestHash, IdempotencyService } from './idempotency.service.js';
import { formatAppointmentNumber, NumberingService } from './numbering.service.js';

describe('formatAppointmentNumber', () => {
  it('pads sequence numbers to 6 digits', () => {
    expect(formatAppointmentNumber('CLN01', '20261228', 1)).toBe('CLN01-20261228-000001');
    expect(formatAppointmentNumber('AB', '20261228', 42)).toBe('AB-20261228-000042');
    expect(formatAppointmentNumber('CLINIC0001', '20261228', 999_999)).toBe('CLINIC0001-20261228-999999');
  });

  it('does not truncate sequences past 6 digits', () => {
    expect(formatAppointmentNumber('CLN01', '20261228', 1_000_000)).toBe('CLN01-20261228-1000000');
    expect(formatAppointmentNumber('CLN01', '20261228', 12_345_678)).toBe('CLN01-20261228-12345678');
  });

  it('rejects invalid date keys and clinic codes', () => {
    expect(() => formatAppointmentNumber('CLN01', '2026-12-28', 1)).toThrow(/date/i);
    expect(() => formatAppointmentNumber('CLN01', '2026122', 1)).toThrow(/date/i);
    expect(() => formatAppointmentNumber('cln01', '20261228', 1)).toThrow(/clinic code/i);
    expect(() => formatAppointmentNumber('A', '20261228', 1)).toThrow(/clinic code/i);
    expect(() => formatAppointmentNumber('TOOLONGCODE', '20261228', 1)).toThrow(/clinic code/i);
    expect(() => formatAppointmentNumber('CLN01', '20261228', 0)).toThrow(/sequence/i);
  });
});

describe('NumberingService.next', () => {
  const service = new NumberingService();

  it('rejects invalid scheduledDateKey before querying the database', async () => {
    const queryRaw = vi.fn();
    const tx = { $queryRaw: queryRaw } as unknown as Tx;
    await expect(service.next(tx, '00000000-0000-0000-0000-000000000001', 'CLN01', '2026-12-28')).rejects.toThrow();
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it('atomically increments and formats the appointment number', async () => {
    const queryRaw = vi.fn().mockResolvedValueOnce([{ last_value: 7 }]);
    const tx = { $queryRaw: queryRaw } as unknown as Tx;

    const num = await service.next(tx, '00000000-0000-0000-0000-000000000001', 'CLN01', '20261228');
    expect(num).toBe('CLN01-20261228-000007');
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });

  it('bumps past existing migration-backfilled LEGACY rows when starting at 1', async () => {
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([{ last_value: 1 }])
      .mockResolvedValueOnce([{ max_seq: 5 }])
      .mockResolvedValueOnce([{ last_value: 6 }]);
    const tx = { $queryRaw: queryRaw } as unknown as Tx;

    const num = await service.next(tx, '00000000-0000-0000-0000-000000000001', 'LEGACY', '20261228');
    expect(num).toBe('LEGACY-20261228-000006');
    expect(queryRaw).toHaveBeenCalledTimes(3);
  });
});

describe('canonicalRequestHash', () => {
  it('produces identical SHA-256 hex regardless of object key order', () => {
    const a = canonicalRequestHash({ b: 2, a: 1, nested: { z: true, a: 'x' } });
    const b = canonicalRequestHash({ nested: { a: 'x', z: true }, a: 1, b: 2 });
    expect(a).toBe(b);
    expect(a).toMatch(/^[a-f0-9]{64}$/);
    expect(a).toBe(createHash('sha256').update('{"a":1,"b":2,"nested":{"a":"x","z":true}}').digest('hex'));
  });

  it('is sensitive to array element order', () => {
    expect(canonicalRequestHash({ items: [1, 2] })).not.toBe(canonicalRequestHash({ items: [2, 1] }));
  });

  it('omits undefined object properties and normalizes Dates via toJSON', () => {
    const when = new Date('2026-12-28T10:00:00.000Z');
    expect(canonicalRequestHash({ a: 1, b: undefined, at: when })).toBe(
      canonicalRequestHash({ a: 1, at: '2026-12-28T10:00:00.000Z' }),
    );
  });
});

describe('IdempotencyService.run', () => {
  const service = new IdempotencyService();
  const tenantId = '00000000-0000-0000-0000-000000000001';

  function fakeTx(existing: Record<string, unknown> | null = null) {
    const executeRaw = vi.fn().mockResolvedValue(1);
    const findUnique = vi.fn().mockResolvedValue(existing);
    const del = vi.fn().mockResolvedValue(existing);
    const create = vi.fn().mockResolvedValue(null);
    return {
      tx: {
        $executeRaw: executeRaw,
        idempotencyRecord: { findUnique, delete: del, create },
      } as unknown as Tx,
      executeRaw,
      findUnique,
      del,
      create,
    };
  }

  it('runs fn directly without touching storage when key is missing or blank', async () => {
    const { tx, executeRaw, findUnique, create } = fakeTx();
    const res = await service.run(tx, tenantId, 'appointments.create', '   ', { a: 1 }, async () => ({
      statusCode: 201,
      body: { id: '1' },
    }));
    expect(res).toEqual({ statusCode: 201, body: { id: '1' }, replayed: false });
    expect(executeRaw).not.toHaveBeenCalled();
    expect(findUnique).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('rejects keys longer than 128 characters', async () => {
    const { tx } = fakeTx();
    await expect(
      service.run(tx, tenantId, 'appointments.create', 'x'.repeat(129), {}, async () => ({
        statusCode: 201,
        body: {},
      })),
    ).rejects.toMatchObject({ status: 400, code: 'INVALID_IDEMPOTENCY_KEY' });
  });

  it('replays a matching non-expired record without re-running fn', async () => {
    const hash = canonicalRequestHash({ b: 2, a: 1 });
    const { tx, create } = fakeTx({
      id: 'rec-1',
      requestHash: hash,
      statusCode: 201,
      responseBody: { id: 'apt-1' },
      expiresAt: new Date(Date.now() + 60_000),
    });
    const fn = vi.fn();

    const res = await service.run(tx, tenantId, 'appointments.create', 'key-1', { a: 1, b: 2 }, fn);
    expect(res).toEqual({ statusCode: 201, body: { id: 'apt-1' }, replayed: true });
    expect(fn).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('throws 409 IDEMPOTENCY_KEY_REUSED when hash differs for an active key', async () => {
    const { tx } = fakeTx({
      id: 'rec-1',
      requestHash: canonicalRequestHash({ a: 1 }),
      statusCode: 201,
      responseBody: { id: 'apt-1' },
      expiresAt: new Date(Date.now() + 60_000),
    });

    await expect(
      service.run(tx, tenantId, 'appointments.create', 'key-1', { a: 2 }, async () => ({
        statusCode: 201,
        body: {},
      })),
    ).rejects.toMatchObject({ status: 409, code: 'IDEMPOTENCY_KEY_REUSED' });
  });

  it('deletes expired records, runs fn, and stores JSON-round-tripped body with 24h expiry', async () => {
    const { tx, del, create, executeRaw } = fakeTx({
      id: 'rec-old',
      requestHash: canonicalRequestHash({ old: true }),
      statusCode: 200,
      responseBody: { id: 'old' },
      expiresAt: new Date(Date.now() - 1000),
    });
    const startsAt = new Date('2026-12-29T09:00:00.000Z');
    const before = Date.now();

    const res = await service.run(tx, tenantId, 'appointments.create', 'key-1', { a: 1 }, async () => ({
      statusCode: 201,
      body: { id: 'apt-2', startsAt },
    }));

    expect(executeRaw).toHaveBeenCalledTimes(1);
    expect(del).toHaveBeenCalledWith({ where: { id: 'rec-old' } });
    expect(res).toEqual({ statusCode: 201, body: { id: 'apt-2', startsAt }, replayed: false });
    expect(create).toHaveBeenCalledTimes(1);
    const saved = create.mock.calls[0][0].data;
    expect(saved.responseBody).toEqual({ id: 'apt-2', startsAt: '2026-12-29T09:00:00.000Z' });
    expect(saved.requestHash).toBe(canonicalRequestHash({ a: 1 }));
    expect(saved.expiresAt.getTime() - before).toBeGreaterThanOrEqual(24 * 60 * 60_000 - 1000);
    expect(saved.expiresAt.getTime() - before).toBeLessThanOrEqual(24 * 60 * 60_000 + 5000);
  });

  it('persists Prisma.JsonNull when fn returns null or undefined body', async () => {
    const nullCase = fakeTx();
    const nullRes = await service.run(nullCase.tx, tenantId, 'appointments.cancel', 'key-null', { id: '1' }, async () => ({
      statusCode: 204,
      body: null,
    }));
    expect(nullRes).toEqual({ statusCode: 204, body: null, replayed: false });
    expect(nullCase.create.mock.calls[0][0].data.responseBody).toBe(Prisma.JsonNull);

    const undefCase = fakeTx();
    const undefRes = await service.run(undefCase.tx, tenantId, 'appointments.cancel', 'key-undef', { id: '2' }, async () => ({
      statusCode: 204,
      body: undefined,
    }));
    expect(undefRes).toEqual({ statusCode: 204, body: undefined, replayed: false });
    expect(undefCase.create.mock.calls[0][0].data.responseBody).toBe(Prisma.JsonNull);
  });
});

describe('OutboxService', () => {
  const outbox = new OutboxService();

  it('enqueues INTERNAL and NOTIFY_EVENT appointment events with deterministic dedupeKeys and skipDuplicates', async () => {
    const createMany = vi.fn().mockResolvedValue({ count: 2 });
    const tx = { notificationJob: { createMany } } as unknown as Tx;
    const runAt = new Date('2026-12-28T12:00:00.000Z');

    await outbox.enqueueAppointmentEvent(tx, {
      tenantId: 'tenant-1',
      appointmentId: 'apt-1',
      statusLogId: 'log-1',
      eventType: 'appointment.created',
      metadata: {
        branchId: 'br-1',
        appointmentId: 'spoofed',
      },
      runAt,
    });

    expect(createMany).toHaveBeenCalledWith({
      data: [
        {
          tenantId: 'tenant-1',
          channel: 'INTERNAL',
          template: 'appointment.created',
          eventType: 'appointment.created',
          dedupeKey: 'apt-1:appointment.created:log-1',
          payload: {
            branchId: 'br-1',
            appointmentId: 'apt-1',
            statusLogId: 'log-1',
            eventType: 'appointment.created',
          },
          runAt,
        },
        {
          tenantId: 'tenant-1',
          channel: 'NOTIFY_EVENT',
          template: 'appointment.requested',
          eventType: 'appointment.requested',
          dedupeKey: 'notify:apt-1:appointment.created:log-1',
          payload: {
            branchId: 'br-1',
            appointmentId: 'apt-1',
            statusLogId: 'log-1',
            eventType: 'appointment.requested',
          },
          runAt,
        },
      ],
      skipDuplicates: true,
    });
  });

  it('enqueues a WHATSAPP job via the NotificationOutbox port method', async () => {
    const createMany = vi.fn().mockResolvedValue({ count: 1 });
    const tx = { notificationJob: { createMany } } as unknown as Tx;

    await outbox.enqueue(tx, {
      tenantId: 'tenant-1',
      channel: 'WHATSAPP',
      template: 'booking_confirmed',
      payload: { appointmentId: 'apt-1' },
      dedupeKey: 'wa:apt-1:confirmed',
    });

    expect(createMany).toHaveBeenCalledWith({
      data: [
        {
          tenantId: 'tenant-1',
          channel: 'WHATSAPP',
          template: 'booking_confirmed',
          eventType: 'booking_confirmed',
          payload: { appointmentId: 'apt-1' },
          dedupeKey: 'wa:apt-1:confirmed',
        },
      ],
      skipDuplicates: true,
    });
  });
});
