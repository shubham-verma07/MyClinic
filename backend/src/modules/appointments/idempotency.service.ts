import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AppError } from '../../common/errors.js';
import type { Tx } from '../../database/db.service.js';
import { Prisma } from '../../generated/prisma/client.js';

const MAX_IDEMPOTENCY_KEY_LENGTH = 128;
const IDEMPOTENCY_TTL_MS = 24 * 60 * 60_000;

function canonicalize(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'object') {
    if ('toJSON' in value && typeof (value as { toJSON: unknown }).toJSON === 'function') {
      return canonicalize((value as { toJSON: () => unknown }).toJSON());
    }
    if (Array.isArray(value)) {
      return `[${value.map((item) => canonicalize(item)).join(',')}]`;
    }
    const record = value as Record<string, unknown>;
    const entries = Object.keys(record)
      .sort()
      .filter((key) => record[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonicalize(record[key])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** SHA-256 hex digest of a canonicalized JSON representation (sorted keys, ordered arrays). */
export function canonicalRequestHash(body: unknown): string {
  return createHash('sha256').update(canonicalize(body)).digest('hex');
}

@Injectable()
export class IdempotencyService {
  /** Executes `fn` once per `(tenantId, scope, key)` inside `tx`, replaying identical retries for 24h. */
  async run<T>(
    tx: Tx,
    tenantId: string,
    scope: string,
    key: string | undefined,
    requestBody: unknown,
    fn: () => Promise<{ statusCode: number; body: T }>,
  ): Promise<{ statusCode: number; body: T; replayed: boolean }> {
    const trimmedKey = key?.trim();
    if (!trimmedKey) {
      const res = await fn();
      return { ...res, replayed: false };
    }

    if (trimmedKey.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
      throw AppError.badRequest(
        'INVALID_IDEMPOTENCY_KEY',
        `Idempotency key must be ${MAX_IDEMPOTENCY_KEY_LENGTH} characters or fewer.`,
      );
    }

    // Serialize concurrent requests sharing the same key even before a row exists.
    const lockKey = `${tenantId}:${scope}:${trimmedKey}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;

    const requestHash = canonicalRequestHash(requestBody);
    const existing = await tx.idempotencyRecord.findUnique({
      where: {
        tenantId_scope_idempotencyKey: {
          tenantId,
          scope,
          idempotencyKey: trimmedKey,
        },
      },
    });

    const now = new Date();
    if (existing) {
      if (existing.expiresAt <= now) {
        await tx.idempotencyRecord.delete({ where: { id: existing.id } });
      } else {
        if (existing.requestHash !== requestHash) {
          throw AppError.conflict(
            'IDEMPOTENCY_KEY_REUSED',
            'This idempotency key was already used with a different request.',
          );
        }
        return {
          statusCode: existing.statusCode,
          body: existing.responseBody as T,
          replayed: true,
        };
      }
    }

    const res = await fn();
    const parsed = JSON.parse(JSON.stringify(res.body ?? null));
    const responseBody = parsed === null ? Prisma.JsonNull : parsed;
    const expiresAt = new Date(now.getTime() + IDEMPOTENCY_TTL_MS);

    await tx.idempotencyRecord.create({
      data: {
        tenantId,
        scope,
        idempotencyKey: trimmedKey,
        requestHash,
        statusCode: res.statusCode,
        responseBody,
        expiresAt,
      },
    });

    return { ...res, replayed: false };
  }
}
