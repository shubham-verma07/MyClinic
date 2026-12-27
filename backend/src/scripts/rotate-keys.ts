import { CryptoService } from '../crypto/crypto.service.js';
import { createKeyManager } from '../crypto/key-manager.js';
import { DbService } from '../database/db.service.js';
import { rewrapMfaSecrets } from '../modules/auth/mfa.service.js';
import { validateEnv } from '../config/env.js';

/**
 * rotate-keys.js data    new data key per clinic, then re-encrypts every value
 * rotate-keys.js master  wraps all keys with the master key that is configured now
 * Both can be repeated after an interruption. The API may keep running.
 */
const mode = process.argv[2];
if (mode !== 'data' && mode !== 'master') throw new Error('Usage: rotate-keys.js data|master');
const env = validateEnv(process.env);
const db = new DbService(env.APP_DATABASE_URL);
const keys = createKeyManager(env);
const crypto = new CryptoService(db, keys);
try {
  const clinics = await db.platform('', (tx) => tx.clinic.findMany({ select: { id: true }, orderBy: { id: 'asc' } }));
  let count = 0;
  for (const { id: tenantId } of clinics) {
    const scope = { tenantId, userId: '' };
    if (mode === 'data') {
      await crypto.rotateDataKey(scope);
      count += await crypto.reencrypt(scope);
    } else {
      count += await crypto.rewrap(scope);
    }
  }
  if (mode === 'master') count += await rewrapMfaSecrets(db, keys);
  console.log(`${clinics.length} clinics done, ${count} ${mode === 'data' ? 'values re-encrypted' : 'keys wrapped again'}.`);
} finally {
  await db.onModuleDestroy();
}
