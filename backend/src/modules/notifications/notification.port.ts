import type { Tx } from '../../database/db.service.js';

/**
 * Phase 2 boundary: transactional outbox. Enqueue inside the business transaction; a
 * separate worker claims `notification_jobs` rows and calls a channel adapter.
 * `dedupeKey` is unique per clinic, which makes enqueueing idempotent.
 *
 * The worker spans clinics, so it needs its own narrow RLS scope in a new migration.
 */
export const NOTIFICATION_OUTBOX = Symbol('NOTIFICATION_OUTBOX');

export interface NotificationOutbox {
  enqueue(tx: Tx, job: {
    tenantId: string;
    channel: 'WHATSAPP';
    template: string;
    payload: Record<string, string>;
    dedupeKey: string;
    runAt?: Date;
  }): Promise<void>;
}
