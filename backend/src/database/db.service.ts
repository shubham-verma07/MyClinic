import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '../generated/prisma/client.js';

export const DATABASE_URL = Symbol('DATABASE_URL');

export type Tx = Prisma.TransactionClient;
type Scope = 'tenant' | 'platform' | 'user' | 'auth';

/** The only way to a tenant scope: both IDs come from the access guard, never from input. */
export interface TenantScope {
  tenantId: string;
  userId: string;
}

/**
 * Sole gateway to the database. The Prisma client is private on purpose: every
 * query must run in a transaction that has declared its RLS scope. A query with
 * no scope would see no rows (see the row_level_security migration).
 */
@Injectable()
export class DbService implements OnModuleDestroy {
  private readonly prisma: PrismaClient;

  constructor(@Inject(DATABASE_URL) url: string) {
    this.prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url, max: 15 }) });
  }

  /** Rows of one clinic. */
  tenant<T>(scope: TenantScope, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.run('tenant', scope.tenantId, scope.userId, fn);
  }

  /** Clinic registry across tenants. Call only behind @SuperAdminOnly(). */
  platform<T>(userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.run('platform', '', userId, fn);
  }

  /** The signed-in user's own identity and clinic list. */
  user<T>(userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.run('user', '', userId, fn);
  }

  /** Credentials, sessions and one-time tokens. Used by the auth and identity modules only. */
  auth<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.run('auth', '', '', fn);
  }

  /**
   * Runs `fn` in auth scope inside an open transaction, then restores the caller's
   * scope. Lets an invitation create identity and membership atomically.
   */
  async withAuthScope<T>(tx: Tx, fn: () => Promise<T>): Promise<T> {
    const [{ scope }] = await tx.$queryRaw<{ scope: string }[]>`SELECT app.scope() AS scope`;
    await tx.$executeRaw`SELECT set_config('app.scope', 'auth', true)`;
    // On error the whole transaction rolls back, taking the local setting with it.
    const result = await fn();
    await tx.$executeRaw`SELECT set_config('app.scope', ${scope}, true)`;
    return result;
  }

  async ping(): Promise<void> {
    await this.prisma.$queryRaw`SELECT 1`;
  }

  async onModuleDestroy(): Promise<void> {
    await this.prisma.$disconnect();
  }

  private run<T>(scope: Scope, tenantId: string, userId: string, fn: (tx: Tx) => Promise<T>) {
    return this.prisma.$transaction(
      async (tx) => {
        // is_local = true: settings vanish at commit, so pooled connections cannot leak them.
        await tx.$executeRaw`
          SELECT set_config('app.scope', ${scope}, true),
                 set_config('app.tenant_id', ${tenantId}, true),
                 set_config('app.user_id', ${userId}, true)`;
        return fn(tx);
      },
      { maxWait: 5_000, timeout: 10_000 },
    );
  }
}
