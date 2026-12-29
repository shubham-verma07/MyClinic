import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AppError } from '../../common/errors.js';
import { CryptoService } from '../../crypto/crypto.service.js';
import { DbService } from '../../database/db.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { AppointmentsService } from '../appointments/appointments.service.js';
import { isConsented } from '../privacy/consent.js';
import { AvailabilityService } from '../scheduling/availability.service.js';
import { addDays, localDay } from '../scheduling/time.js';
import { classifyInboundCommand, phoneLast4 } from './whatsapp.security.js';

const CONVERSATION_TTL_MS = 15 * 60_000;
const MAX_DATES = 7;
const MAX_SLOTS = 10;
const SEARCH_DAYS = 13;

type ConversationState =
  | 'IDLE'
  | 'SELECT_BRANCH'
  | 'SELECT_DOCTOR'
  | 'SELECT_DATE'
  | 'SELECT_SLOT'
  | 'ENTER_NAME'
  | 'CONFIRM';

interface ConversationOption {
  id: string;
  label: string;
  extra?: string;
}

interface ConversationData {
  branchId?: string;
  branchName?: string;
  doctorId?: string;
  doctorName?: string;
  date?: string;
  startsAt?: string;
  endsAt?: string;
  slotLabel?: string;
  patientName?: string;
  options?: ConversationOption[];
}

export interface BookingReply {
  reply: string;
  patientId: string | null;
  appointmentId?: string;
  summary: string;
}

function formatDateLabel(isoDate: string): string {
  const d = new Date(`${isoDate}T12:00:00Z`);
  return new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(d);
}

function formatTimeLabel(isoInstant: string, timezone: string): string {
  return new Intl.DateTimeFormat('en-IN', { timeStyle: 'short', timeZone: timezone }).format(new Date(isoInstant));
}

function pickOption(input: string, options: ConversationOption[]): ConversationOption | null {
  const trimmed = input.trim();
  if (/^\d+$/.test(trimmed)) {
    const idx = Number(trimmed) - 1;
    if (idx >= 0 && idx < options.length) return options[idx];
  }
  const lower = trimmed.toLowerCase();
  return options.find((o) => o.label.toLowerCase() === lower || o.label.toLowerCase().includes(lower)) ?? null;
}

function normalizePatientName(input: string): string | null {
  const name = input.replace(/\s+/g, ' ').trim();
  if (name.length < 2 || name.length > 120) return null;
  if (/^[\d\s+()-]+$/.test(name)) return null;
  return name;
}

/**
 * Database-backed WhatsApp self-service appointment booking state machine.
 * Strictly reuses `AvailabilityService` and `AppointmentsService.createExternalBooking`
 * (zero parallel appointment logic or bypass of approval/conflict/consent rules).
 */
@Injectable()
export class WhatsappBookingService {
  constructor(
    private readonly db: DbService,
    private readonly crypto: CryptoService,
    private readonly availability: AvailabilityService,
    private readonly appointments: AppointmentsService,
  ) {}

