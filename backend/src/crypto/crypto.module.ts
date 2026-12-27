import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { CryptoService } from './crypto.service.js';
import { IntegrationSecretsService } from './integration-secrets.service.js';
import { createKeyManager, KEY_MANAGER } from './key-manager.js';

@Global()
@Module({
  providers: [
    {
      provide: KEY_MANAGER,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => createKeyManager({
        KMS_PROVIDER: config.get('KMS_PROVIDER', { infer: true }),
        KMS_KEY_ID: config.get('KMS_KEY_ID', { infer: true }),
        AWS_REGION: config.get('AWS_REGION', { infer: true }),
        KMS_ENDPOINT: config.get('KMS_ENDPOINT', { infer: true }),
        ENCRYPTION_LOCAL_KEYS: config.get('ENCRYPTION_LOCAL_KEYS', { infer: true }),
      }),
    },
    CryptoService,
    IntegrationSecretsService,
  ],
  exports: [KEY_MANAGER, CryptoService, IntegrationSecretsService],
})
export class CryptoModule {}
