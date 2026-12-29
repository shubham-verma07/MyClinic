import { Injectable, Logger } from '@nestjs/common';
import { AppError } from '../../common/errors.js';
import { CryptoService } from '../../crypto/crypto.service.js';
import { DbService } from '../../database/db.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { AppointmentsLifecycleService } from '../appointments/appointments-lifecycle.service.js';
import { AppointmentsService } from '../appointments/appointments.service.js';
import { isConsented } from '../privacy/consent.js';
import { PatientsService } from '../privacy/patients.service.js';
import { AvailabilityService } from '../scheduling/availability.service.js';
import { addDays, localDay } from '../scheduling/time.js';
import {
  buildLanguagePrompt,
  buildListPrompt,
  buildMainMenu,
  COPY,
  formatWhatsappDate,
  formatWhatsappDateTime,
  formatWhatsappTime,
  normalizeLang,
  statusLabel,
  type PollOptionSpec,
  type PollPromptSpec,
  type WhatsappLang,
} from './whatsapp-copy.js';
import { classifyInboundCommand, normalizeWhatsappPhone, phoneLast4 } from './whatsapp.security.js';

const CONVERSATION_TTL_MS = 15 * 60_000;
const MAX_DATES = 7;
const MAX_SLOTS = 10;
const SEARCH_DAYS = 13;

export type ConversationState =
  | 'IDLE'
  | 'SELECT_LANGUAGE'
  | 'MENU'
  | 'SELECT_BRANCH'
  | 'SELECT_DOCTOR'
  | 'SELECT_DATE'
  | 'SELECT_SLOT'
  | 'ENTER_NAME'
  | 'CONFIRM'
  | 'SELECT_APPOINTMENT'
  | 'APPOINTMENT_ACTIONS'
  | 'RESCHEDULE_DATE'
  | 'RESCHEDULE_SLOT'
  | 'RESCHEDULE_CONFIRM'
  | 'CANCEL_CONFIRM';

interface ActivePollRecord {
  messageId: string;
  state: ConversationState;
  options: PollOptionSpec[];
  consumed?: boolean;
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
  selectedAppointmentId?: string;
  selectedAppointmentNumber?: string;
  selectedAppointmentStatus?: string;
  selectedAppointmentStartsAt?: string;
  intent?: 'VIEW' | 'RESCHEDULE' | 'CANCEL';
  options?: PollOptionSpec[];
  activePoll?: ActivePollRecord;
  consumedPollIds?: string[];
}

const MAX_CONSUMED_POLL_IDS = 12;

function rememberConsumedPollId(existing: string[] | undefined, pollMessageId: string): string[] {
  const next = [...(existing ?? []).filter((id) => id !== pollMessageId), pollMessageId];
  return next.slice(-MAX_CONSUMED_POLL_IDS);
}

export interface BookingReply {
  reply: string;
  poll?: PollPromptSpec;
  pollState?: ConversationState;
  patientId: string | null;
  appointmentId?: string;
  summary: string;
  language: WhatsappLang;
}

function pickOptionFromText(input: string, options: PollOptionSpec[]): PollOptionSpec | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  // Support direct machine-readable IDs (used internally by poll.vote resolution)
  const byId = options.find((o) => o.id === trimmed);
  if (byId) return byId;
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
 * Database-backed bilingual (English / Hindi) WhatsApp self-service appointment state machine.
 * Reuses `AvailabilityService`, `AppointmentsService.createExternalBooking`,
 * `AppointmentsLifecycleService.rescheduleExternalBooking`, and `cancelExternalBooking`
 * (zero parallel appointment logic or bypass of approval/conflict/consent rules).
 */
@Injectable()
export class WhatsappBookingService {
  private readonly logger = new Logger(WhatsappBookingService.name);

  constructor(
    private readonly db: DbService,
    private readonly crypto: CryptoService,
    private readonly availability: AvailabilityService,
    private readonly appointments: AppointmentsService,
    private readonly lifecycle: AppointmentsLifecycleService,
    private readonly patients: PatientsService,
  ) {}

  /** Records the live OpenWA pollMessageId & machine-readable option mapping for duplicate/stale vote checks. */
  async saveActivePoll(params: {
    tenantId: string;
    phoneIndex: string;
    pollMessageId: string;
    state: ConversationState;
    options: PollOptionSpec[];
  }): Promise<void> {
    const scope = { tenantId: params.tenantId, userId: '' };
    await this.db.tenant(scope, async (tx) => {
      const conv = await tx.whatsappConversation.findUnique({
        where: { tenantId_phoneIndex: { tenantId: params.tenantId, phoneIndex: params.phoneIndex } },
        select: { id: true, data: true },
      });
      if (!conv) return;
      const existingData = (conv.data && typeof conv.data === 'object' ? conv.data : {}) as ConversationData;
      const nextData: ConversationData = {
        ...existingData,
        activePoll: {
          messageId: params.pollMessageId,
          state: params.state,
          options: params.options,
          consumed: false,
        },
      };
      await tx.whatsappConversation.update({
        where: { id: conv.id },
        data: { data: nextData as unknown as Prisma.InputJsonObject },
      });
    });
  }

  /**
   * Handles a native OpenWA `poll.vote` event using stored machine-readable option IDs.
   * Ignores duplicate votes for already-consumed poll messages and gracefully refreshes stale polls.
   */
  async handlePollVote(params: {
    tenantId: string;
    accountId: string | null;
    fromPhone: string;
    phoneIndex: string;
    pollMessageId: string;
    selectedOptions: string[];
    now?: Date;
  }): Promise<BookingReply | null> {
    const now = params.now ?? new Date();
    const scope = { tenantId: params.tenantId, userId: '' };
    const pickedLabel = params.selectedOptions[0]?.trim();
    if (!pickedLabel) return null;

    const outcome = await this.db.tenant(scope, async (tx) => {
      const conv = await tx.whatsappConversation.findUnique({
        where: { tenantId_phoneIndex: { tenantId: params.tenantId, phoneIndex: params.phoneIndex } },
      });
      const clinic = await tx.clinic.findUnique({
        where: { id: params.tenantId },
        select: { name: true },
      });
      const account = await tx.whatsappAccount.findFirst({
        where: { tenantId: params.tenantId },
        orderBy: { createdAt: 'asc' },
        select: { defaultLanguage: true },
      });
      const lang: WhatsappLang = normalizeLang(conv?.language) ?? normalizeLang(account?.defaultLanguage) ?? 'en';
      if (!conv) {
        return { kind: 'stale' as const, clinicName: clinic?.name ?? 'DocDin Clinic', lang, patientId: null as string | null };
      }
      const data = (conv.data && typeof conv.data === 'object' ? conv.data : {}) as ConversationData;
      const activePoll = data.activePoll;
      if (
        (data.consumedPollIds ?? []).includes(params.pollMessageId)
        || (activePoll?.messageId === params.pollMessageId && activePoll.consumed)
      ) {
        return { kind: 'duplicate' as const, lang, patientId: conv.patientId };
      }
      if (!activePoll || activePoll.messageId !== params.pollMessageId) {
        return { kind: 'stale' as const, clinicName: clinic?.name ?? 'DocDin Clinic', lang, patientId: conv.patientId };
      }
      const matched = activePoll.options.find((o) => o.label === pickedLabel)
        ?? activePoll.options.find((o) => o.label.toLowerCase() === pickedLabel.toLowerCase());
      if (!matched) {
        return { kind: 'stale' as const, clinicName: clinic?.name ?? 'DocDin Clinic', lang, patientId: conv.patientId };
      }
      // Atomically mark poll consumed & remember ID so even after advancing polls, duplicate clicks are ignored.
      const updatedData: ConversationData = {
        ...data,
        activePoll: { ...activePoll, consumed: true },
        consumedPollIds: rememberConsumedPollId(data.consumedPollIds, params.pollMessageId),
      };
      await tx.whatsappConversation.update({
        where: { id: conv.id },
        data: { data: updatedData as unknown as Prisma.InputJsonObject },
      });
      return { kind: 'matched' as const, optionId: matched.id, lang, patientId: conv.patientId };
    });

    if (outcome.kind === 'duplicate') {
      return null;
    }
    if (outcome.kind === 'stale') {
      const menu = buildMainMenu(outcome.clinicName, outcome.lang, COPY.stalePoll(outcome.lang));
      return {
        reply: menu.text,
        poll: menu.poll,
        pollState: 'MENU',
        patientId: outcome.patientId,
        summary: 'Stale poll refreshed',
        language: outcome.lang,
      };
    }

    return this.handleInboundMessage({
      tenantId: params.tenantId,
      accountId: params.accountId,
      fromPhone: params.fromPhone,
      phoneIndex: params.phoneIndex,
      text: outcome.optionId,
      selectedOptionId: outcome.optionId,
      now,
    });
  }

