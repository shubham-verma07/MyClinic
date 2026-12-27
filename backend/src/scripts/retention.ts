import { DbService } from '../database/db.service.js';
import { AuditService } from '../modules/audit/audit.service.js';
import { runRetention } from '../modules/privacy/retention-job.js';

/** Run daily. Uses the restricted role, one clinic at a time. */
if (!process.env.APP_DATABASE_URL) throw new Error('APP_DATABASE_URL is required');
const db = new DbService(process.env.APP_DATABASE_URL);
try {
  const { erased, sessions, tokens } = await runRetention(db, new AuditService());
  console.log(`Erased ${erased} patients. Removed ${sessions} old sessions and ${tokens} old links.`);
} finally {
  await db.onModuleDestroy();
}
