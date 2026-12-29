import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { validateEnv, type Env } from '../config/env.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { AwsKeyManager, LocalKeyManager } from '../crypto/key-manager.js';
import { DbService } from '../database/db.service.js';
import { WhatsappClient } from '../modules/whatsapp/whatsapp.client.js';
import { runWhatsappWorkerTick } from '../modules/whatsapp/whatsapp.service.js';

/** Run periodically using the restricted runtime role, checking consent before every send. */
const env = validateEnv(process.env);
const db = new DbService(env.APP_DATABASE_URL);
const keys = env.KMS_PROVIDER === 'aws'
  ? new AwsKeyManager(env.KMS_KEY_ID!, env.AWS_REGION!, env.KMS_ENDPOINT || undefined)
  : new LocalKeyManager(env.ENCRYPTION_LOCAL_KEYS!);
const crypto = new CryptoService(db, keys);
const config = { get: (k: keyof Env) => env[k] } as unknown as ConfigService<Env, true>;
const client = new WhatsappClient(config);

try {
  const result = await runWhatsappWorkerTick(db, crypto, client, new Date(), config);
  console.log(
    `WhatsApp outbox: ${result.sent} sent, ${result.skippedNoConsent} skipped (no consent), `
      + `${result.failed} failed, ${result.dead} dead.`,
  );
} finally {
  await db.onModuleDestroy();
}
