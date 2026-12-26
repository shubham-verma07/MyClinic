import { Injectable } from '@nestjs/common';
import type { Actor } from '../../common/access.js';
import type { Tx } from '../../database/db.service.js';
import type { Prisma } from '../../generated/prisma/client.js';

export type AuditAction =
  | 'clinic.created' | 'clinic.updated' | 'clinic.suspended' | 'clinic.reactivated'
  | 'branch.created' | 'branch.updated'
  | 'staff.invited' | 'staff.invitation_renewed' | 'staff.joined' | 'staff.updated'
  | 'staff.disabled' | 'staff.enabled'
  | 'auth.login' | 'auth.login_failed' | 'auth.logout' | 'auth.refresh_reuse_detected'
  | 'auth.password_changed' | 'auth.password_reset_issued' | 'auth.password_reset';

export interface AuditEntry {
  action: AuditAction;
  entityType: 'clinic' | 'branch' | 'membership' | 'user' | 'session';
  entityId: string;
  tenantId?: string;
  metadata?: Prisma.InputJsonObject;
}

@Injectable()
export class AuditService {
  /**
   * Writes inside the caller's transaction, so an action and its audit record commit
   * or roll back together. Put names of changed fields in metadata, never secrets.
   */
  async record(tx: Tx, actor: Actor | null, entry: AuditEntry): Promise<void> {
    // createMany: a plain create() needs SELECT on the new row, which auth scope lacks.
    await tx.auditLog.createMany({
      data: {
        tenantId: entry.tenantId ?? null,
        actorType: !actor ? 'SYSTEM' : actor.isPlatform && !isClinicActor(actor) ? 'PLATFORM' : 'USER',
        actorId: actor?.userId ?? null,
        actorName: actor?.name ?? null,
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId,
        metadata: entry.metadata ?? {},
        ip: actor?.ip ?? null,
        requestId: actor?.requestId ?? null,
      },
    });
  }
}

/** A Super Admin who is also clinic staff acts as staff when working inside that clinic. */
const isClinicActor = (actor: Actor) => 'membershipId' in actor;
