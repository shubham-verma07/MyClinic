import type { AppointmentStatus } from '../../generated/prisma/enums.js';

/**
 * Phase 3 boundary: booking and approval. Tables `appointments` and `patients` exist.
 * Allowed status changes are fixed here so that every entry point (reception desk,
 * WhatsApp, doctor approval) follows the same lifecycle.
 *
 * A booking calls AvailabilityService.assertFree in its own transaction before it writes.
 * The constraint `appointments_no_overlap` is the last line of defence, not the check.
 */
export const APPOINTMENT_TRANSITIONS: Record<AppointmentStatus, readonly AppointmentStatus[]> = {
  REQUESTED: ['CONFIRMED', 'REJECTED', 'CANCELLED'],
  CONFIRMED: ['CANCELLED', 'COMPLETED', 'NO_SHOW'],
  REJECTED: [],
  CANCELLED: [],
  COMPLETED: [],
  NO_SHOW: [],
};