  async handleInboundMessage(params: {
    tenantId: string;
    accountId: string | null;
    fromPhone: string;
    phoneIndex: string;
    text: string | null;
    selectedOptionId?: string;
    now?: Date;
  }): Promise<BookingReply | null> {
    const now = params.now ?? new Date();
    const rawText = (params.text ?? '').trim();
    const optionId = params.selectedOptionId?.trim() || (rawText.includes(':') ? rawText : undefined);
    const command = optionId ? 'UNKNOWN' : classifyInboundCommand(rawText);
    const scope = { tenantId: params.tenantId, userId: '' };

    const context = await this.db.tenant(scope, async (tx) => {
      const [clinic, account, conversation, matchingPatients] = await Promise.all([
        tx.clinic.findUnique({
          where: { id: params.tenantId },
          select: { name: true, timezone: true },
        }),
        tx.whatsappAccount.findFirst({
          where: { tenantId: params.tenantId },
          orderBy: { createdAt: 'asc' },
          select: { defaultLanguage: true, interactiveBookingEnabled: true },
        }),
        tx.whatsappConversation.findUnique({
          where: { tenantId_phoneIndex: { tenantId: params.tenantId, phoneIndex: params.phoneIndex } },
        }),
        tx.patient.findMany({
          where: {
            tenantId: params.tenantId,
            phoneIndex: params.phoneIndex,
            erasedAt: null,
            isActive: true,
            mergedIntoId: null,
          },
          orderBy: { createdAt: 'desc' },
          select: { id: true, fullName: true, preferredLanguage: true },
        }),
      ]);
      return {
        clinicName: clinic?.name ?? 'DocDin Clinic',
        timezone: clinic?.timezone ?? 'Asia/Kolkata',
        defaultLanguage: normalizeLang(account?.defaultLanguage) ?? 'en',
        interactiveBookingEnabled: account?.interactiveBookingEnabled ?? true,
        conversation,
        patient: matchingPatients[0] ?? null,
      };
    });

    const explicitLang = normalizeLang(context.conversation?.language)
      ?? normalizeLang(context.patient?.preferredLanguage)
      ?? null;
    let lang: WhatsappLang = explicitLang ?? context.defaultLanguage;

    const persistLanguage = async (nextLang: WhatsappLang, patientId: string | null) => {
      lang = nextLang;
      await this.db.tenant(scope, async (tx) => {
        if (patientId) {
          await tx.patient.update({
            where: { id: patientId },
            data: { preferredLanguage: nextLang },
          });
          const pref = await tx.notificationPreference.findFirst({
            where: { tenantId: params.tenantId, subjectType: 'PATIENT', patientId },
            select: { id: true },
          });
          if (pref) {
            await tx.notificationPreference.update({
              where: { id: pref.id },
              data: { locale: nextLang },
            });
          } else {
            await tx.notificationPreference.create({
              data: {
                tenantId: params.tenantId,
                subjectType: 'PATIENT',
                patientId,
                locale: nextLang,
              },
            });
          }
        }
        await tx.whatsappConversation.upsert({
          where: { tenantId_phoneIndex: { tenantId: params.tenantId, phoneIndex: params.phoneIndex } },
          create: {
            tenantId: params.tenantId,
            accountId: params.accountId,
            patientId,
            phoneIndex: params.phoneIndex,
            phoneLast4: phoneLast4(params.fromPhone),
            state: 'MENU',
            language: nextLang,
            data: {},
            expiresAt: new Date(now.getTime() + CONVERSATION_TTL_MS),
          },
          update: {
            accountId: params.accountId,
            patientId,
            language: nextLang,
          },
        });
      });
    };

    const saveConversation = async (
      state: ConversationState,
      data: ConversationData,
      patientId: string | null,
      opts?: { language?: WhatsappLang | null; status?: 'OPEN' | 'HANDED_OVER'; automationPaused?: boolean },
    ) => {
      const expiresAt = new Date(now.getTime() + CONVERSATION_TTL_MS);
      const nextLanguage = opts?.language === undefined ? explicitLang : opts.language;
      await this.db.tenant(scope, async (tx) => {
        const current = await tx.whatsappConversation.findUnique({
          where: { tenantId_phoneIndex: { tenantId: params.tenantId, phoneIndex: params.phoneIndex } },
          select: { data: true },
        });
        const currentData = (current?.data && typeof current.data === 'object' ? current.data : {}) as ConversationData;
        const mergedData: ConversationData = {
          ...data,
          ...(currentData.consumedPollIds?.length ? { consumedPollIds: currentData.consumedPollIds } : {}),
        };
        await tx.whatsappConversation.upsert({
          where: { tenantId_phoneIndex: { tenantId: params.tenantId, phoneIndex: params.phoneIndex } },
          create: {
            tenantId: params.tenantId,
            accountId: params.accountId,
            patientId,
            phoneIndex: params.phoneIndex,
            phoneLast4: phoneLast4(params.fromPhone),
            state,
            language: nextLanguage,
            status: opts?.status ?? 'OPEN',
            automationPaused: opts?.automationPaused ?? false,
            data: mergedData as unknown as Prisma.InputJsonObject,
            expiresAt,
          },
          update: {
            accountId: params.accountId,
            patientId,
            state,
            ...(opts?.language !== undefined ? { language: opts.language } : {}),
            ...(opts?.status !== undefined ? { status: opts.status } : {}),
            ...(opts?.automationPaused !== undefined ? { automationPaused: opts.automationPaused } : {}),
            data: mergedData as unknown as Prisma.InputJsonObject,
            expiresAt,
          },
        });
      });
    };

    const showMainMenu = async (prefix?: string, targetLang: WhatsappLang = lang): Promise<BookingReply> => {
      const menu = buildMainMenu(context.clinicName, targetLang, prefix);
      await saveConversation('MENU', { options: menu.poll.options }, context.patient?.id ?? null, { language: targetLang });
      return {
        reply: menu.text,
        poll: context.interactiveBookingEnabled ? menu.poll : undefined,
        pollState: 'MENU',
        patientId: context.patient?.id ?? null,
        summary: 'Welcome menu',
        language: targetLang,
      };
    };

    const showLanguagePrompt = async (prefix?: string): Promise<BookingReply> => {
      const prompt = buildLanguagePrompt(context.clinicName, prefix);
      await saveConversation('SELECT_LANGUAGE', { options: prompt.poll.options }, context.patient?.id ?? null);
      return {
        reply: prompt.text,
        poll: context.interactiveBookingEnabled ? prompt.poll : undefined,
        pollState: 'SELECT_LANGUAGE',
        patientId: context.patient?.id ?? null,
        summary: 'Language selection',
        language: lang,
      };
    };

    // Explicit opt-in clears suppression and grants APPOINTMENT_MESSAGES consent
    // only when the clinic has a published privacy notice (consent_granted_needs_notice CHECK).
    if (command === 'START') {
      const patientId = context.patient?.id ?? null;
      let missingNotice = false;
      await this.db.tenant(scope, async (tx) => {
        await tx.notificationSuppression.deleteMany({
          where: { tenantId: params.tenantId, channel: 'WHATSAPP', addressIndex: params.phoneIndex },
        });
        if (patientId) {
          const notice = await tx.privacyNotice.findFirst({
            where: { tenantId: params.tenantId },
            orderBy: [{ createdAt: 'desc' }, { version: 'desc' }],
            select: { id: true },
          });
          if (notice) {
            await tx.consentRecord.create({
              data: {
                tenantId: params.tenantId,
                patientId,
                purpose: 'APPOINTMENT_MESSAGES',
                action: 'GRANTED',
                noticeId: notice.id,
                method: 'WHATSAPP',
                givenBy: 'PATIENT',
              },
            });
          } else {
            missingNotice = true;
            this.logger.warn(`Tenant ${params.tenantId} has no published privacy notice; skipping GRANTED consent record on START.`);
          }
        }
      });
      const prefix = missingNotice ? COPY.optInPendingNotice(lang) : COPY.optInOk(lang);
      const reply = explicitLang ? await showMainMenu(prefix, lang) : await showLanguagePrompt(prefix);
      return {
        ...reply,
        summary: missingNotice ? 'Opt-in pending privacy notice (START)' : 'Opted back in (START)',
      };
    }

    // Explicit language switch anytime.
    if (command === 'LANGUAGE' || optionId === 'menu:language') {
      return showLanguagePrompt();
    }

    const wasExpired = Boolean(
      context.conversation
      && context.conversation.state !== 'IDLE'
      && context.conversation.state !== 'SELECT_LANGUAGE'
      && context.conversation.state !== 'MENU'
      && context.conversation.expiresAt <= now,
    );
    const activeState: ConversationState = (!context.conversation || wasExpired)
      ? 'IDLE'
      : (context.conversation.state as ConversationState);
    const data: ConversationData = (!context.conversation || wasExpired)
      ? {}
      : ((context.conversation.data && typeof context.conversation.data === 'object'
        ? context.conversation.data
        : {}) as ConversationData);

    // --- State: SELECT_LANGUAGE ---
    if (activeState === 'SELECT_LANGUAGE' || optionId === 'lang:en' || optionId === 'lang:hi') {
      let pickedLang: WhatsappLang | null = null;
      if (optionId === 'lang:en' || /^(1|en|eng|english)$/i.test(rawText)) pickedLang = 'en';
      else if (optionId === 'lang:hi' || /^(2|hi|hin|hindi|हिंदी|हिन्दी)$/i.test(rawText)) pickedLang = 'hi';

      if (!pickedLang) {
        return showLanguagePrompt();
      }
      await persistLanguage(pickedLang, context.patient?.id ?? null);
      return showMainMenu(COPY.languageSaved(pickedLang), pickedLang);
    }

    // Direct booking command (keeps text-only booking fast and backward-compatible).
    if (command === 'BOOK' || optionId === 'menu:book') {
      if (context.conversation?.automationPaused) {
        await saveConversation('IDLE', {}, context.patient?.id ?? null, { status: 'OPEN', automationPaused: false });
      }
      return this.startBooking(params.tenantId, context.clinicName, context.patient?.id ?? null, lang, context.interactiveBookingEnabled, saveConversation);
    }

    // Upcoming appointments / STATUS lookup.
    if (command === 'STATUS' || optionId === 'menu:appointments') {
      return this.handleMyAppointments(params.tenantId, context.clinicName, context.timezone, context.patient?.id ?? null, lang, context.interactiveBookingEnabled, now, 'VIEW', saveConversation);
    }

    if (optionId === 'menu:reschedule') {
      return this.handleMyAppointments(params.tenantId, context.clinicName, context.timezone, context.patient?.id ?? null, lang, context.interactiveBookingEnabled, now, 'RESCHEDULE', saveConversation);
    }

    if (optionId === 'menu:cancel' || (command === 'CANCEL' && activeState === 'IDLE')) {
      return this.handleMyAppointments(params.tenantId, context.clinicName, context.timezone, context.patient?.id ?? null, lang, context.interactiveBookingEnabled, now, 'CANCEL', saveConversation);
    }

    if (optionId === 'menu:reception') {
      return this.handoverToReception(params.tenantId, context.clinicName, context.patient?.id ?? null, lang, saveConversation);
    }

    // Cancel / reset current booking flow anytime.
    if (
      activeState !== 'IDLE'
      && activeState !== 'MENU'
      && (rawText === '0' || optionId === 'confirm:cancel' || optionId === 'appt_action:back' || optionId === 'resched:back' || optionId === 'cancel:back' || /^(cancel|reset|exit|quit|restart|रद्द)$/i.test(rawText))
    ) {
      return showMainMenu(COPY.flowCancelled(lang), lang);
    }

    if (optionId === 'confirm:change') {
      return this.startBooking(params.tenantId, context.clinicName, context.patient?.id ?? null, lang, context.interactiveBookingEnabled, saveConversation);
    }

    // --- State: IDLE ---
    if (activeState === 'IDLE') {
      const prefix = wasExpired ? COPY.sessionExpired(lang) : undefined;
      if (!explicitLang) {
        return showLanguagePrompt(prefix);
      }
      return showMainMenu(prefix, lang);
    }

    // --- State: MENU ---
    if (activeState === 'MENU') {
      if (rawText === '1') return this.startBooking(params.tenantId, context.clinicName, context.patient?.id ?? null, lang, context.interactiveBookingEnabled, saveConversation);
      if (rawText === '2') return this.handleMyAppointments(params.tenantId, context.clinicName, context.timezone, context.patient?.id ?? null, lang, context.interactiveBookingEnabled, now, 'VIEW', saveConversation);
      if (rawText === '3') return this.handleMyAppointments(params.tenantId, context.clinicName, context.timezone, context.patient?.id ?? null, lang, context.interactiveBookingEnabled, now, 'RESCHEDULE', saveConversation);
      if (rawText === '4') return this.handleMyAppointments(params.tenantId, context.clinicName, context.timezone, context.patient?.id ?? null, lang, context.interactiveBookingEnabled, now, 'CANCEL', saveConversation);
      if (rawText === '5') return this.handoverToReception(params.tenantId, context.clinicName, context.patient?.id ?? null, lang, saveConversation);
      if (rawText === '6') return showLanguagePrompt();
      return showMainMenu(undefined, lang);
    }

    // --- State: SELECT_BRANCH ---
    if (activeState === 'SELECT_BRANCH') {
      const picked = pickOptionFromText(optionId ?? rawText, data.options ?? []);
      if (!picked) {
        const list = (data.options ?? []).map((o, i) => `${i + 1}. ${o.label}`).join('\n');
        return { reply: COPY.invalidChoice(lang, list), patientId: context.patient?.id ?? null, summary: 'Invalid branch selection', language: lang };
      }
      const branchId = picked.id.replace(/^branch:/, '');
      return this.promptDoctors(params.tenantId, branchId, picked.label, context.patient?.id ?? null, lang, context.interactiveBookingEnabled, saveConversation);
    }

    // --- State: SELECT_DOCTOR ---
    if (activeState === 'SELECT_DOCTOR') {
      const picked = pickOptionFromText(optionId ?? rawText, data.options ?? []);
      if (!picked || !data.branchId) {
        const list = (data.options ?? []).map((o, i) => `${i + 1}. ${o.label}`).join('\n');
        return { reply: COPY.invalidChoice(lang, list), patientId: context.patient?.id ?? null, summary: 'Invalid doctor selection', language: lang };
      }
      const doctorId = picked.id.replace(/^doctor:/, '');
      return this.promptDates(
        params.tenantId,
        data.branchId,
        data.branchName ?? 'Clinic',
        doctorId,
        picked.label,
        context.timezone,
        context.patient?.id ?? null,
        lang,
        context.interactiveBookingEnabled,
        now,
        'SELECT_DATE',
        data,
        saveConversation,
      );
    }

    // --- State: SELECT_DATE ---
    if (activeState === 'SELECT_DATE') {
      const picked = pickOptionFromText(optionId ?? rawText, data.options ?? []);
      if (!picked || !data.branchId || !data.doctorId) {
        const list = (data.options ?? []).map((o, i) => `${i + 1}. ${o.label}`).join('\n');
        return { reply: COPY.invalidChoice(lang, list), patientId: context.patient?.id ?? null, summary: 'Invalid date selection', language: lang };
      }
      const dateStr = picked.id.replace(/^date:/, '');
      return this.promptSlots(
        params.tenantId,
        data.branchId,
        data.branchName ?? 'Clinic',
        data.doctorId,
        data.doctorName ?? 'Doctor',
        dateStr,
        context.timezone,
        context.patient?.id ?? null,
        lang,
        context.interactiveBookingEnabled,
        'SELECT_SLOT',
        data,
        saveConversation,
      );
    }

    // --- State: SELECT_SLOT ---
    if (activeState === 'SELECT_SLOT') {
      const picked = pickOptionFromText(optionId ?? rawText, data.options ?? []);
      if (!picked || !data.branchId || !data.doctorId || !data.date) {
        const list = (data.options ?? []).map((o, i) => `${i + 1}. ${o.label}`).join('\n');
        return { reply: COPY.invalidChoice(lang, list), patientId: context.patient?.id ?? null, summary: 'Invalid slot selection', language: lang };
      }
      const startsAt = picked.id.replace(/^slot:/, '');
      const nextData: ConversationData = {
        branchId: data.branchId,
        branchName: data.branchName,
        doctorId: data.doctorId,
        doctorName: data.doctorName,
        date: data.date,
        startsAt,
        endsAt: picked.extra,
        slotLabel: picked.label,
        patientName: context.patient?.fullName,
      };
      if (context.patient) {
        const prompt = this.confirmPrompt(nextData, context.timezone, lang);
        await saveConversation('CONFIRM', { ...nextData, options: prompt.poll.options }, context.patient.id);
        return {
          reply: prompt.text,
          poll: context.interactiveBookingEnabled ? prompt.poll : undefined,
          pollState: 'CONFIRM',
          patientId: context.patient.id,
          summary: 'Confirm booking summary',
          language: lang,
        };
      }
      await saveConversation('ENTER_NAME', nextData, null);
      return {
        reply: COPY.askName(lang, picked.label, formatWhatsappDate(data.date, lang), data.doctorName ?? ''),
        patientId: null,
        summary: 'Prompt patient name',
        language: lang,
      };
    }

    // --- State: ENTER_NAME ---
    if (activeState === 'ENTER_NAME') {
      const name = normalizePatientName(rawText);
      if (!name) {
        return { reply: COPY.invalidName(lang), patientId: null, summary: 'Invalid patient name', language: lang };
      }
      const nextData: ConversationData = { ...data, patientName: name };
      const prompt = this.confirmPrompt(nextData, context.timezone, lang);
      await saveConversation('CONFIRM', { ...nextData, options: prompt.poll.options }, context.patient?.id ?? null);
      return {
        reply: prompt.text,
        poll: context.interactiveBookingEnabled ? prompt.poll : undefined,
        pollState: 'CONFIRM',
        patientId: context.patient?.id ?? null,
        summary: 'Confirm booking summary',
        language: lang,
      };
    }

    // --- State: CONFIRM ---
    if (activeState === 'CONFIRM') {
      if (rawText === '2' && !optionId) {
        return this.startBooking(params.tenantId, context.clinicName, context.patient?.id ?? null, lang, context.interactiveBookingEnabled, saveConversation);
      }
      if (rawText === '3' && !optionId) {
        return showMainMenu(COPY.flowCancelled(lang), lang);
      }
      if (!(optionId === 'confirm:yes' || /^(confirm|yes|y|ok|1|हाँ|कन्फर्म)$/i.test(rawText))) {
        const prompt = this.confirmPrompt(data, context.timezone, lang);
        return {
          reply: prompt.text,
          poll: context.interactiveBookingEnabled ? prompt.poll : undefined,
          pollState: 'CONFIRM',
          patientId: context.patient?.id ?? null,
          summary: 'Awaiting booking confirmation',
          language: lang,
        };
      }
      if (!data.branchId || !data.doctorId || !data.startsAt || !data.patientName) {
        return showMainMenu(COPY.incompleteReset(lang), lang);
      }

      const normalizedPhone = normalizeWhatsappPhone(params.fromPhone);
      if (!normalizedPhone) {
        return { reply: COPY.invalidPhone(lang), patientId: context.patient?.id ?? null, summary: 'Invalid sender phone number', language: lang };
      }

      const cipher = await this.crypto.forTenant(scope);
      const { patientId, consentRecorded } = await this.db.tenant(scope, async (tx) => {
        const resolved = context.patient
          ? { patientId: context.patient.id, fullName: context.patient.fullName, created: false }
          : await this.patients.findOrCreateFromWhatsapp({
            tx,
            tenantId: params.tenantId,
            cipher,
            fromPhone: normalizedPhone,
            phoneIndex: params.phoneIndex,
            fullName: data.patientName!,
          });
        const resolvedPatientId = resolved.patientId;
        if (explicitLang) {
          await tx.patient.update({ where: { id: resolvedPatientId }, data: { preferredLanguage: explicitLang } });
          const pref = await tx.notificationPreference.findFirst({
            where: { tenantId: params.tenantId, subjectType: 'PATIENT', patientId: resolvedPatientId },
            select: { id: true },
          });
          if (pref) {
            await tx.notificationPreference.update({ where: { id: pref.id }, data: { locale: explicitLang } });
          } else {
            await tx.notificationPreference.create({
              data: { tenantId: params.tenantId, subjectType: 'PATIENT', patientId: resolvedPatientId, locale: explicitLang },
            });
          }
        }
        await tx.whatsappMessage.updateMany({
          where: { tenantId: params.tenantId, phoneIndex: params.phoneIndex, patientId: null },
          data: { patientId: resolvedPatientId },
        });
        await tx.notificationSuppression.deleteMany({
          where: { tenantId: params.tenantId, channel: 'WHATSAPP', addressIndex: params.phoneIndex },
        });
        let recorded = true;
        const consented = await isConsented(tx, params.tenantId, resolvedPatientId, 'APPOINTMENT_MESSAGES');
        if (!consented) {
          const notice = await tx.privacyNotice.findFirst({
            where: { tenantId: params.tenantId },
            orderBy: [{ createdAt: 'desc' }, { version: 'desc' }],
            select: { id: true },
          });
          if (notice) {
            await tx.consentRecord.create({
              data: {
                tenantId: params.tenantId,
                patientId: resolvedPatientId,
                purpose: 'APPOINTMENT_MESSAGES',
                action: 'GRANTED',
                noticeId: notice.id,
                method: 'WHATSAPP',
                givenBy: 'PATIENT',
              },
            });
          } else {
            recorded = false;
            this.logger.warn(`Tenant ${params.tenantId} has no published privacy notice; booking created without GRANTED consent record.`);
          }
        }
        return { patientId: resolvedPatientId, consentRecorded: recorded };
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
        await saveConversation('IDLE', {}, patientId, { language: explicitLang });
        const timeLabel = formatWhatsappTime(String(booked.startsAt), booked.timezone, lang);
        const dateLabel = formatWhatsappDate(localDay(new Date(booked.startsAt), booked.timezone), lang);
        const statusLine = booked.status === 'CONFIRMED' ? COPY.bookedConfirmed(lang) : COPY.bookedPending(lang);
        const consentNote = consentRecorded ? '' : COPY.privacyNoticePending(lang);
        const footer = lang === 'hi'
          ? 'अपनी अपॉइंटमेंट देखने के लिए MENU लिखें या संदेश बंद करने के लिए STOP लिखें।'
          : 'Reply MENU anytime to manage your bookings, STATUS to check them, or STOP to opt out.';
        return {
          reply: `${statusLine}\n\n`
            + `${lang === 'hi' ? 'रेफ़रेंस' : 'Ref'}: ${booked.appointmentNumber}\n`
            + `${lang === 'hi' ? 'डॉक्टर' : 'Doctor'}: ${booked.doctorName}\n`
            + `${lang === 'hi' ? 'ब्रांच' : 'Branch'}: ${booked.branchName}\n`
            + `${lang === 'hi' ? 'तारीख और समय' : 'When'}: ${dateLabel} · ${timeLabel}\n`
            + `${consentNote}\n`
            + footer,
          patientId,
          appointmentId: booked.id,
          summary: `Booked ${booked.appointmentNumber} (${booked.status})`,
          language: lang,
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
            lang,
            context.interactiveBookingEnabled,
            'SELECT_SLOT',
            data,
            saveConversation,
            err.code === 'SLOT_TAKEN' ? COPY.slotTaken(lang) : COPY.calendarUnavailable(lang),
          );
        }
        throw err;
      }
    }

    // --- State: SELECT_APPOINTMENT ---
    if (activeState === 'SELECT_APPOINTMENT') {
      const picked = pickOptionFromText(optionId ?? rawText, data.options ?? []);
      if (!picked || !context.patient) {
        const list = (data.options ?? []).map((o, i) => `${i + 1}. ${o.label}`).join('\n');
        return { reply: COPY.invalidChoice(lang, list), patientId: context.patient?.id ?? null, summary: 'Invalid appointment selection', language: lang };
      }
      const appointmentId = picked.id.replace(/^appt:/, '');
      const appt = await this.db.tenant(scope, (tx) =>
        tx.appointment.findFirst({
          where: { id: appointmentId, tenantId: params.tenantId, patientId: context.patient!.id },
          select: {
            id: true,
            appointmentNumber: true,
            status: true,
            startsAt: true,
            branchId: true,
            doctorProfileId: true,
            branch: { select: { name: true } },
            doctorProfile: { select: { membership: { select: { displayName: true } } } },
          },
        }),
      );
      if (!appt) {
        return showMainMenu(COPY.stalePoll(lang), lang);
      }
      const nextData: ConversationData = {
        selectedAppointmentId: appt.id,
        selectedAppointmentNumber: appt.appointmentNumber,
        selectedAppointmentStatus: appt.status,
        selectedAppointmentStartsAt: appt.startsAt.toISOString(),
        branchId: appt.branchId,
        branchName: appt.branch.name,
        doctorId: appt.doctorProfileId,
        doctorName: appt.doctorProfile.membership.displayName,
        intent: data.intent,
      };
      if (data.intent === 'RESCHEDULE') {
        return this.promptDates(
          params.tenantId,
          appt.branchId,
          appt.branch.name,
          appt.doctorProfileId,
          appt.doctorProfile.membership.displayName,
          context.timezone,
          context.patient.id,
          lang,
          context.interactiveBookingEnabled,
          now,
          'RESCHEDULE_DATE',
          nextData,
          saveConversation,
        );
      }
      if (data.intent === 'CANCEL') {
        return this.showCancelConfirm(nextData, context.timezone, context.patient.id, lang, context.interactiveBookingEnabled, saveConversation);
      }
      return this.showAppointmentActions(nextData, context.timezone, context.patient.id, lang, context.interactiveBookingEnabled, saveConversation);
    }

    // --- State: APPOINTMENT_ACTIONS ---
    if (activeState === 'APPOINTMENT_ACTIONS') {
      if (!context.patient || !data.selectedAppointmentId || !data.branchId || !data.doctorId) {
        return showMainMenu(undefined, lang);
      }
      if (optionId === 'appt_action:reschedule' || rawText === '1') {
        return this.promptDates(
          params.tenantId,
          data.branchId,
          data.branchName ?? 'Clinic',
          data.doctorId,
          data.doctorName ?? 'Doctor',
          context.timezone,
          context.patient.id,
          lang,
          context.interactiveBookingEnabled,
          now,
          'RESCHEDULE_DATE',
          data,
          saveConversation,
        );
      }
      if (optionId === 'appt_action:cancel' || rawText === '2') {
        return this.showCancelConfirm(data, context.timezone, context.patient.id, lang, context.interactiveBookingEnabled, saveConversation);
      }
      return showMainMenu(undefined, lang);
    }

    // --- State: RESCHEDULE_DATE ---
    if (activeState === 'RESCHEDULE_DATE') {
      const picked = pickOptionFromText(optionId ?? rawText, data.options ?? []);
      if (!picked || !data.branchId || !data.doctorId || !data.selectedAppointmentId) {
        const list = (data.options ?? []).map((o, i) => `${i + 1}. ${o.label}`).join('\n');
        return { reply: COPY.invalidChoice(lang, list), patientId: context.patient?.id ?? null, summary: 'Invalid reschedule date', language: lang };
      }
      const dateStr = picked.id.replace(/^date:/, '');
      return this.promptSlots(
        params.tenantId,
        data.branchId,
        data.branchName ?? 'Clinic',
        data.doctorId,
        data.doctorName ?? 'Doctor',
        dateStr,
        context.timezone,
        context.patient?.id ?? null,
        lang,
        context.interactiveBookingEnabled,
        'RESCHEDULE_SLOT',
        data,
        saveConversation,
      );
    }

    // --- State: RESCHEDULE_SLOT ---
    if (activeState === 'RESCHEDULE_SLOT') {
      const picked = pickOptionFromText(optionId ?? rawText, data.options ?? []);
      if (!picked || !data.branchId || !data.doctorId || !data.date || !data.selectedAppointmentId) {
        const list = (data.options ?? []).map((o, i) => `${i + 1}. ${o.label}`).join('\n');
        return { reply: COPY.invalidChoice(lang, list), patientId: context.patient?.id ?? null, summary: 'Invalid reschedule slot', language: lang };
      }
      const startsAt = picked.id.replace(/^slot:/, '');
      const nextData: ConversationData = { ...data, startsAt, endsAt: picked.extra, slotLabel: picked.label };
      const options: PollOptionSpec[] = lang === 'hi'
        ? [
            { id: 'resched:confirm', label: 'नया समय कन्फर्म करें' },
            { id: 'resched:back', label: 'वापस मेनू' },
          ]
        : [
            { id: 'resched:confirm', label: 'Confirm New Time' },
            { id: 'resched:back', label: 'Back to Menu' },
          ];
      const heading = lang === 'hi'
        ? `क्या आप अपॉइंटमेंट ${data.selectedAppointmentNumber} को ${formatWhatsappDate(data.date, lang)} · ${picked.label} पर बदलना चाहते हैं?`
        : `Confirm rescheduling ${data.selectedAppointmentNumber} to ${formatWhatsappDate(data.date, lang)} at ${picked.label}?`;
      const prompt = buildListPrompt(heading, options, lang);
      await saveConversation('RESCHEDULE_CONFIRM', { ...nextData, options }, context.patient?.id ?? null);
      return {
        reply: prompt.text,
        poll: context.interactiveBookingEnabled ? prompt.poll : undefined,
        pollState: 'RESCHEDULE_CONFIRM',
        patientId: context.patient?.id ?? null,
        summary: 'Confirm reschedule',
        language: lang,
      };
    }

    // --- State: RESCHEDULE_CONFIRM ---
    if (activeState === 'RESCHEDULE_CONFIRM') {
      if (!(optionId === 'resched:confirm' || /^(1|confirm|yes|हाँ)$/i.test(rawText))) {
        return showMainMenu(COPY.flowCancelled(lang), lang);
      }
      if (!context.patient || !data.selectedAppointmentId || !data.branchId || !data.startsAt) {
        return showMainMenu(COPY.incompleteReset(lang), lang);
      }
      try {
        const res = await this.lifecycle.rescheduleExternalBooking(params.tenantId, {
          appointmentId: data.selectedAppointmentId,
          patientId: context.patient.id,
          branchId: data.branchId,
          startsAt: new Date(data.startsAt),
          idempotencyKey: `wa-resched:${context.conversation?.id ?? params.phoneIndex}:${data.selectedAppointmentId}:${data.startsAt}`,
        });
        await saveConversation('IDLE', {}, context.patient.id);
        const msg = res.status === 'RESCHEDULE_REQUESTED' ? COPY.rescheduledPending(lang) : COPY.rescheduledDirect(lang);
        const when = formatWhatsappDateTime(new Date(res.startsAt), res.timezone, lang);
        return {
          reply: `${msg}\n\n${res.appointmentNumber}\n${res.doctorName} · ${res.branchName}\n${when}`,
          patientId: context.patient.id,
          appointmentId: res.id,
          summary: `Rescheduled ${res.appointmentNumber} (${res.status})`,
          language: lang,
        };
      } catch (err) {
        if (err instanceof AppError && err.code === 'RESCHEDULE_DISABLED') {
          await saveConversation('IDLE', {}, context.patient.id);
          return { reply: COPY.rescheduleDisabled(lang), patientId: context.patient.id, summary: 'Reschedule disabled', language: lang };
        }
        if (err instanceof AppError && err.code === 'MAX_RESCHEDULES_REACHED') {
          await saveConversation('IDLE', {}, context.patient.id);
          return { reply: COPY.maxReschedules(lang), patientId: context.patient.id, summary: 'Max reschedules reached', language: lang };
        }
        if (err instanceof AppError && err.code === 'SLOT_TAKEN' && data.doctorId && data.date) {
          return this.promptSlots(
            params.tenantId,
            data.branchId,
            data.branchName ?? 'Clinic',
            data.doctorId,
            data.doctorName ?? 'Doctor',
            data.date,
            context.timezone,
            context.patient.id,
            lang,
            context.interactiveBookingEnabled,
            'RESCHEDULE_SLOT',
            data,
            saveConversation,
            COPY.slotTaken(lang),
          );
        }
        throw err;
      }
    }

    // --- State: CANCEL_CONFIRM ---
    if (activeState === 'CANCEL_CONFIRM') {
      if (!(optionId === 'cancel:confirm' || /^(1|confirm|yes|हाँ)$/i.test(rawText))) {
        return showMainMenu(COPY.flowCancelled(lang), lang);
      }
      if (!context.patient || !data.selectedAppointmentId) {
        return showMainMenu(COPY.incompleteReset(lang), lang);
      }
      try {
        const cancelled = await this.lifecycle.cancelExternalBooking(params.tenantId, {
          appointmentId: data.selectedAppointmentId,
          patientId: context.patient.id,
          idempotencyKey: `wa-cancel:${context.conversation?.id ?? params.phoneIndex}:${data.selectedAppointmentId}`,
        });
        await saveConversation('IDLE', {}, context.patient.id);
        return {
          reply: `${COPY.cancelledDone(lang)}\n\n${cancelled.appointmentNumber}`,
          patientId: context.patient.id,
          appointmentId: cancelled.id,
          summary: `Cancelled ${cancelled.appointmentNumber}`,
          language: lang,
        };
      } catch (err) {
        if (err instanceof AppError && err.code === 'CANCEL_CUTOFF_PASSED') {
          await saveConversation('IDLE', {}, context.patient.id);
          return { reply: COPY.cancelCutoffPassed(lang), patientId: context.patient.id, summary: 'Cancel cutoff passed', language: lang };
        }
        throw err;
      }
    }

    return showMainMenu(undefined, lang);
  }