  async handleInboundMessage(params: {
    tenantId: string;
    accountId: string | null;
    fromPhone: string;
    phoneIndex: string;
    text: string | null;
    now?: Date;
  }): Promise<BookingReply | null> {
    const now = params.now ?? new Date();
    const rawText = (params.text ?? '').trim();
    const command = classifyInboundCommand(rawText);
    const scope = { tenantId: params.tenantId, userId: '' };

    const context = await this.db.tenant(scope, async (tx) => {
      const clinic = await tx.clinic.findUnique({
        where: { id: params.tenantId },
        select: { name: true, timezone: true },
      });
      const conversation = await tx.whatsappConversation.findUnique({
        where: { tenantId_phoneIndex: { tenantId: params.tenantId, phoneIndex: params.phoneIndex } },
      });
      const matchingPatients = await tx.patient.findMany({
        where: {
          tenantId: params.tenantId,
          phoneIndex: params.phoneIndex,
          erasedAt: null,
          isActive: true,
          mergedIntoId: null,
        },
        orderBy: { createdAt: 'desc' },
        select: { id: true, fullName: true },
      });
      return {
        clinicName: clinic?.name ?? 'DocDin Clinic',
        timezone: clinic?.timezone ?? 'Asia/Kolkata',
        conversation,
        patient: matchingPatients[0] ?? null,
      };
    });

    const saveConversation = async (state: ConversationState, data: ConversationData, patientId: string | null) => {
      const expiresAt = new Date(now.getTime() + CONVERSATION_TTL_MS);
      await this.db.tenant(scope, (tx) =>
        tx.whatsappConversation.upsert({
          where: { tenantId_phoneIndex: { tenantId: params.tenantId, phoneIndex: params.phoneIndex } },
          create: {
            tenantId: params.tenantId,
            accountId: params.accountId,
            patientId,
            phoneIndex: params.phoneIndex,
            phoneLast4: phoneLast4(params.fromPhone),
            state,
            data: data as unknown as Prisma.InputJsonObject,
            expiresAt,
          },
          update: {
            accountId: params.accountId,
            patientId,
            state,
            data: data as unknown as Prisma.InputJsonObject,
            expiresAt,
          },
        }),
      );
    };

    const menuText = (prefix?: string) =>
      `${prefix ? `${prefix}\n\n` : ''}Welcome to ${context.clinicName}! How can we help?\n`
      + '1. Book Appointment\n'
      + '2. My Appointments (STATUS)\n'
      + '3. Stop Messages (STOP)\n\n'
      + 'Reply with a number or keyword.';

    // Explicit opt-in clears suppression and grants APPOINTMENT_MESSAGES consent.
    if (command === 'START') {
      const patientId = context.patient?.id ?? null;
      await this.db.tenant(scope, async (tx) => {
        await tx.notificationSuppression.deleteMany({
          where: { tenantId: params.tenantId, channel: 'WHATSAPP', addressIndex: params.phoneIndex },
        });
        if (patientId) {
          const notice = await tx.privacyNotice.findFirst({
            where: { tenantId: params.tenantId },
            orderBy: { createdAt: 'desc' },
            select: { id: true },
          });
          await tx.consentRecord.create({
            data: {
              tenantId: params.tenantId,
              patientId,
              purpose: 'APPOINTMENT_MESSAGES',
              action: 'GRANTED',
              noticeId: notice?.id ?? null,
              method: 'WHATSAPP',
              givenBy: 'PATIENT',
            },
          });
        }
      });
      await saveConversation('IDLE', {}, patientId);
      return {
        reply: menuText('You are opted back in to WhatsApp appointment messages.'),
        patientId,
        summary: 'Opted back in (START)',
      };
    }

    const wasExpired = Boolean(
      context.conversation && context.conversation.state !== 'IDLE' && context.conversation.expiresAt <= now,
    );
    const activeState: ConversationState = (!context.conversation || wasExpired)
      ? 'IDLE'
      : (context.conversation.state as ConversationState);
    const data: ConversationData = (!context.conversation || wasExpired)
      ? {}
      : ((context.conversation.data && typeof context.conversation.data === 'object'
        ? context.conversation.data
        : {}) as ConversationData);

    // Handle STATUS lookup anytime (consent-gated when patient exists).
    if (command === 'STATUS' || (activeState === 'IDLE' && rawText === '2')) {
      if (!context.patient) {
        return {
          reply: `We could not find any appointments linked to this number at ${context.clinicName}. Reply 1 or BOOK to request a new appointment.`,
          patientId: null,
          summary: 'STATUS lookup (no patient)',
        };
      }
      const allowed = await this.db.tenant(scope, (tx) =>
        isConsented(tx, params.tenantId, context.patient!.id, 'APPOINTMENT_MESSAGES'),
      );
      if (!allowed) {
        return {
          reply: `Appointment messages are currently paused for your number. Reply START to opt back in, or call ${context.clinicName}.`,
          patientId: context.patient.id,
          summary: 'STATUS skipped (no consent)',
        };
      }
      const upcoming = await this.db.tenant(scope, (tx) =>
        tx.appointment.findMany({
          where: {
            tenantId: params.tenantId,
            patientId: context.patient!.id,
            startsAt: { gte: now },
            status: { in: ['PENDING_APPROVAL', 'CONFIRMED', 'RESCHEDULE_REQUESTED'] },
          },
          orderBy: { startsAt: 'asc' },
          take: 3,
          select: {
            appointmentNumber: true,
            startsAt: true,
            status: true,
            doctorProfile: { select: { membership: { select: { displayName: true } } } },
          },
        }),
      );
      if (upcoming.length === 0) {
        return {
          reply: `You have no upcoming appointments at ${context.clinicName}. Reply 1 or BOOK to schedule one.`,
          patientId: context.patient.id,
          summary: 'STATUS lookup (empty)',
        };
      }
      const lines = upcoming.map((a) => {
        const when = new Intl.DateTimeFormat('en-IN', {
          dateStyle: 'medium',
          timeStyle: 'short',
          timeZone: context.timezone,
        }).format(a.startsAt);
        const label = a.status === 'PENDING_APPROVAL' ? 'Pending approval' : a.status === 'CONFIRMED' ? 'Confirmed' : 'Reschedule requested';
        return `• ${a.appointmentNumber} — ${when} with ${a.doctorProfile.membership.displayName} (${label})`;
      });
      return {
        reply: `Upcoming appointments at ${context.clinicName}:\n${lines.join('\n')}\n\nReply BOOK to schedule another or STOP to opt out.`,
        patientId: context.patient.id,
        summary: 'STATUS lookup',
      };
    }

    // Cancel / reset current booking flow anytime.
    if (
      activeState !== 'IDLE'
      && (rawText === '0' || /^(cancel|reset|exit|quit|restart)$/i.test(rawText) || (activeState === 'CONFIRM' && rawText === '2'))
    ) {
      await saveConversation('IDLE', {}, context.patient?.id ?? null);
      return {
        reply: menuText('Booking request cleared.'),
        patientId: context.patient?.id ?? null,
        summary: 'Booking flow cancelled',
      };
    }

    // Handle IDLE menu or explicit BOOK trigger.
    if (command === 'BOOK' || (activeState === 'IDLE' && rawText === '1')) {
      return this.startBooking(params.tenantId, context.clinicName, context.patient?.id ?? null, saveConversation);
    }

    if (activeState === 'IDLE') {
      if (rawText === '3') {
        return {
          reply: 'To opt out of appointment messages, please reply STOP.',
          patientId: context.patient?.id ?? null,
          summary: 'Menu opt-out hint',
        };
      }
      if (command === 'CANCEL') {
        return {
          reply: `To cancel an existing appointment at ${context.clinicName}, please call our reception desk or reply STATUS to review your booking reference.`,
          patientId: context.patient?.id ?? null,
          summary: 'Cancel info reply',
        };
      }
      const prefix = wasExpired ? 'Your previous booking session expired. Let us start fresh.' : undefined;
      await saveConversation('IDLE', {}, context.patient?.id ?? null);
      return {
        reply: menuText(prefix),
        patientId: context.patient?.id ?? null,
        summary: command === 'HELP' ? 'Welcome menu (HELP)' : 'Welcome menu (fallback)',
      };
    }

    // --- State: SELECT_BRANCH ---
    if (activeState === 'SELECT_BRANCH') {
      const picked = pickOption(rawText, data.options ?? []);
      if (!picked) {
        const list = (data.options ?? []).map((o, i) => `${i + 1}. ${o.label}`).join('\n');
        return {
          reply: `Please reply with a valid branch number:\n${list}\n\nReply 0 to cancel.`,
          patientId: context.patient?.id ?? null,
          summary: 'Invalid branch selection',
        };
      }
      return this.promptDoctors(params.tenantId, picked.id, picked.label, context.patient?.id ?? null, saveConversation);
    }

    // --- State: SELECT_DOCTOR ---
    if (activeState === 'SELECT_DOCTOR') {
      const picked = pickOption(rawText, data.options ?? []);
      if (!picked || !data.branchId) {
        const list = (data.options ?? []).map((o, i) => `${i + 1}. ${o.label}`).join('\n');
        return {
          reply: `Please reply with a valid doctor number:\n${list}\n\nReply 0 to cancel.`,
          patientId: context.patient?.id ?? null,
          summary: 'Invalid doctor selection',
        };
      }
      return this.promptDates(
        params.tenantId,
        data.branchId,
        data.branchName ?? 'Clinic',
        picked.id,
        picked.label,
        context.timezone,
        context.patient?.id ?? null,
        now,
        saveConversation,
      );
    }

    // --- State: SELECT_DATE ---
    if (activeState === 'SELECT_DATE') {
      const picked = pickOption(rawText, data.options ?? []);
      if (!picked || !data.branchId || !data.doctorId) {
        const list = (data.options ?? []).map((o, i) => `${i + 1}. ${o.label}`).join('\n');
        return {
          reply: `Please reply with a valid date number:\n${list}\n\nReply 0 to cancel.`,
          patientId: context.patient?.id ?? null,
          summary: 'Invalid date selection',
        };
      }
      return this.promptSlots(
        params.tenantId,
        data.branchId,
        data.branchName ?? 'Clinic',
        data.doctorId,
        data.doctorName ?? 'Doctor',
        picked.id,
        context.timezone,
        context.patient?.id ?? null,
        saveConversation,
      );
    }

    // --- State: SELECT_SLOT ---
    if (activeState === 'SELECT_SLOT') {
      const picked = pickOption(rawText, data.options ?? []);
      if (!picked || !data.branchId || !data.doctorId || !data.date) {
        const list = (data.options ?? []).map((o, i) => `${i + 1}. ${o.label}`).join('\n');
        return {
          reply: `Please reply with a valid time slot number:\n${list}\n\nReply 0 to cancel.`,
          patientId: context.patient?.id ?? null,
          summary: 'Invalid slot selection',
        };
      }
      const nextData: ConversationData = {
        branchId: data.branchId,
        branchName: data.branchName,
        doctorId: data.doctorId,
        doctorName: data.doctorName,
        date: data.date,
        startsAt: picked.id,
        endsAt: picked.extra,
        slotLabel: picked.label,
        patientName: context.patient?.fullName,
      };
      if (context.patient) {
        await saveConversation('CONFIRM', nextData, context.patient.id);
        return {
          reply: this.confirmPrompt(nextData, context.timezone),
          patientId: context.patient.id,
          summary: 'Confirm booking summary',
        };
      }
      await saveConversation('ENTER_NAME', nextData, null);
      return {
        reply: `Selected ${picked.label} on ${formatDateLabel(data.date)} with ${data.doctorName}.\n\nPlease enter the patient's full name (or reply 0 to cancel).`,
        patientId: null,
        summary: 'Prompt patient name',
      };
    }

    // --- State: ENTER_NAME ---
    if (activeState === 'ENTER_NAME') {
      const name = normalizePatientName(rawText);
      if (!name) {
        return {
          reply: 'Please enter a valid full name (at least 2 characters, letters only), or reply 0 to cancel.',
          patientId: null,
          summary: 'Invalid patient name',
        };
      }
      const nextData: ConversationData = { ...data, patientName: name };
      await saveConversation('CONFIRM', nextData, context.patient?.id ?? null);
      return {
        reply: this.confirmPrompt(nextData, context.timezone),
        patientId: context.patient?.id ?? null,
        summary: 'Confirm booking summary',
      };
    }

    // --- State: CONFIRM ---
    if (activeState === 'CONFIRM') {
      if (!/^(confirm|yes|y|ok|1)$/i.test(rawText)) {
        return {
          reply: 'Reply CONFIRM (or 1) to submit this appointment request, or CANCEL (or 2) to start over.',
          patientId: context.patient?.id ?? null,
          summary: 'Awaiting booking confirmation',
        };
      }
      if (!data.branchId || !data.doctorId || !data.startsAt || !data.patientName) {
        await saveConversation('IDLE', {}, context.patient?.id ?? null);
        return {
          reply: menuText('Your booking details were incomplete. Please start again.'),
          patientId: context.patient?.id ?? null,
          summary: 'Incomplete confirmation reset',
        };
      }

      const cipher = await this.crypto.forTenant(scope);
      const patientId = await this.db.tenant(scope, async (tx) => {
        let resolvedPatientId = context.patient?.id ?? null;
        if (!resolvedPatientId) {
          const existing = await tx.patient.findFirst({
            where: {
              tenantId: params.tenantId,
              phoneIndex: params.phoneIndex,
              erasedAt: null,
              isActive: true,
              mergedIntoId: null,
            },
            orderBy: { createdAt: 'desc' },
            select: { id: true },
          });
          if (existing) {
            resolvedPatientId = existing.id;
          } else {
            const newId = randomUUID();
            await tx.patient.create({
              data: {
                id: newId,
                tenantId: params.tenantId,
                fullName: data.patientName!,
                phoneEncrypted: cipher.encrypt('patients.phone_encrypted', newId, params.fromPhone),
                phoneIndex: params.phoneIndex,
                isActive: true,
              },
            });
            await tx.patientAccessLog.create({
              data: {
                tenantId: params.tenantId,
                patientId: newId,
                membershipId: null,
                action: 'CREATE',
              },
            });
            resolvedPatientId = newId;
          }
        }
        // Clear suppression & record explicit APPOINTMENT_MESSAGES consent from booking confirmation.
        await tx.notificationSuppression.deleteMany({
          where: { tenantId: params.tenantId, channel: 'WHATSAPP', addressIndex: params.phoneIndex },
        });
        const consented = await isConsented(tx, params.tenantId, resolvedPatientId, 'APPOINTMENT_MESSAGES');
        if (!consented) {
          const notice = await tx.privacyNotice.findFirst({
            where: { tenantId: params.tenantId },
            orderBy: { createdAt: 'desc' },
            select: { id: true },
          });
          await tx.consentRecord.create({
            data: {
              tenantId: params.tenantId,
              patientId: resolvedPatientId,
              purpose: 'APPOINTMENT_MESSAGES',
              action: 'GRANTED',
              noticeId: notice?.id ?? null,
              method: 'WHATSAPP',
              givenBy: 'PATIENT',
            },
          });
        }
        return resolvedPatientId;
      });

      const idempotencyKey = `wa-book:${context.conversation?.id ?? params.phoneIndex}:${data.startsAt}`;
      try {
        const booked = await this.appointments.createExternalBooking(params.tenantId, {
          branchId: data.branchId,
          doctorId: data.doctorId,
          patientId,
          startsAt: new Date(data.startsAt),
          source: 'WHATSAPP',
          idempotencyKey,
        });
        await saveConversation('IDLE', {}, patientId);
        const timeLabel = formatTimeLabel(String(booked.startsAt), booked.timezone);
        const dateLabel = formatDateLabel(localDay(new Date(booked.startsAt), booked.timezone));
        const statusLine = booked.status === 'CONFIRMED'
          ? 'Your appointment is *CONFIRMED*!'
          : 'Your appointment request has been sent and is *pending doctor approval*. We will notify you here once it is decided.';
        return {
          reply: `${statusLine}\n\n`
            + `Ref: ${booked.appointmentNumber}\n`
            + `Doctor: ${booked.doctorName}\n`
            + `Branch: ${booked.branchName}\n`
            + `When: ${dateLabel} at ${timeLabel}\n\n`
            + 'Reply STATUS anytime to check your bookings or STOP to opt out.',
          patientId,
          appointmentId: booked.id,
          summary: `Booked ${booked.appointmentNumber} (${booked.status})`,
        };
      } catch (err) {
        if (err instanceof AppError && (err.code === 'SLOT_TAKEN' || err.code === 'CALENDAR_UNAVAILABLE')) {
          return this.promptSlots(
            params.tenantId,
            data.branchId,
            data.branchName ?? 'Clinic',
            data.doctorId,
            data.doctorName ?? 'Doctor',
            data.date ?? localDay(now, context.timezone),
            context.timezone,
            patientId,
            saveConversation,
            err.code === 'SLOT_TAKEN'
              ? 'Sorry, that slot was just taken. Please pick another time:'
              : 'Online booking is temporarily paused for this doctor. Please choose another date or call reception.',
          );
        }
        throw err;
      }
    }

    await saveConversation('IDLE', {}, context.patient?.id ?? null);
    return { reply: menuText(), patientId: context.patient?.id ?? null, summary: 'Welcome menu' };
  }

