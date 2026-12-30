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
  | 'patient.verified' | 'patient.unverified'
  | 'doctor.activated' | 'doctor.deactivated' | 'doctor.photo_changed' | 'doctor.photo_removed'
  | ScheduleAction
  | 'holiday.added' | 'holiday.changed' | 'holiday.removed' | 'scheduling.rules_changed'
  | AppointmentAction
  | GoogleCalendarAction
  | 'whatsapp.configured' | 'whatsapp.disconnected' | 'whatsapp.openwa_session_started' | 'whatsapp.openwa_logged_out'
  | 'whatsapp.manual_reply_sent' | 'whatsapp.conversation_updated' | 'whatsapp.automation_updated'
  | 'whatsapp.conversation_takeover' | 'whatsapp.conversation_handback' | 'whatsapp.conversation_assigned'
  | 'whatsapp.conversation_note_added' | 'whatsapp.conversation_resumed'
  | 'billing.plan_created' | 'billing.plan_updated' | 'billing.subscription_updated'
  | NotificationAction;

export type GoogleCalendarAction =
  | 'google_calendar.connected' | 'google_calendar.reconnected' | 'google_calendar.disconnected'
  | 'google_calendar.calendar_selected' | 'google_calendar.settings_updated'
  | 'google_calendar.auth_expired' | 'google_calendar.revoked'
  | 'google_calendar.conflict_detected' | 'google_calendar.conflict_resolved' | 'google_calendar.conflict_dismissed';

export type NotificationAction =
  | 'notification_template.created' | 'notification_template.updated'
  | 'notification_template.activated' | 'notification_template.deactivated'
  | 'notification_rule.created' | 'notification_rule.updated'
  | 'notification_rule.enabled' | 'notification_rule.disabled'
  | 'notification_provider.configured' | 'notification_provider.disabled'
  | 'notification_delivery.retried'
  | 'notification_escalation.resolved'
  | 'notification_preferences.updated';

export type AppointmentAction =
  | 'appointment.created' | 'appointment.approved' | 'appointment.rejected'
  | 'appointment.reschedule_requested' | 'appointment.rescheduled' | 'appointment.reschedule_expired'
  | 'appointment.cancelled' | 'appointment.expired' | 'appointment.completed' | 'appointment.no_show'
  | 'appointment.patient_reassigned'
  | 'waitlist.created' | 'waitlist.updated' | 'waitlist.cancelled' | 'waitlist.paused' | 'waitlist.resumed'
  | 'waitlist.offer_sent' | 'waitlist.offer_accepted' | 'waitlist.offer_declined' | 'waitlist.offer_expired'
  | 'appointment.walk_in_created' | 'appointment.checked_in' | 'appointment.checked_out'
  | 'queue.called' | 'queue.recalled' | 'queue.consultation_started' | 'queue.completed'
  | 'queue.skipped' | 'queue.cancelled' | 'queue.no_show'
  | 'queue.returned_to_waiting' | 'queue.priority_changed' | 'queue.reordered'
  | 'queue.tracking_link_issued' | 'queue.config_updated' | 'queue.session_updated'
  | 'queue.display_token_created' | 'queue.display_token_revoked'
  | 'no_show.flagged' | 'no_show.confirmed' | 'no_show.excused' | 'no_show.late_arrival'
  | 'substitution.requested' | 'substitution.accepted' | 'substitution.rejected' | 'substitution.applied'
  | 'feedback.requested' | 'feedback.submitted' | 'feedback.followed_up'
  | 'patient.preferences_updated'
  | 'appointment.rebooked';

/** Also kept, with details, in the schedule history of the doctor. */
export type ScheduleAction =
  | 'schedule.changed' | 'schedule.requested' | 'schedule.approved' | 'schedule.rejected' | 'schedule.cancelled'
  | 'schedule.override_added' | 'schedule.break_added' | 'schedule.break_changed' | 'schedule.break_removed'
  | 'leave.added' | 'leave.requested' | 'leave.changed' | 'leave.approved' | 'leave.rejected' | 'leave.cancelled';

export interface AuditEntry {
  action: AuditAction;
  entityType: 'clinic' | 'branch' | 'membership' | 'user' | 'session' | 'patient' | 'privacy_notice'
    | 'doctor' | 'schedule' | 'leave' | 'holiday' | 'appointment'
    | 'google_calendar_account' | 'calendar_conflict'
    | 'whatsapp_account' | 'whatsapp_conversation' | 'subscription_plan' | 'subscription'
    | 'notification_template' | 'notification_rule' | 'notification_provider' | 'notification_delivery' | 'notification_preference'
    | 'waiting_list_entry' | 'waiting_list_offer' | 'patient_check_in' | 'queue_entry' | 'no_show_review'
    | 'queue_config' | 'queue_session' | 'queue_display_token'
    | 'doctor_substitution_request' | 'patient_feedback' | 'patient_preference' | 'rebooking_event';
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