  private confirmPrompt(data: ConversationData, timezone: string, lang: WhatsappLang): { text: string; poll: PollPromptSpec } {
    const dateLabel = data.date ? formatWhatsappDate(data.date, lang) : '';
    const timeLabel = data.startsAt ? formatWhatsappTime(data.startsAt, timezone, lang) : (data.slotLabel ?? '');
    const options: PollOptionSpec[] = lang === 'hi'
      ? [
          { id: 'confirm:yes', label: 'बुकिंग कन्फर्म करें' },
          { id: 'confirm:change', label: 'विवरण बदलें' },
          { id: 'confirm:cancel', label: 'रद्द करें' },
        ]
      : [
          { id: 'confirm:yes', label: 'Confirm Booking' },
          { id: 'confirm:change', label: 'Change Details' },
          { id: 'confirm:cancel', label: 'Cancel' },
        ];
    const summary = lang === 'hi'
      ? `कृपया अपनी अपॉइंटमेंट का विवरण जांचें:\n\nमरीज़: ${data.patientName}\nडॉक्टर: ${data.doctorName}\nब्रांच: ${data.branchName}\nतारीख और समय: ${dateLabel} · ${timeLabel}\n\nकन्फर्म करने पर आप इस अपॉइंटमेंट के व्हाट्सएप संदेश प्राप्त करने की सहमति देते हैं। बंद करने के लिए STOP लिखें।\n\n1. बुकिंग कन्फर्म करें\n2. विवरण बदलें\n3. रद्द करें`
      : `Please confirm your appointment request:\n\nPatient: ${data.patientName}\nDoctor: ${data.doctorName}\nBranch: ${data.branchName}\nWhen: ${dateLabel} at ${timeLabel}\n\nBy confirming, you agree to receive WhatsApp messages about this appointment. Reply STOP anytime to opt out.\n\n1. CONFIRM Booking\n2. Change Details\n3. CANCEL`;
    const pollName = lang === 'hi'
      ? `कन्फर्म करें: ${data.patientName} | ${data.doctorName} | ${data.branchName} | ${dateLabel} ${timeLabel} (STOP से बंद करें)`
      : `Confirm: ${data.patientName} | ${data.doctorName} | ${data.branchName} | ${dateLabel} ${timeLabel} (Reply STOP to opt out)`;
    return { text: summary, poll: { name: pollName.slice(0, 255), options } };
  }

