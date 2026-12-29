import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { DbService, type TenantScope } from '../database/db.service.js';
import { Prisma } from '../generated/prisma/client.js';
import type { DataKeyPurpose } from '../generated/prisma/enums.js';
import { KEY_MANAGER, type KeyManager } from './key-manager.js';
import { ENCRYPTED_COLUMNS, TenantCipher } from './tenant-cipher.js';

const CACHE_MS = 5 * 60_000;
const MAX_CACHED = 2_000;
const BATCH = 200;

const contextOf = (tenantId: string, purpose: DataKeyPurpose, version: number) => ({
  app: 'clinic', tenant: tenantId, purpose, version: String(version),
});

/** Envelope encryption: the master key wraps one set of data keys per clinic. */
@Injectable()
export class CryptoService {
  private readonly unwrapped = new Map<string, { key: Buffer; expiresAt: number }>();

  constructor(
    private readonly db: DbService,
    @Inject(KEY_MANAGER) private readonly keys: KeyManager,
  ) {}

  /**
   * Call before opening the business transaction: this may wait for the key service, and new
   * keys have to be committed before anything is encrypted with them.
   */
  async forTenant(scope: TenantScope): Promise<TenantCipher> {
    let rows = await this.load(scope);
    const missing = (['ENCRYPTION', 'LOOKUP'] as const).filter((p) => !rows.some((r) => r.purpose === p && r.isActive));
    if (missing.length > 0) {
      for (const purpose of missing) await this.add(scope, purpose, 1);
      rows = await this.load(scope);
    }
    const data = new Map<number, Buffer>();
    for (const r of rows.filter((k) => k.purpose === 'ENCRYPTION')) data.set(r.version, await this.unwrap(r));
    const active = rows.find((r) => r.purpose === 'ENCRYPTION' && r.isActive)!;
    const lookup = rows.find((r) => r.purpose === 'LOOKUP' && r.isActive)!;
    return new TenantCipher(scope.tenantId, data, active.version, await this.unwrap(lookup));
  }

  /** New data key for one clinic. Old versions stay readable until `reencrypt` has replaced them. */
  async rotateDataKey(scope: TenantScope): Promise<number> {
    const version = (await this.forTenant(scope)).activeVersion + 1;
    await this.add(scope, 'ENCRYPTION', version);
    return version;
  }

  /** Rewrites values that still use an older data key. Safe to repeat and to interrupt. */
  async reencrypt(scope: TenantScope): Promise<number> {
    const cipher = await this.forTenant(scope);
    let changed = 0;
    for (const name of ENCRYPTED_COLUMNS) {
      // Identifiers come from the constant list above, never from input.
      const [table, column] = name.split('.').map((part) => Prisma.raw(part));
      let last = '00000000-0000-0000-0000-000000000000';
      for (;;) {
        const rows = await this.db.tenant(scope, async (tx) => {
          const batch = await tx.$queryRaw<{ id: string; value: Uint8Array }[]>`
            SELECT id, ${column} AS value FROM ${table}
            WHERE tenant_id = ${scope.tenantId}::uuid AND ${column} IS NOT NULL AND id > ${last}::uuid
            ORDER BY id LIMIT ${BATCH} FOR UPDATE`;
          for (const { id, value } of batch) {
            if (TenantCipher.versionOf(value) === cipher.activeVersion) continue;
            const next = cipher.encrypt(name, id, cipher.decrypt(name, id, value));
            await tx.$executeRaw`UPDATE ${table} SET ${column} = ${next} WHERE id = ${id}::uuid AND tenant_id = ${scope.tenantId}::uuid`;
            if (name === 'google_calendar_accounts.refresh_token_encrypted' || name === 'google_calendar_accounts.access_token_encrypted') {
              await tx.$executeRaw`UPDATE google_calendar_accounts SET encryption_key_version = ${cipher.activeVersion} WHERE id = ${id}::uuid AND tenant_id = ${scope.tenantId}::uuid`;
            } else if (
              name === 'whatsapp_accounts.access_token_encrypted'
              || name === 'whatsapp_accounts.app_secret_encrypted'
              || name === 'whatsapp_accounts.webhook_secret_encrypted'
            ) {
              await tx.$executeRaw`UPDATE whatsapp_accounts SET encryption_key_version = ${cipher.activeVersion} WHERE id = ${id}::uuid AND tenant_id = ${scope.tenantId}::uuid`;
            } else if (name === 'notification_provider_accounts.credentials_encrypted') {
              await tx.$executeRaw`UPDATE notification_provider_accounts SET encryption_key_version = ${cipher.activeVersion} WHERE id = ${id}::uuid AND tenant_id = ${scope.tenantId}::uuid`;
            }
            changed += 1;
          }
          return batch;
        });
        if (rows.length < BATCH) break;
        last = rows[rows.length - 1].id;
      }
    }
    return changed;
  }

  /** Wraps the clinic's data keys with the currently configured master key. Data stays as it is. */
  async rewrap(scope: TenantScope): Promise<number> {
    const rows = await this.load(scope);
    for (const row of rows) {
      const context = contextOf(row.tenantId, row.purpose, row.version);
      const { wrapped, kekId } = await this.keys.wrap(await this.unwrap(row), context);
      await this.db.tenant(scope, (tx) => tx.tenantDataKey.update({ where: { id: row.id }, data: { wrappedKey: wrapped, kekId } }));
    }
    return rows.length;
  }

  private load(scope: TenantScope) {
    return this.db.tenant(scope, (tx) => tx.tenantDataKey.findMany({ where: { tenantId: scope.tenantId } }));
  }

  private async add(scope: TenantScope, purpose: DataKeyPurpose, version: number): Promise<void> {
    const { tenantId } = scope;
    const { wrapped, kekId } = await this.keys.wrap(randomBytes(32), contextOf(tenantId, purpose, version));
    await this.db.tenant(scope, async (tx) => {
      // One writer per clinic; whoever comes second finds the version taken and keeps it.
      await tx.$queryRaw`SELECT id FROM clinics WHERE id = ${tenantId}::uuid FOR UPDATE`;
      if (await tx.tenantDataKey.findFirst({ where: { tenantId, purpose, version }, select: { id: true } })) return;
      await tx.tenantDataKey.updateMany({ where: { tenantId, purpose, isActive: true }, data: { isActive: false } });
      await tx.tenantDataKey.create({ data: { tenantId, purpose, version, wrappedKey: wrapped, kekId } });
    });
  }

  private async unwrap(row: { id: string; tenantId: string; purpose: DataKeyPurpose; version: number; wrappedKey: Uint8Array; kekId: string }) {
    const hit = this.unwrapped.get(row.id);
    if (hit && hit.expiresAt > Date.now()) return hit.key;
    const key = await this.keys.unwrap(
      { wrapped: Uint8Array.from(row.wrappedKey), kekId: row.kekId }, contextOf(row.tenantId, row.purpose, row.version),
    );
    if (this.unwrapped.size >= MAX_CACHED) this.unwrapped.clear();
    this.unwrapped.set(row.id, { key, expiresAt: Date.now() + CACHE_MS });
    return key;
  }
}