  private confirmPrompt(data: ConversationData, timezone: string): string {
    const dateLabel = data.date ? formatDateLabel(data.date) : '';
    const timeLabel = data.startsAt ? formatTimeLabel(data.startsAt, timezone) : (data.slotLabel ?? '');
    return 'Please confirm your appointment request:\n\n'
      + `Patient: ${data.patientName}\n`
      + `Doctor: ${data.doctorName}\n`
      + `Branch: ${data.branchName}\n`
      + `When: ${dateLabel} at ${timeLabel}\n\n`
      + 'By confirming, you agree to receive WhatsApp messages about this appointment. Reply STOP anytime to opt out.\n\n'
      + '1. CONFIRM\n'
      + '2. CANCEL';
  }

  private async startBooking(
    tenantId: string,
    clinicName: string,
    patientId: string | null,
    saveConversation: (s: ConversationState, d: ConversationData, p: string | null) => Promise<void>,
  ): Promise<BookingReply> {
    const branches = await this.db.tenant({ tenantId, userId: '' }, (tx) =>
      tx.branch.findMany({
        where: { tenantId, isActive: true },
        orderBy: { name: 'asc' },
        select: { id: true, name: true },
      }),
    );
    if (branches.length === 0) {
      return {
        reply: `${clinicName} has no active branches open for booking right now. Please call reception.`,
        patientId,
        summary: 'No active branches',
      };
    }
    if (branches.length === 1) {
      return this.promptDoctors(tenantId, branches[0].id, branches[0].name, patientId, saveConversation);
    }
    const options = branches.slice(0, 10).map((b) => ({ id: b.id, label: b.name }));
    await saveConversation('SELECT_BRANCH', { options }, patientId);
    const list = options.map((o, i) => `${i + 1}. ${o.label}`).join('\n');
    return {
      reply: `Choose a branch at ${clinicName}:\n${list}\n\nReply with the number (or 0 to cancel).`,
      patientId,
      summary: 'Select branch',
    };
  }

