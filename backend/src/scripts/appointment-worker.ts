import { DbService } from '../database/db.service.js';
import { runAppointmentWorkerTick } from '../modules/appointments/appointments-worker.js';
import { AuditService } from '../modules/audit/audit.service.js';
import { OutboxService } from '../modules/notifications/outbox.service.js';
import { AvailabilityService } from '../modules/scheduling/availability.service.js';

/** Run periodically. Uses the restricted runtime role, one clinic at a time. */
if (!process.env.APP_DATABASE_URL) throw new Error('APP_DATABASE_URL is required');
const db = new DbService(process.env.APP_DATABASE_URL);
const availability = new AvailabilityService(db, { get: () => 30 } as never);
try {
  const result = await runAppointmentWorkerTick(db, new AuditService(), new OutboxService(), { availability });
  console.log(
    `Expired ${result.expiredApprovals} approvals, ${result.expiredReschedules} reschedules. `
      + `Deleted ${result.deletedHolds} holds, ${result.deletedIdempotency} idempotency records. `
      + `Outbox: ${result.sentEvents} sent, ${result.failedEvents} failed, ${result.deadEvents} dead. `
      + `Waitlist: ${result.expiredWaitlistOffers} expired offers, ${result.expiredWaitlistEntries} expired entries, ${result.reOfferedWaitlist} re-offered. `
      + `No-show reviews flagged: ${result.flaggedNoShows}. `
      + `Feedback: ${result.feedbackSent} sent, ${result.feedbackReminded} reminded, ${result.feedbackSkipped} skipped, ${result.feedbackExpired} expired.`,
  );
} finally {
  await db.onModuleDestroy();
}
