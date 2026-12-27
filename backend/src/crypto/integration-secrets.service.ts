import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { DbService, type TenantScope } from '../database/db.service.js';
import { CryptoService } from './crypto.service.js';

/** Integration secrets that have no table of their own, such as a webhook app secret. */
@Injectable()
export class IntegrationSecretsService {
  constructor(
    private readonly db: DbService,
    private readonly crypto: CryptoService,
  ) {}

  async put(scope: TenantScope, provider: string, name: string, secret: string): Promise<void> {
    const { tenantId } = scope;
    const cipher = await this.crypto.forTenant(scope);
    await this.db.tenant(scope, async (tx) => {
      await tx.integrationSecret.deleteMany({ where: { tenantId, provider, name } });
      const id = randomUUID();
      await tx.integrationSecret.create({
        data: { id, tenantId, provider, name, valueEncrypted: cipher.encrypt('integration_secrets.value_encrypted', id, secret) },
      });
    });
  }

  async get(scope: TenantScope, provider: string, name: string): Promise<string | null> {
    const cipher = await this.crypto.forTenant(scope);
    const row = await this.db.tenant(scope, (tx) => tx.integrationSecret.findFirst({ where: { tenantId: scope.tenantId, provider, name } }));
    return row && cipher.decrypt('integration_secrets.value_encrypted', row.id, row.valueEncrypted);
  }

  async remove(scope: TenantScope, provider: string, name: string): Promise<void> {
    await this.db.tenant(scope, (tx) => tx.integrationSecret.deleteMany({ where: { tenantId: scope.tenantId, provider, name } }));
  }
}
