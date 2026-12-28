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
  | 'auth.password_changed' | 'auth.password_reset_issued' | 'auth.password_reset_requested' | 'auth.password_reset'
  | 'auth.email_verified' | 'auth.mfa_enabled' | 'auth.mfa_disabled' | 'auth.mfa_failed' | 'auth.recovery_code_used'
  | 'auth.session_revoked'
  | 'privacy.notice_published' | 'privacy.retention_changed'
  | 'patient.erasure_requested' | 'patient.erasure_rejected' | 'patient.erased' | 'patient.merged'
  | 'doctor.activated' | 'doctor.deactivated' | 'doctor.photo_changed' | 'doctor.photo_removed'
  | ScheduleAction
  | 'holiday.added' | 'holiday.changed' | 'holiday.removed' | 'scheduling.rules_changed'
  | AppointmentAction;

export type AppointmentAction =
  | 'appointment.created' | 'appointment.approved' | 'appointment.rejected'
  | 'appointment.reschedule_requested' | 'appointment.rescheduled' | 'appointment.reschedule_expired'
  | 'appointment.cancelled' | 'appointment.expired' | 'appointment.completed' | 'appointment.no_show';

/** Also kept, with details, in the schedule history of the doctor. */
export type ScheduleAction =
  | 'schedule.changed' | 'schedule.requested' | 'schedule.approved' | 'schedule.rejected' | 'schedule.cancelled'
  | 'schedule.override_added' | 'schedule.break_added' | 'schedule.break_changed' | 'schedule.break_removed'
  | 'leave.added' | 'leave.requested' | 'leave.changed' | 'leave.approved' | 'leave.rejected' | 'leave.cancelled';

export interface AuditEntry {
  action: AuditAction;
  entityType: 'clinic' | 'branch' | 'membership' | 'user' | 'session' | 'patient' | 'privacy_notice'
    | 'doctor' | 'schedule' | 'leave' | 'holiday' | 'appointment';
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