  private async handoverToReception(
    tenantId: string,
    clinicName: string,
    patientId: string | null,
    lang: WhatsappLang,
    saveConversation: (s: ConversationState, d: ConversationData, p: string | null, o?: { status?: 'OPEN' | 'HANDED_OVER'; automationPaused?: boolean }) => Promise<void>,
  ): Promise<BookingReply> {
    await saveConversation('IDLE', {}, patientId, { status: 'HANDED_OVER', automationPaused: true });
    await this.db.tenant({ tenantId, userId: '' }, async (tx) => {
      const staff = await tx.membership.findMany({
        where: {
          tenantId,
          status: 'ACTIVE',
          OR: [{ roles: { has: 'RECEPTIONIST' } }, { roles: { has: 'CLINIC_ADMIN' } }],
        },
        select: { id: true, userId: true },
      });
      if (staff.length > 0) {
        const nowKey = Math.floor(Date.now() / 60_000);
        await tx.notification.createMany({
          data: staff.map((member) => ({
            tenantId,
            recipientUserId: member.userId,
            recipientMembershipId: member.id,
            eventType: 'whatsapp.handover_requested',
            severity: 'INFO' as const,
            title: 'Patient requested reception desk',
            body: 'A patient selected "Talk to Receptionist" on WhatsApp. Open the WhatsApp Inbox to reply.',
            linkPath: `/c/${tenantId}/inbox`,
            dedupeKey: `wa-handover:${patientId ?? 'anon'}:${member.userId}:${nowKey}`.slice(0, 160),
          })),
          skipDuplicates: true,
        });
      }
    }).catch(() => undefined);
    return {
      reply: COPY.handedOver(lang, clinicName),
      patientId,
      summary: 'Handed over to reception',
      language: lang,
    };
  }