  private async promptDoctors(
    tenantId: string,
    branchId: string,
    branchName: string,
    patientId: string | null,
    saveConversation: (s: ConversationState, d: ConversationData, p: string | null) => Promise<void>,
  ): Promise<BookingReply> {
    const doctors = await this.db.tenant({ tenantId, userId: '' }, (tx) =>
      tx.doctorProfile.findMany({
        where: {
          tenantId,
          isActive: true,
          membership: {
            status: 'ACTIVE',
            OR: [{ branches: { none: {} } }, { branches: { some: { branchId } } }],
          },
        },
        orderBy: { membership: { displayName: 'asc' } },
        select: { id: true, specialization: true, membership: { select: { displayName: true } } },
      }),
    );
    if (doctors.length === 0) {
      await saveConversation('IDLE', {}, patientId);
      return {
        reply: `No doctors are currently accepting bookings at ${branchName}. Please call reception.`,
        patientId,
        summary: 'No active doctors',
      };
    }
    const options = doctors.slice(0, 10).map((d) => ({
      id: d.id,
      label: d.specialization ? `${d.membership.displayName} (${d.specialization})` : d.membership.displayName,
    }));
    await saveConversation('SELECT_DOCTOR', { branchId, branchName, options }, patientId);
    const list = options.map((o, i) => `${i + 1}. ${o.label}`).join('\n');
    return {
      reply: `Choose a doctor at ${branchName}:\n${list}\n\nReply with the number (or 0 to cancel).`,
      patientId,
      summary: 'Select doctor',
    };
  }

