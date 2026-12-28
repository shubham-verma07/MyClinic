import { Injectable } from '@nestjs/common';
import type { ClinicContext } from '../../common/access.js';
import type { Tx } from '../../database/db.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { AuditService, type ScheduleAction } from '../audit/audit.service.js';
import type { VisibleDoctor } from './visibility.js';

/** Writes every change twice: a line in the clinic's activity, and the full result in the doctor's schedule history. */
@Injectable()
export class ScheduleHistory {
  constructor(private readonly audit: AuditService) {}

  async record(tx: Tx, ctx: ClinicContext, doctor: VisibleDoctor, action: ScheduleAction, entityId: string, snapshot: object): Promise<void> {
    await tx.scheduleChange.create({
      data: {
        tenantId: ctx.tenantId, doctorProfileId: doctor.id, action, entityId, actorId: ctx.membershipId, actorName: ctx.name,
        // Dates become text here, as in a response
        snapshot: JSON.parse(JSON.stringify(snapshot)) as Prisma.InputJsonObject,
      },
    });
    await this.audit.record(tx, ctx, {
      action, entityType: action.startsWith('leave') ? 'leave' : 'schedule', entityId, tenantId: ctx.tenantId,
      metadata: { name: doctor.membership.displayName },
    });
  }
}