  private async handleMyAppointments(
    tenantId: string,
    clinicName: string,
    timezone: string,
    patientId: string | null,
    lang: WhatsappLang,
    interactive: boolean,
    now: Date,
    intent: 'VIEW' | 'RESCHEDULE' | 'CANCEL',
    saveConversation: (s: ConversationState, d: ConversationData, p: string | null) => Promise<void>,
  ): Promise<BookingReply> {
    if (!patientId) {
      return { reply: COPY.noAppointments(lang, clinicName), patientId: null, summary: 'STATUS lookup (no patient)', language: lang };
    }
    const allowed = await this.db.tenant({ tenantId, userId: '' }, (tx) => isConsented(tx, tenantId, patientId, 'APPOINTMENT_MESSAGES'));
    if (!allowed) {
      return { reply: COPY.noAppointmentsConsentPaused(lang, clinicName), patientId, summary: 'STATUS skipped (no consent)', language: lang };
    }
    const upcoming = await this.db.tenant({ tenantId, userId: '' }, (tx) =>
      tx.appointment.findMany({
        where: {
          tenantId,
          patientId,
          startsAt: { gte: now },
          status: { in: ['PENDING_APPROVAL', 'CONFIRMED', 'RESCHEDULE_REQUESTED'] },
        },
        orderBy: { startsAt: 'asc' },
        take: 10,
        select: {
          id: true,
          appointmentNumber: true,
          startsAt: true,
          status: true,
          doctorProfile: { select: { membership: { select: { displayName: true } } } },
        },
      }),
    );
    if (upcoming.length === 0) {
      return { reply: COPY.noAppointments(lang, clinicName), patientId, summary: 'STATUS lookup (empty)', language: lang };
    }
    const options: PollOptionSpec[] = upcoming.map((a) => ({
      id: `appt:${a.id}`,
      label: `${a.appointmentNumber} — ${formatWhatsappDateTime(a.startsAt, timezone, lang)} (${statusLabel(a.status, lang)})`.slice(0, 100),
    }));
    const heading = lang === 'hi'
      ? intent === 'RESCHEDULE'
        ? 'समय बदलने के लिए अपॉइंटमेंट चुनें:'
        : intent === 'CANCEL'
          ? 'रद्द करने के लिए अपॉइंटमेंट चुनें:'
          : 'आपकी आगामी अपॉइंटमेंट:'
      : intent === 'RESCHEDULE'
        ? 'Select an appointment to reschedule:'
        : intent === 'CANCEL'
          ? 'Select an appointment to cancel:'
          : `Upcoming appointments at ${clinicName}:`;
    const prompt = buildListPrompt(heading, options, lang);
    await saveConversation('SELECT_APPOINTMENT', { options, intent }, patientId);
    return {
      reply: prompt.text,
      poll: interactive ? prompt.poll : undefined,
      pollState: 'SELECT_APPOINTMENT',
      patientId,
      summary: 'STATUS lookup',
      language: lang,
    };
  }