  private async promptDates(
    tenantId: string,
    branchId: string,
    branchName: string,
    doctorId: string,
    doctorName: string,
    timezone: string,
    patientId: string | null,
    now: Date,
    saveConversation: (s: ConversationState, d: ConversationData, p: string | null) => Promise<void>,
  ): Promise<BookingReply> {
    const from = localDay(now, timezone);
    const to = addDays(from, SEARCH_DAYS);
    const availabilityResult = await this.db.tenant({ tenantId, userId: '' }, (tx) =>
      this.availability.find(tx, tenantId, doctorId, { from, to, branchIds: [branchId] }),
    );
    const openDays = availabilityResult.days.filter((d) => d.slots.length > 0).slice(0, MAX_DATES);
    if (openDays.length === 0) {
      await saveConversation('IDLE', {}, patientId);
      return {
        reply: `${doctorName} has no open slots in the next two weeks at ${branchName}. Please try another doctor or call reception.`,
        patientId,
        summary: 'No available dates',
      };
    }
    const options = openDays.map((d) => ({
      id: d.date,
      label: `${formatDateLabel(d.date)} (${d.slots.length} free)`,
    }));
    await saveConversation('SELECT_DATE', { branchId, branchName, doctorId, doctorName, options }, patientId);
    const list = options.map((o, i) => `${i + 1}. ${o.label}`).join('\n');
    return {
      reply: `Available dates for ${doctorName} at ${branchName}:\n${list}\n\nReply with the date number (or 0 to cancel).`,
      patientId,
      summary: 'Select date',
    };
  }

