import type { AppointmentStatus } from '../../generated/prisma/enums.js';

/**
 * Phase 2 boundary: booking and approval. Tables `appointments` and `patients` exist.
 * Allowed status changes are fixed here so that every entry point (reception desk,
 * WhatsApp, doctor approval) follows the same lifecycle.
 *
 * Before booking goes live, add an exclusion constraint against overlapping confirmed
 * appointments for one doctor; an application-level check alone would race.
 */
export const APPOINTMENT_TRANSITIONS: Record<AppointmentStatus, readonly AppointmentStatus[]> = {
  REQUESTED: ['CONFIRMED', 'REJECTED', 'CANCELLED'],
  CONFIRMED: ['CANCELLED', 'COMPLETED', 'NO_SHOW'],
  REJECTED: [],
  CANCELLED: [],
  COMPLETED: [],
  NO_SHOW: [],
};