  private async showAppointmentActions(
    data: ConversationData,
    timezone: string,
    patientId: string,
    lang: WhatsappLang,
    interactive: boolean,
    saveConversation: (s: ConversationState, d: ConversationData, p: string | null) => Promise<void>,
  ): Promise<BookingReply> {
    const options: PollOptionSpec[] = lang === 'hi'
      ? [
          { id: 'appt_action:reschedule', label: 'समय बदलें (Reschedule)' },
          { id: 'appt_action:cancel', label: 'अपॉइंटमेंट रद्द करें' },
          { id: 'appt_action:back', label: 'वापस मेनू' },
        ]
      : [
          { id: 'appt_action:reschedule', label: 'Reschedule' },
          { id: 'appt_action:cancel', label: 'Cancel Appointment' },
          { id: 'appt_action:back', label: 'Back to Menu' },
        ];
    const when = data.selectedAppointmentStartsAt
      ? formatWhatsappDateTime(new Date(data.selectedAppointmentStartsAt), timezone, lang)
      : '';
    const heading = `${data.selectedAppointmentNumber} · ${data.doctorName} · ${when} (${statusLabel(data.selectedAppointmentStatus ?? '', lang)})`;
    const prompt = buildListPrompt(heading, options, lang);
    await saveConversation('APPOINTMENT_ACTIONS', { ...data, options }, patientId);
    return {
      reply: prompt.text,
      poll: interactive ? prompt.poll : undefined,
      pollState: 'APPOINTMENT_ACTIONS',
      patientId,
      summary: 'Appointment actions',
      language: lang,
    };
  }