  private async promptSlots(
    tenantId: string,
    branchId: string,
    branchName: string,
    doctorId: string,
    doctorName: string,
    date: string,
    timezone: string,
    patientId: string | null,
    saveConversation: (s: ConversationState, d: ConversationData, p: string | null) => Promise<void>,
    heading?: string,
  ): Promise<BookingReply> {
    const availabilityResult = await this.db.tenant({ tenantId, userId: '' }, (tx) =>
      this.availability.find(tx, tenantId, doctorId, { from: date, to: date, branchIds: [branchId] }),
    );
    const day = availabilityResult.days[0];
    if (!day || day.slots.length === 0) {
      await saveConversation('IDLE', {}, patientId);
      return {
        reply: `No free slots remain on ${formatDateLabel(date)} for ${doctorName}. Reply BOOK to choose another date.`,
        patientId,
        summary: 'No available slots',
      };
    }
    const options = day.slots.slice(0, MAX_SLOTS).map((s) => {
      const startsAt = new Date(s.startsAt).toISOString();
      const endsAt = new Date(s.endsAt).toISOString();
      return { id: startsAt, extra: endsAt, label: formatTimeLabel(startsAt, timezone) };
    });
    await saveConversation('SELECT_SLOT', { branchId, branchName, doctorId, doctorName, date, options }, patientId);
    const list = options.map((o, i) => `${i + 1}. ${o.label}`).join('\n');
    return {
      reply: `${heading ?? `Available times on ${formatDateLabel(date)} with ${doctorName}:`}\n${list}\n\nReply with the slot number (or 0 to cancel).`,
      patientId,
      summary: 'Select slot',
    };
  }
}
