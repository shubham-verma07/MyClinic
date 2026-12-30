import { DbService } from '../database/db.service.js';
import { runContractWorkerTick } from '../modules/contracts/contract-worker.js';

/** Run periodically. Marks reporting expiry statuses and renewal reminders only; NEVER auto-suspends. */
if (!process.env.APP_DATABASE_URL) throw new Error('APP_DATABASE_URL is required');
const db = new DbService(process.env.APP_DATABASE_URL);
try {
  const result = await runContractWorkerTick(db);
  console.log(
    `Contracts expiring soon: ${result.markedExpiringSoon}, expired: ${result.markedExpired}. `
      + `Reminders logged: ${result.remindersLogged}. `
      + `Quotations expired: ${result.expiredQuotations}. `
      + `Licenses expiring soon: ${result.licensesMarkedExpiringSoon}, expired: ${result.licensesMarkedExpired}.`,
  );
} finally {
  await db.onModuleDestroy();
}