  private async showCancelConfirm(
    data: ConversationData,
    timezone: string,
    patientId: string,
    lang: WhatsappLang,
    interactive: boolean,
    saveConversation: (s: ConversationState, d: ConversationData, p: string | null) => Promise<void>,
  ): Promise<BookingReply> {
    const options: PollOptionSpec[] = lang === 'hi'
      ? [
          { id: 'cancel:confirm', label: 'हाँ, रद्द करें' },
          { id: 'cancel:back', label: 'वापस जाएँ' },
        ]
      : [
          { id: 'cancel:confirm', label: 'Yes, Cancel Appointment' },
          { id: 'cancel:back', label: 'Keep Appointment' },
        ];
    const when = data.selectedAppointmentStartsAt
      ? formatWhatsappDateTime(new Date(data.selectedAppointmentStartsAt), timezone, lang)
      : '';
    const heading = lang === 'hi'
      ? `क्या आप अपॉइंटमेंट ${data.selectedAppointmentNumber} (${when}) को रद्द करना चाहते हैं?`
      : `Are you sure you want to cancel ${data.selectedAppointmentNumber} (${when})?`;
    const prompt = buildListPrompt(heading, options, lang);
    await saveConversation('CANCEL_CONFIRM', { ...data, options }, patientId);
    return {
      reply: prompt.text,
      poll: interactive ? prompt.poll : undefined,
      pollState: 'CANCEL_CONFIRM',
      patientId,
      summary: 'Confirm cancellation',
      language: lang,
    };
  }

  private async startBooking(
    tenantId: string,
    clinicName: string,
    patientId: string | null,
    lang: WhatsappLang,
    interactive: boolean,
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
      return { reply: COPY.noBranches(lang, clinicName), patientId, summary: 'No active branches', language: lang };
    }
    if (branches.length === 1) {
      return this.promptDoctors(tenantId, branches[0].id, branches[0].name, patientId, lang, interactive, saveConversation);
    }
    const options: PollOptionSpec[] = branches.slice(0, 12).map((b) => ({ id: `branch:${b.id}`, label: b.name }));
    const heading = lang === 'hi' ? `${clinicName} की ब्रांच चुनें:` : `Please select a branch at ${clinicName}:`;
    const prompt = buildListPrompt(heading, options, lang);
    await saveConversation('SELECT_BRANCH', { options }, patientId);
    return {
      reply: prompt.text,
      poll: interactive ? prompt.poll : undefined,
      pollState: 'SELECT_BRANCH',
      patientId,
      summary: 'Select branch',
      language: lang,
    };
  }

  private async promptDoctors(
    tenantId: string,
    branchId: string,
    branchName: string,
    patientId: string | null,
    lang: WhatsappLang,
    interactive: boolean,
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
      return { reply: COPY.noDoctors(lang, branchName), patientId, summary: 'No active doctors', language: lang };
    }
    const options: PollOptionSpec[] = doctors.slice(0, 12).map((d) => ({
      id: `doctor:${d.id}`,
      label: d.specialization ? `${d.membership.displayName} (${d.specialization})` : d.membership.displayName,
    }));
    const heading = lang === 'hi' ? `${branchName} में डॉक्टर चुनें:` : `Choose a doctor at ${branchName}:`;
    const prompt = buildListPrompt(heading, options, lang);
    await saveConversation('SELECT_DOCTOR', { branchId, branchName, options }, patientId);
    return {
      reply: prompt.text,
      poll: interactive ? prompt.poll : undefined,
      pollState: 'SELECT_DOCTOR',
      patientId,
      summary: 'Select doctor',
      language: lang,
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
    lang: WhatsappLang,
    interactive: boolean,
    now: Date,
    nextState: 'SELECT_DATE' | 'RESCHEDULE_DATE',
    baseData: ConversationData,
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
      return { reply: COPY.noDates(lang, doctorName, branchName), patientId, summary: 'No available dates', language: lang };
    }
    const options: PollOptionSpec[] = openDays.map((d) => ({
      id: `date:${d.date}`,
      label: lang === 'hi'
        ? `${formatWhatsappDate(d.date, lang)} (${d.slots.length} खाली)`
        : `${formatWhatsappDate(d.date, lang)} (${d.slots.length} free)`,
    }));
    const heading = lang === 'hi'
      ? `${branchName} में ${doctorName} के लिए उपलब्ध तारीखें:`
      : `Available dates for ${doctorName} at ${branchName}:`;
    const prompt = buildListPrompt(heading, options, lang);
    await saveConversation(nextState, { ...baseData, branchId, branchName, doctorId, doctorName, options }, patientId);
    return {
      reply: prompt.text,
      poll: interactive ? prompt.poll : undefined,
      pollState: nextState,
      patientId,
      summary: 'Select date',
      language: lang,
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
    lang: WhatsappLang,
    interactive: boolean,
    nextState: 'SELECT_SLOT' | 'RESCHEDULE_SLOT',
    baseData: ConversationData,
    saveConversation: (s: ConversationState, d: ConversationData, p: string | null) => Promise<void>,
    headingOverride?: string,
  ): Promise<BookingReply> {
    const availabilityResult = await this.db.tenant({ tenantId, userId: '' }, (tx) =>
      this.availability.find(tx, tenantId, doctorId, { from: date, to: date, branchIds: [branchId] }),
    );
    const day = availabilityResult.days[0];
    if (!day || day.slots.length === 0) {
      await saveConversation('IDLE', {}, patientId);
      return { reply: COPY.noSlots(lang, formatWhatsappDate(date, lang), doctorName), patientId, summary: 'No available slots', language: lang };
    }
    const options: PollOptionSpec[] = day.slots.slice(0, MAX_SLOTS).map((s) => {
      const startsAt = new Date(s.startsAt).toISOString();
      const endsAt = new Date(s.endsAt).toISOString();
      return { id: `slot:${startsAt}`, extra: endsAt, label: formatWhatsappTime(startsAt, timezone, lang) };
    });
    const heading = headingOverride ?? (
      lang === 'hi'
        ? `${formatWhatsappDate(date, lang)} को ${doctorName} के लिए उपलब्ध समय:`
        : `Available times on ${formatWhatsappDate(date, lang)} with ${doctorName}:`
    );
    const prompt = buildListPrompt(heading, options, lang);
    await saveConversation(nextState, { ...baseData, branchId, branchName, doctorId, doctorName, date, options }, patientId);
    return {
      reply: prompt.text,
      poll: interactive ? prompt.poll : undefined,
      pollState: nextState,
      patientId,
      summary: 'Select slot',
      language: lang,
    };
  }
}
