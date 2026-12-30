import { createHash, randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { AppError } from '../../common/errors.js';
import { CryptoService } from '../../crypto/crypto.service.js';
import { DbService } from '../../database/db.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { AppointmentsLifecycleService } from '../appointments/appointments-lifecycle.service.js';
import { AppointmentsService, findActiveAppointmentForPatient } from '../appointments/appointments.service.js';
import { DoctorSubstitutionService } from '../operations/doctor-substitution.service.js';
import { RebookingService } from '../operations/rebooking.service.js';
import { WaitingListService } from '../operations/waiting-list.service.js';
import { isConsented } from '../privacy/consent.js';
import { PatientsService } from '../privacy/patients.service.js';
import type { FamilyRelationship } from '../privacy/privacy.dto.js';
import { AvailabilityService } from '../scheduling/availability.service.js';
import { settingsOf } from '../scheduling/settings.js';
import { addDays, localDay } from '../scheduling/time.js';
import {
  buildInteractivePrompt,
  buildLanguagePrompt,
  buildMainMenu,
  COPY,
  formatContactLine,
  formatWhatsappDate,
  formatWhatsappDateTime,
  formatWhatsappTime,
  normalizeLang,
  paginateOptions,
  relationshipLabel,
  statusLabel,
  type InteractiveOptionSpec,
  type InteractivePromptSpec,
  type WhatsappLang,
} from './whatsapp-copy.js';
import { classifyInboundCommand, normalizeWhatsappPhone, phoneLast4, sanitizeWhatsappError } from './whatsapp.security.js';
import {
  DEFAULT_CONVERSATION_EXPIRY_MINUTES,
  DEFAULT_INACTIVITY_WARNING_MINUTES,
  DEFAULT_RESUME_WINDOW_MINUTES,
  formatBranchInfoText,
  formatDoctorInfoText,
  formatPastAppointmentsList,
  inferWorkflowType,
  loadActiveBranchesInfo,
  loadBranchDoctorsInfo,
  shouldPromptResume,
} from './whatsapp-phase-a.js';

const CONVERSATION_TTL_MS = 15 * 60_000;
const PAGE_SIZE = 8;
const SEARCH_DAYS = 13;
const MAX_LEGACY_POLL_IDS = 12;

export type ConversationState =
  | 'IDLE'
  | 'SELECT_LANGUAGE'
  | 'MENU'
  | 'RESUME_PROMPT'
  | 'SELECT_PATIENT'
  | 'SELECT_BOOKING_TARGET'
  | 'FAMILY_NAME'
  | 'FAMILY_RELATIONSHIP'
  | 'FAMILY_DISAMBIGUATE'
  | 'DUPLICATE_WARNING'
  | 'SELECT_BRANCH'
  | 'SELECT_DOCTOR'
  | 'SELECT_DATE'
  | 'SELECT_SLOT'
  | 'WAITLIST_PROMPT'
  | 'ENTER_NAME'
  | 'CONFIRM'
  | 'SELECT_APPT_PATIENT'
  | 'SELECT_APPOINTMENT'
  | 'SELECT_PAST_APPOINTMENT'
  | 'APPOINTMENT_ACTIONS'
  | 'RESCHEDULE_BRANCH'
  | 'RESCHEDULE_DATE'
  | 'RESCHEDULE_SLOT'
  | 'RESCHEDULE_CONFIRM'
  | 'CANCEL_REASON'
  | 'CANCEL_CONFIRM'
  | 'INFO_MENU'
  | 'INFO_SELECT_BRANCH'
  | 'INFO_SELECT_DOCTOR'
  | 'INFO_DOCTOR_DETAIL'
  | 'REBOOK_SELECT';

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
  bookingPatientId?: string;
  bookingPatientVerified?: boolean;
  isNewFamilyMember?: boolean;
  familyRelationship?: FamilyRelationship;
  dateOfBirth?: string;
  contactOwnerPatientId?: string;
  bookingAttemptId?: string;
  duplicateAppointmentId?: string;
  selectedAppointmentId?: string;
  selectedAppointmentPatientId?: string;
  selectedAppointmentNumber?: string;
  selectedAppointmentStatus?: string;
  selectedAppointmentStartsAt?: string;
  selectedAppointmentEndsAt?: string;
  originalBranchId?: string;
  originalBranchName?: string;
  originalDoctorId?: string;
  originalDoctorName?: string;
  cancelReason?: string;
  intent?: 'VIEW' | 'RESCHEDULE' | 'CANCEL';
  apptPatientId?: string | null;
  resumeState?: ConversationState;
  resumeData?: ConversationData;
  infoBranchId?: string;
  infoBranchName?: string;
  infoDoctorId?: string;
  page?: number;
  allOptions?: InteractiveOptionSpec[];
  options?: InteractiveOptionSpec[];
  /** Legacy field cleared whenever a patient migrates from old poll menus. */
  activePoll?: { messageId: string };
  consumedLegacyPollIds?: string[];
}

export interface BookingNotificationSync {
  appointmentId: string;
  statusLogId?: string;
  eventType: string;
}

export interface BookingReply {
  reply: string;
  /** Provider-neutral interactive buttons/list spec. Never a WhatsApp Poll. */
  interactive?: InteractivePromptSpec;
  patientId: string | null;
  appointmentId?: string;
  notificationSync?: BookingNotificationSync;
  summary: string;
  language: WhatsappLang;
}

function shortIdemKey(prefix: string, raw: string): string {
  const hash = createHash('sha256').update(raw).digest('hex').slice(0, 32);
  return `${prefix}:${hash}`;
}

function rememberLegacyPollId(existing: string[] | undefined, pollMessageId: string): string[] {
  return [...(existing ?? []).filter((id) => id !== pollMessageId), pollMessageId].slice(-MAX_LEGACY_POLL_IDS);
}

/**
 * Normalizes stored conversation options (including legacy `{ id, label }` records created before
 * the rename to `title`) so reply matching never throws on undefined fields.
 */
function normalizeStoredOptions(raw: unknown): InteractiveOptionSpec[] {
  if (!Array.isArray(raw)) return [];
  const normalized: InteractiveOptionSpec[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as { id?: unknown; title?: unknown; label?: unknown; description?: unknown; extra?: unknown };
    if (typeof obj.id !== 'string' || !obj.id.trim()) continue;
    const title = typeof obj.title === 'string'
      ? obj.title
      : typeof obj.label === 'string'
        ? obj.label
        : '';
    normalized.push({
      id: obj.id,
      title,
      ...(typeof obj.description === 'string' ? { description: obj.description } : {}),
      ...(typeof obj.extra === 'string' ? { extra: obj.extra } : {}),
    });
  }
  return normalized;
}

/**
 * Matches user reply strictly by stable option ID first, then 1-based numeric index,
 * then pagination keywords, and finally exact/substring title match.
 */
function pickOption(
  input: string,
  options: InteractiveOptionSpec[],
  selectedOptionId?: string,
): InteractiveOptionSpec | null {
  const safeOptions = normalizeStoredOptions(options);
  if (selectedOptionId) {
    const byExplicitId = safeOptions.find((o) => o.id === selectedOptionId);
    if (byExplicitId) return byExplicitId;
  }
  const trimmed = (input ?? '').trim();
  if (!trimmed) return null;
  const byId = safeOptions.find((o) => o.id === trimmed);
  if (byId) return byId;

  const lower = trimmed.toLowerCase();
  if (/^(next|more|n|अगला|और)$/i.test(lower)) {
    const next = safeOptions.find((o) => o.id === 'page:next');
    if (next) return next;
  }
  if (/^(prev|previous|p|पिछला)$/i.test(lower)) {
    const prev = safeOptions.find((o) => o.id === 'page:prev');
    if (prev) return prev;
  }
  if (/^\d+$/.test(trimmed)) {
    const idx = Number(trimmed) - 1;
    return idx >= 0 && idx < safeOptions.length ? safeOptions[idx] : null;
  }
  return safeOptions.find((o) => {
    const t = (o.title ?? '').toLowerCase();
    return Boolean(t) && (t === lower || t.includes(lower));
  }) ?? null;
}

function normalizePatientName(input: string): string | null {
  const name = input.replace(/\s+/g, ' ').trim();
  if (name.length < 2 || name.length > 120) return null;
  if (/^[\d\s+()-]+$/.test(name)) return null;
  return name;
}

function normalizeCancelReason(input: string): string | null {
  const reason = input.replace(/\s+/g, ' ').trim();
  if (reason.length < 3 || reason.length > 400) return null;
  return reason;
}

/**
 * Database-backed bilingual (English / Hindi) WhatsApp self-service appointment state machine.
 * Uses native interactive buttons/lists (with clean numbered plain-text fallback on OpenWA v0.42.1)
 * and NEVER creates WhatsApp Poll messages.
 *
 * Reuses `AvailabilityService`, `AppointmentsService.createExternalBooking`,
 * `AppointmentsLifecycleService.rescheduleExternalBooking`, and `cancelExternalBooking`.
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
    private readonly waitlist: WaitingListService,
    private readonly substitutions: DoctorSubstitutionService,
    private readonly rebooking: RebookingService,
  ) {}

  /**
   * Handles votes on legacy poll messages that may still sit in a patient's chat history.
   * Deduplicates repeated votes, clears legacy `activePoll` state, and sends the new
   * numbered/interactive menu (never another poll).
   */
  async handleLegacyPollVote(params: {
    tenantId: string;
    accountId: string | null;
    fromPhone: string;
    phoneIndex: string;
    pollMessageId: string;
    now?: Date;
  }): Promise<BookingReply | null> {
    const now = params.now ?? new Date();
    const scope = { tenantId: params.tenantId, userId: '' };
    const outcome = await this.db.tenant(scope, async (tx) => {
      const [conv, clinic, account] = await Promise.all([
        tx.whatsappConversation.findUnique({
          where: { tenantId_phoneIndex: { tenantId: params.tenantId, phoneIndex: params.phoneIndex } },
        }),
        tx.clinic.findUnique({ where: { id: params.tenantId }, select: { name: true } }),
        tx.whatsappAccount.findFirst({
          where: { tenantId: params.tenantId },
          orderBy: { createdAt: 'asc' },
          select: { defaultLanguage: true, interactiveBookingEnabled: true },
        }),
      ]);
      const lang: WhatsappLang = normalizeLang(conv?.language) ?? normalizeLang(account?.defaultLanguage) ?? 'en';
      const data = (conv?.data && typeof conv.data === 'object' ? conv.data : {}) as ConversationData;
      if ((data.consumedLegacyPollIds ?? []).includes(params.pollMessageId)) {
        return { duplicate: true as const };
      }
      const nextMenu = buildMainMenu(clinic?.name ?? 'DocDin Clinic', lang, COPY.staleMenu(lang));
      const nextData: ConversationData = {
        options: nextMenu.interactive.options,
        consumedLegacyPollIds: rememberLegacyPollId(data.consumedLegacyPollIds, params.pollMessageId),
      };
      await tx.whatsappConversation.upsert({
        where: { tenantId_phoneIndex: { tenantId: params.tenantId, phoneIndex: params.phoneIndex } },
        create: {
          tenantId: params.tenantId,
          accountId: params.accountId,
          phoneIndex: params.phoneIndex,
          phoneLast4: phoneLast4(params.fromPhone),
          state: 'MENU',
          language: conv?.language ?? lang,
          data: nextData as unknown as Prisma.InputJsonObject,
          expiresAt: new Date(now.getTime() + CONVERSATION_TTL_MS),
        },
        update: {
          accountId: params.accountId,
          state: 'MENU',
          data: nextData as unknown as Prisma.InputJsonObject,
          expiresAt: new Date(now.getTime() + CONVERSATION_TTL_MS),
        },
      });
      return {
        duplicate: false as const,
        menu: nextMenu,
        interactiveEnabled: account?.interactiveBookingEnabled ?? true,
        patientId: conv?.patientId ?? null,
        lang,
      };
    });

    if (outcome.duplicate) return null;
    return {
      reply: outcome.menu.text,
      interactive: outcome.interactiveEnabled ? outcome.menu.interactive : undefined,
      patientId: outcome.patientId,
      summary: 'Legacy poll migrated to menu',
      language: outcome.lang,
    };
  }

  async handleInboundMessage(params: {
    tenantId: string;
    accountId: string | null;
    fromPhone: string;
    phoneIndex: string;
    text: string | null;
    selectedOptionId?: string;
    providerMessageId?: string;
    now?: Date;
  }): Promise<BookingReply | null> {
    const now = params.now ?? new Date();
    const rawText = (params.text ?? '').trim();
    const optionId = params.selectedOptionId?.trim() || (rawText.includes(':') ? rawText : undefined);
    const command = optionId ? 'UNKNOWN' : classifyInboundCommand(rawText);
    const scope = { tenantId: params.tenantId, userId: '' };

    const context = await this.db.tenant(scope, async (tx) => {
      const [clinic, account, conversation, matchingPatients, settings, notice, suppressed] = await Promise.all([
        tx.clinic.findUnique({
          where: { id: params.tenantId },
          select: { name: true, timezone: true, phone: true, addressLine: true, city: true, state: true, postalCode: true },
        }),
        tx.whatsappAccount.findFirst({
          where: { tenantId: params.tenantId },
          orderBy: { createdAt: 'asc' },
          select: {
            defaultLanguage: true,
            interactiveBookingEnabled: true,
            inactivityWarningMinutes: true,
            conversationExpiryMinutes: true,
            resumeWindowMinutes: true,
          },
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
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: {
            id: true,
            fullName: true,
            familyRelationship: true,
            dateOfBirth: true,
            isVerified: true,
            preferredLanguage: true,
          },
        }),
        settingsOf(tx, params.tenantId),
        tx.privacyNotice.findFirst({
          where: { tenantId: params.tenantId },
          orderBy: [{ createdAt: 'desc' }, { version: 'desc' }],
          select: { id: true },
        }),
        tx.notificationSuppression.findUnique({
          where: { tenantId_channel_addressIndex: { tenantId: params.tenantId, channel: 'WHATSAPP', addressIndex: params.phoneIndex } },
          select: { reason: true },
        }),
      ]);
      const verifiedPatients = matchingPatients.filter((p) => p.isVerified);
      return {
        clinicName: clinic?.name ?? 'DocDin Clinic',
        clinicPhone: clinic?.phone ?? null,
        clinicAddress: [clinic?.addressLine, clinic?.city, clinic?.state, clinic?.postalCode],
        timezone: clinic?.timezone ?? 'Asia/Kolkata',
        defaultLanguage: normalizeLang(account?.defaultLanguage) ?? 'en',
        interactiveBookingEnabled: account?.interactiveBookingEnabled ?? true,
        inactivityWarningMinutes: account?.inactivityWarningMinutes ?? DEFAULT_INACTIVITY_WARNING_MINUTES,
        conversationExpiryMinutes: account?.conversationExpiryMinutes ?? DEFAULT_CONVERSATION_EXPIRY_MINUTES,
        resumeWindowMinutes: account?.resumeWindowMinutes ?? DEFAULT_RESUME_WINDOW_MINUTES,
        conversation,
        patient: matchingPatients.find((p) => p.familyRelationship === 'SELF') ?? matchingPatients[0] ?? null,
        patientsOnPhone: matchingPatients,
        verifiedPatients,
        hasVerifiedNumber: verifiedPatients.length > 0,
        settings,
        hasPublishedNotice: Boolean(notice),
        suppressedReason: suppressed?.reason ?? null,
      };
    });

    // Idempotent inbound message deduplication when providerMessageId is supplied.
    if (
      params.providerMessageId
      && context.conversation?.lastInboundMessageId === params.providerMessageId
    ) {
      return null;
    }

    const conversationTtlMs = Math.max(CONVERSATION_TTL_MS, context.conversationExpiryMinutes * 60_000);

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
            await tx.notificationPreference.update({ where: { id: pref.id }, data: { locale: nextLang } });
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
      opts?: {
        language?: WhatsappLang | null;
        status?: 'OPEN' | 'HANDED_OVER' | 'PENDING' | 'RESOLVED' | 'EXPIRED';
        ownerType?: 'BOT' | 'HUMAN';
        automationPaused?: boolean;
        workflowType?: string;
        warningSentAt?: Date | null;
        handoffRequestedAt?: Date | null;
        handedBackAt?: Date | null;
      },
    ) => {
      const expiresAt = new Date(now.getTime() + conversationTtlMs);
      const nextLanguage = opts?.language === undefined ? explicitLang : opts.language;
      const workflowType = opts?.workflowType ?? inferWorkflowType(state);
      await this.db.tenant(scope, async (tx) => {
        const current = await tx.whatsappConversation.findUnique({
          where: { tenantId_phoneIndex: { tenantId: params.tenantId, phoneIndex: params.phoneIndex } },
          select: { data: true },
        });
        const currentData = (current?.data && typeof current.data === 'object' ? current.data : {}) as ConversationData;
        const cleanData: ConversationData = {
          ...data,
          ...(currentData.consumedLegacyPollIds?.length
            ? { consumedLegacyPollIds: currentData.consumedLegacyPollIds }
            : {}),
        };
        delete cleanData.activePoll;
        await tx.whatsappConversation.upsert({
          where: { tenantId_phoneIndex: { tenantId: params.tenantId, phoneIndex: params.phoneIndex } },
          create: {
            tenantId: params.tenantId,
            accountId: params.accountId,
            patientId,
            phoneIndex: params.phoneIndex,
            phoneLast4: phoneLast4(params.fromPhone),
            state,
            workflowType,
            ownerType: opts?.ownerType ?? 'BOT',
            version: 1,
            language: nextLanguage,
            status: opts?.status ?? 'OPEN',
            automationPaused: opts?.automationPaused ?? false,
            lastInteractionAt: now,
            ...(params.providerMessageId ? { lastInboundMessageId: params.providerMessageId } : {}),
            ...(opts?.warningSentAt !== undefined ? { warningSentAt: opts.warningSentAt } : {}),
            ...(opts?.handoffRequestedAt !== undefined ? { handoffRequestedAt: opts.handoffRequestedAt } : {}),
            ...(opts?.handedBackAt !== undefined ? { handedBackAt: opts.handedBackAt } : {}),
            data: cleanData as unknown as Prisma.InputJsonObject,
            expiresAt,
          },
          update: {
            accountId: params.accountId,
            patientId,
            state,
            workflowType,
            version: { increment: 1 },
            lastInteractionAt: now,
            ...(params.providerMessageId ? { lastInboundMessageId: params.providerMessageId } : {}),
            ...(opts?.language !== undefined ? { language: opts.language } : {}),
            ...(opts?.ownerType !== undefined ? { ownerType: opts.ownerType } : {}),
            ...(opts?.status !== undefined ? { status: opts.status } : {}),
            ...(opts?.automationPaused !== undefined ? { automationPaused: opts.automationPaused } : {}),
            ...(opts?.warningSentAt !== undefined ? { warningSentAt: opts.warningSentAt } : {}),
            ...(opts?.handoffRequestedAt !== undefined ? { handoffRequestedAt: opts.handoffRequestedAt } : {}),
            ...(opts?.handedBackAt !== undefined ? { handedBackAt: opts.handedBackAt } : {}),
            data: cleanData as unknown as Prisma.InputJsonObject,
            expiresAt,
          },
        });
      });
    };

    const showMainMenu = async (prefix?: string, targetLang: WhatsappLang = lang): Promise<BookingReply> => {
      const menu = buildMainMenu(context.clinicName, targetLang, prefix);
      await saveConversation('MENU', { options: menu.interactive.options }, context.patient?.id ?? null, { language: targetLang });
      return {
        reply: menu.text,
        interactive: context.interactiveBookingEnabled ? menu.interactive : undefined,
        patientId: context.patient?.id ?? null,
        summary: 'Welcome menu',
        language: targetLang,
      };
    };

    const showLanguagePrompt = async (prefix?: string): Promise<BookingReply> => {
      const prompt = buildLanguagePrompt(context.clinicName, prefix);
      await saveConversation('SELECT_LANGUAGE', { options: prompt.interactive.options }, context.patient?.id ?? null);
      return {
        reply: prompt.text,
        interactive: context.interactiveBookingEnabled ? prompt.interactive : undefined,
        patientId: context.patient?.id ?? null,
        summary: 'Language selection',
        language: lang,
      };
    };

    // Explicit opt-in clears suppression and records consent when a privacy notice is published.
    if (command === 'START') {
      const patientId = context.patient?.id ?? null;
      let missingNotice = false;
      let clearedSuppressions = 0;
      await this.db.tenant(scope, async (tx) => {
        const deleted = await tx.notificationSuppression.deleteMany({
          where: { tenantId: params.tenantId, channel: 'WHATSAPP', addressIndex: params.phoneIndex },
        });
        clearedSuppressions = deleted.count;
        const notice = await tx.privacyNotice.findFirst({
          where: { tenantId: params.tenantId },
          orderBy: [{ createdAt: 'desc' }, { version: 'desc' }],
          select: { id: true },
        });
        if (!notice) {
          missingNotice = true;
          this.logger.warn(`Tenant ${params.tenantId} has no published privacy notice; skipping GRANTED consent record on START.`);
          return;
        }
        if (patientId) {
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
        }
      });
      if (missingNotice) {
        const menu = buildMainMenu(context.clinicName, lang);
        await saveConversation('MENU', { options: menu.interactive.options }, patientId, { language: explicitLang });
        const replyText = clearedSuppressions > 0
          ? COPY.optInClearedPendingNotice(lang, context.clinicName)
          : COPY.optInNotSuppressedPendingNotice(lang, context.clinicName);
        return {
          reply: replyText,
          patientId,
          summary: clearedSuppressions > 0
            ? 'Opt-out cleared; privacy notice pending (START)'
            : 'Already active; privacy notice pending (START)',
          language: lang,
        };
      }
      const prefix = COPY.optInOk(lang);
      const reply = explicitLang ? await showMainMenu(prefix, lang) : await showLanguagePrompt(prefix);
      return { ...reply, summary: 'Opted back in (START)' };
    }

    // Feature 2 safety: while owned by a human operator, suppress automated conversational responses
    // (explicit opt-out STOP is handled upstream in webhooks; explicit BOOK lets legacy/direct flows re-enter).
    if (
      context.conversation?.ownerType === 'HUMAN'
      && command !== 'BOOK'
      && optionId !== 'menu:book'
    ) {
      return null;
    }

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
    const rawData: ConversationData = (!context.conversation || wasExpired)
      ? {}
      : ((context.conversation.data && typeof context.conversation.data === 'object'
        ? context.conversation.data
        : {}) as ConversationData);
    const data: ConversationData = {
      ...rawData,
      ...(rawData.options ? { options: normalizeStoredOptions(rawData.options) } : {}),
      ...(rawData.allOptions ? { allOptions: normalizeStoredOptions(rawData.allOptions) } : {}),
    };

    // Feature 1: Smart Conversation Resume when returning after inactivityWarningMinutes inside resumeWindowMinutes.
    if (
      context.conversation
      && !wasExpired
      && activeState !== 'RESUME_PROMPT'
      && !optionId
      && command !== 'BOOK'
      && command !== 'STATUS'
      && !/^(0|cancel|reset|exit|quit|restart|menu|back|वापस|मेनू|रद्द)$/i.test(rawText)
      && shouldPromptResume({
        state: activeState,
        lastInteractionAt: context.conversation.lastInteractionAt,
        expiresAt: context.conversation.expiresAt,
        inactivityWarningMinutes: context.inactivityWarningMinutes,
        resumeWindowMinutes: context.resumeWindowMinutes,
        now,
      })
    ) {
      const targetContext = data.doctorName
        ? (lang === 'hi' ? `${data.doctorName} के साथ` : `with ${data.doctorName}`)
        : data.branchName
          ? (lang === 'hi' ? `${data.branchName} में` : `at ${data.branchName}`)
          : '';
      const heading = lang === 'hi'
        ? `वापस स्वागत है! आप ${targetContext ? `${targetContext} ` : ''}अपनी प्रक्रिया पूरी कर रहे थे।\n\nक्या आप वहीं से जारी रखना चाहते हैं?`
        : `Welcome back! You were in the middle of an appointment request${targetContext ? ` ${targetContext}` : ''}.\n\nWould you like to continue?`;
      const resumeOptions: InteractiveOptionSpec[] = lang === 'hi'
        ? [
            { id: 'resume:continue', title: 'बुकिंग जारी रखें' },
            { id: 'resume:restart', title: 'दोबारा शुरू करें' },
            { id: 'menu:reception', title: 'रिसेप्शन से बात करें' },
          ]
        : [
            { id: 'resume:continue', title: 'Continue Booking' },
            { id: 'resume:restart', title: 'Start Again' },
            { id: 'menu:reception', title: 'Talk to Reception' },
          ];
      const prompt = buildInteractivePrompt(heading, resumeOptions, lang, { preferButtons: true });
      await saveConversation(
        'RESUME_PROMPT',
        { resumeState: activeState, resumeData: data, options: prompt.interactive.options },
        context.patient?.id ?? null,
        { workflowType: inferWorkflowType(activeState), warningSentAt: now },
      );
      return {
        reply: prompt.text,
        interactive: context.interactiveBookingEnabled ? prompt.interactive : undefined,
        patientId: context.patient?.id ?? null,
        summary: 'Smart conversation resume prompt',
        language: lang,
      };
    }

    // --- State: RESUME_PROMPT ---
    if (activeState === 'RESUME_PROMPT') {
      const picked = pickOption(rawText, data.options ?? [], optionId);
      if (picked?.id === 'resume:restart' || rawText === '2') {
        return showMainMenu(undefined, lang);
      }
      if (picked?.id === 'menu:reception' || rawText === '3') {
        return this.handoverToReception(
          params.tenantId,
          params.phoneIndex,
          context.clinicName,
          context.clinicPhone,
          data.resumeData?.branchId,
          context.patient?.id ?? null,
          lang,
          saveConversation,
          { state: data.resumeState ?? 'IDLE', data: data.resumeData ?? {} },
        );
      }
      if (picked?.id === 'resume:continue' || rawText === '1') {
        const savedState = data.resumeState;
        const savedData = data.resumeData ?? {};
        if (!savedState) return showMainMenu(undefined, lang);
        // Revalidate appointment slot freshness before letting the patient confirm an old selection.
        if (savedData.branchId && savedData.doctorId && savedData.date && (savedState === 'CONFIRM' || savedState === 'ENTER_NAME' || savedState === 'RESCHEDULE_CONFIRM')) {
          const isStillFree = savedData.startsAt
            ? await this.db.tenant(scope, async (tx) => {
                const dur = savedData.endsAt
                  ? Math.max(5, Math.round((new Date(savedData.endsAt).getTime() - new Date(savedData.startsAt!).getTime()) / 60_000))
                  : 15;
                try {
                  await this.availability.assertFree(tx, params.tenantId, {
                    doctorId: savedData.doctorId!,
                    branchId: savedData.branchId!,
                    startsAt: new Date(savedData.startsAt!),
                    durationMinutes: dur,
                  });
                  return true;
                } catch {
                  return false;
                }
              })
            : false;
          if (!isStillFree) {
            return this.promptSlots(
              params.tenantId,
              savedData.branchId,
              savedData.branchName ?? 'Clinic',
              savedData.doctorId,
              savedData.doctorName ?? 'Doctor',
              savedData.date,
              context.timezone,
              context.patient?.id ?? null,
              lang,
              context.interactiveBookingEnabled,
              savedState === 'RESCHEDULE_CONFIRM' ? 'RESCHEDULE_SLOT' : 'SELECT_SLOT',
              savedData,
              saveConversation,
              0,
              COPY.slotTaken(lang),
            );
          }
        }
        await saveConversation(savedState, savedData, context.patient?.id ?? null, { warningSentAt: null });
        return this.repromptCurrent(savedState, savedData, lang, context.interactiveBookingEnabled, context.patient?.id ?? null, lang === 'hi' ? 'वहीं से जारी:' : 'Continuing where you left off:');
      }
      return this.repromptCurrent(activeState, data, lang, context.interactiveBookingEnabled, context.patient?.id ?? null, COPY.invalidChoice(lang));
    }

    // Explicit restart / menu anytime
    if (
      activeState !== 'IDLE'
      && activeState !== 'MENU'
      && (rawText === '0'
        || optionId === 'confirm:cancel'
        || optionId === 'appt_action:back'
        || optionId === 'resched:back'
        || optionId === 'cancel:back'
        || /^(cancel|reset|exit|quit|restart|menu|back|वापस|मेनू|रद्द)$/i.test(rawText))
    ) {
      return showMainMenu(COPY.flowCancelled(lang), lang);
    }

    // --- State: SELECT_LANGUAGE ---
    if (activeState === 'SELECT_LANGUAGE' || optionId === 'lang:en' || optionId === 'lang:hi') {
      let pickedLang: WhatsappLang | null = null;
      if (optionId === 'lang:en' || /^(1|en|eng|english)$/i.test(rawText)) pickedLang = 'en';
      else if (optionId === 'lang:hi' || /^(2|hi|hin|hindi|हिंदी|हिन्दी)$/i.test(rawText)) pickedLang = 'hi';

      if (!pickedLang) {
        return showLanguagePrompt(COPY.invalidChoice(lang));
      }
      await persistLanguage(pickedLang, context.patient?.id ?? null);
      return showMainMenu(undefined, pickedLang);
    }

    // Direct commands / menu actions
    const beginBookWithIdentity = () =>
      this.beginPatientOrFamilyFlow(
        params.tenantId,
        context.clinicName,
        context.clinicPhone,
        context.timezone,
        context.patientsOnPhone,
        context.verifiedPatients,
        context.patient,
        lang,
        context.interactiveBookingEnabled,
        now,
        saveConversation,
      );

    if (command === 'BOOK' || optionId === 'menu:book') {
      if (context.conversation?.automationPaused || context.conversation?.ownerType === 'HUMAN') {
        await saveConversation('IDLE', {}, context.patient?.id ?? null, { status: 'OPEN', ownerType: 'BOT', automationPaused: false });
      }
      return beginBookWithIdentity();
    }

    if (command === 'STATUS' || optionId === 'menu:appointments') {
      return this.handleMyAppointments(params.tenantId, context.clinicName, context.clinicPhone, context.timezone, context.patientsOnPhone, context.verifiedPatients, null, context.suppressedReason, context.hasPublishedNotice, lang, context.interactiveBookingEnabled, now, 'VIEW', saveConversation);
    }

    if (optionId === 'menu:reschedule') {
      return this.handleMyAppointments(params.tenantId, context.clinicName, context.clinicPhone, context.timezone, context.patientsOnPhone, context.verifiedPatients, null, context.suppressedReason, context.hasPublishedNotice, lang, context.interactiveBookingEnabled, now, 'RESCHEDULE', saveConversation);
    }

    if (optionId === 'menu:cancel' || (command === 'CANCEL' && activeState === 'IDLE')) {
      return this.handleMyAppointments(params.tenantId, context.clinicName, context.clinicPhone, context.timezone, context.patientsOnPhone, context.verifiedPatients, null, context.suppressedReason, context.hasPublishedNotice, lang, context.interactiveBookingEnabled, now, 'CANCEL', saveConversation);
    }

    if (optionId === 'menu:reception') {
      return this.handoverToReception(params.tenantId, params.phoneIndex, context.clinicName, context.clinicPhone, data.branchId, context.patient?.id ?? null, lang, saveConversation, { state: activeState, data });
    }

    if (optionId === 'menu:info') {
      return this.showInfoMenu(context.clinicName, context.patient?.id ?? null, lang, context.interactiveBookingEnabled, saveConversation);
    }

    // --- Phase C: Direct interactive actions for Waitlist Offers, Doctor Substitution & Quick Rebooking ---
    if (optionId?.startsWith('wloffer:accept:')) {
      const offerId = optionId.slice('wloffer:accept:'.length);
      try {
        const res = await this.waitlist.acceptOffer(params.tenantId, offerId, {});
        const reply = lang === 'hi'
          ? `बधाई हो! आपका स्लॉट बुक हो गया है (${res.appointment.appointmentNumber})।`
          : `Confirmed! Your waiting-list slot has been booked (${res.appointment.appointmentNumber}).`;
        return { reply, patientId: context.patient?.id ?? null, appointmentId: res.appointment.id, summary: 'Waitlist offer accepted', language: lang };
      } catch (err) {
        const msg = err instanceof AppError ? err.message : (lang === 'hi' ? 'यह स्लॉट अब उपलब्ध नहीं है।' : 'This slot is no longer available.');
        return { reply: msg, patientId: context.patient?.id ?? null, summary: 'Waitlist offer unavailable', language: lang };
      }
    }

    if (optionId?.startsWith('wloffer:decline:')) {
      const offerId = optionId.slice('wloffer:decline:'.length);
      try {
        await this.waitlist.declineOffer(params.tenantId, offerId, {});
        const reply = lang === 'hi'
          ? 'ठीक है, यह ऑफ़र अस्वीकार कर दिया गया है और अगले प्रतीक्षारत मरीज़ को भेजा जाएगा।'
          : 'Understood. This slot offer has been declined and passed to the next waiting patient.';
        return { reply, patientId: context.patient?.id ?? null, summary: 'Waitlist offer declined', language: lang };
      } catch {
        return { reply: COPY.staleMenu(lang), patientId: context.patient?.id ?? null, summary: 'Waitlist decline stale', language: lang };
      }
    }

    if (optionId?.startsWith('sub:accept:') || optionId?.startsWith('sub:reject:')) {
      const accept = optionId.startsWith('sub:accept:');
      const reqId = optionId.replace(/^sub:(accept|reject):/, '');
      try {
        await this.substitutions.respond(params.tenantId, reqId, accept ? 'ACCEPT' : 'REJECT');
        const reply = accept
          ? (lang === 'hi' ? 'धन्यवाद! आपकी अपॉइंटमेंट नए डॉक्टर के साथ अपडेट कर दी गई है।' : 'Thank you! Your appointment has been updated with the substitute doctor.')
          : (lang === 'hi' ? 'ठीक है, डॉक्टर बदलाव अनुरोध अस्वीकार कर दिया गया है। हमारी रिसेप्शन टीम आपसे संपर्क करेगी।' : 'Understood. The doctor substitution request was declined; reception can help arrange another time.');
        return { reply, patientId: context.patient?.id ?? null, summary: accept ? 'Substitution accepted' : 'Substitution rejected', language: lang };
      } catch {
        return { reply: COPY.staleMenu(lang), patientId: context.patient?.id ?? null, summary: 'Substitution stale', language: lang };
      }
    }

    if (optionId === 'menu:rebook') {
      return this.showRebookingOptions(params.tenantId, context.clinicName, context.patient?.id ?? null, lang, context.interactiveBookingEnabled, saveConversation);
    }

    // --- Phase B: Explicit confirmation to join the waiting list when no slots are free ---
    if (activeState === 'WAITLIST_PROMPT') {
      const picked = pickOption(rawText, data.options ?? [], optionId);
      if (picked?.id === 'wl:join' || rawText === '1') {
        const targetPatientId = data.bookingPatientId ?? context.patient?.id ?? null;
        if (!targetPatientId || !data.branchId || !data.date) {
          return this.handoverToReception(params.tenantId, params.phoneIndex, context.clinicName, context.clinicPhone, data.branchId, targetPatientId, lang, saveConversation);
        }
        const prefDate = new Date(`${data.date}T00:00:00.000Z`);
        const expiresAt = new Date(`${data.date}T23:59:59.000Z`);
        const added = await this.db.tenant(scope, async (tx) => {
          const dup = await tx.waitingListEntry.findFirst({
            where: {
              tenantId: params.tenantId,
              patientId: targetPatientId,
              branchId: data.branchId!,
              doctorProfileId: data.doctorId ?? null,
              preferredDate: prefDate,
              status: { in: ['WAITING', 'PAUSED', 'SLOT_AVAILABLE', 'OFFER_SENT'] },
            },
            select: { id: true },
          });
          if (dup) return { duplicate: true as const };
          await tx.waitingListEntry.create({
            data: {
              tenantId: params.tenantId,
              branchId: data.branchId!,
              doctorProfileId: data.doctorId ?? null,
              patientId: targetPatientId,
              preferredDate: prefDate,
              preferredTimeWindow: 'ANY',
              preferredLanguage: lang,
              status: 'WAITING',
              priority: 'NORMAL',
              source: 'WHATSAPP',
              expiresAt,
            },
          });
          return { duplicate: false as const };
        });
        await saveConversation('IDLE', {}, targetPatientId);
        const dateLabel = formatWhatsappDate(data.date, lang);
        const reply = added.duplicate
          ? (lang === 'hi'
            ? `आप ${dateLabel} के लिए पहले से वेटिंग लिस्ट में शामिल हैं। स्लॉट खाली होते ही हम आपको सूचित करेंगे।`
            : `You are already on the waiting list for ${dateLabel}. We will notify you if a slot opens up.`)
          : (lang === 'hi'
            ? `आपको ${dateLabel} के लिए ${data.doctorName ?? 'डॉक्टर'} की वेटिंग लिस्ट में जोड़ दिया गया है। स्लॉट उपलब्ध होते ही हम आपको व्हाट्सएप पर सूचित करेंगे।`
            : `You have been added to the waiting list for ${data.doctorName ?? 'your doctor'} on ${dateLabel}. We will notify you when a slot opens up.`);
        return { reply, patientId: targetPatientId, summary: 'Joined waiting list', language: lang };
      }
      if (picked?.id === 'wl:other' || rawText === '2') {
        return this.startBooking(params.tenantId, context.clinicName, context.timezone, context.patient?.id ?? null, lang, context.interactiveBookingEnabled, now, saveConversation, 0, data);
      }
      if (picked?.id === 'menu:reception' || rawText === '3') {
        return this.handoverToReception(params.tenantId, params.phoneIndex, context.clinicName, context.clinicPhone, data.branchId, context.patient?.id ?? null, lang, saveConversation);
      }
      return this.repromptCurrent(activeState, data, lang, context.interactiveBookingEnabled, context.patient?.id ?? null, COPY.invalidChoice(lang));
    }

    if (optionId === 'appt:past') {
      return this.handlePastAppointments(params.tenantId, context.clinicName, context.clinicPhone, context.timezone, context.patientsOnPhone, context.verifiedPatients, data.apptPatientId ?? null, lang, context.interactiveBookingEnabled, now, 0, saveConversation);
    }

    if (optionId === 'confirm:change' || optionId === 'resched:change') {
      if (data.branchId && data.doctorId && data.date) {
        const nextState = optionId === 'resched:change' ? 'RESCHEDULE_SLOT' : 'SELECT_SLOT';
        return this.promptSlots(
          params.tenantId,
          data.branchId,
          data.branchName ?? 'Clinic',
          data.doctorId,
          data.doctorName ?? 'Doctor',
          data.date,
          context.timezone,
          context.patient?.id ?? null,
          lang,
          context.interactiveBookingEnabled,
          nextState,
          data,
          saveConversation,
          0,
        );
      }
      return this.startBooking(params.tenantId, context.clinicName, context.timezone, context.patient?.id ?? null, lang, context.interactiveBookingEnabled, now, saveConversation, 0);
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
      const menuPicked = pickOption(rawText, data.options ?? [], optionId);
      if (menuPicked?.id === 'menu:book' || rawText === '1') {
        return beginBookWithIdentity();
      }
      if (menuPicked?.id === 'menu:appointments' || rawText === '2') {
        return this.handleMyAppointments(params.tenantId, context.clinicName, context.clinicPhone, context.timezone, context.patientsOnPhone, context.verifiedPatients, null, context.suppressedReason, context.hasPublishedNotice, lang, context.interactiveBookingEnabled, now, 'VIEW', saveConversation);
      }
      if (menuPicked?.id === 'menu:reschedule' || rawText === '3') {
        return this.handleMyAppointments(params.tenantId, context.clinicName, context.clinicPhone, context.timezone, context.patientsOnPhone, context.verifiedPatients, null, context.suppressedReason, context.hasPublishedNotice, lang, context.interactiveBookingEnabled, now, 'RESCHEDULE', saveConversation);
      }
      if (menuPicked?.id === 'menu:cancel' || rawText === '4') {
        return this.handleMyAppointments(params.tenantId, context.clinicName, context.clinicPhone, context.timezone, context.patientsOnPhone, context.verifiedPatients, null, context.suppressedReason, context.hasPublishedNotice, lang, context.interactiveBookingEnabled, now, 'CANCEL', saveConversation);
      }
      if (menuPicked?.id === 'menu:reception' || rawText === '5') {
        return this.handoverToReception(params.tenantId, params.phoneIndex, context.clinicName, context.clinicPhone, data.branchId, context.patient?.id ?? null, lang, saveConversation, { state: activeState, data });
      }
      if (menuPicked?.id === 'menu:language' || rawText === '6') {
        return showLanguagePrompt();
      }
      if (menuPicked?.id === 'menu:info' || rawText === '7') {
        return this.showInfoMenu(context.clinicName, context.patient?.id ?? null, lang, context.interactiveBookingEnabled, saveConversation);
      }
      if (menuPicked?.id === 'menu:rebook' || rawText === '8') {
        return this.showRebookingOptions(params.tenantId, context.clinicName, context.patient?.id ?? null, lang, context.interactiveBookingEnabled, saveConversation);
      }
      return showMainMenu(rawText ? COPY.invalidChoice(lang) : undefined, lang);
    }

    // --- Phase C: Quick Rebooking selector ---
    if (activeState === 'REBOOK_SELECT') {
      const picked = pickOption(rawText, data.options ?? [], optionId);
      if (!picked || picked.id === 'rebook:other') {
        return beginBookWithIdentity();
      }
      if (picked.id === 'appt_action:back' || rawText === '0') {
        return showMainMenu(undefined, lang);
      }
      if (picked.id.startsWith('rebookdoc:')) {
        const [, docId, branchId] = picked.id.split(':');
        return this.promptDates(
          params.tenantId,
          branchId,
          picked.description ?? context.clinicName,
          docId,
          picked.title,
          context.timezone,
          context.patient?.id ?? null,
          lang,
          context.interactiveBookingEnabled,
          now,
          'SELECT_DATE',
          { bookingPatientId: context.patient?.id ?? undefined },
          saveConversation,
          0,
        );
      }
      return showMainMenu(COPY.staleMenu(lang), lang);
    }

    // --- Feature 4: Clinic & Doctor Information states ---
    if (activeState === 'INFO_MENU') {
      const picked = pickOption(rawText, data.options ?? [], optionId);
      if (picked?.id === 'info:clinic' || rawText === '1') {
        return this.showClinicInfoFlow(params.tenantId, context.clinicName, context.clinicPhone, context.clinicAddress, context.timezone, context.patient?.id ?? null, lang, context.interactiveBookingEnabled, now, saveConversation);
      }
      if (picked?.id === 'info:doctors' || rawText === '2') {
        return this.showDoctorInfoFlow(params.tenantId, context.clinicName, context.clinicPhone, context.clinicAddress, context.timezone, null, null, context.patient?.id ?? null, lang, context.interactiveBookingEnabled, now, saveConversation);
      }
      if (picked?.id === 'menu:book' || rawText === '3') {
        return beginBookWithIdentity();
      }
      return this.showInfoMenu(context.clinicName, context.patient?.id ?? null, lang, context.interactiveBookingEnabled, saveConversation, COPY.invalidChoice(lang));
    }

    if (activeState === 'INFO_SELECT_BRANCH') {
      const picked = pickOption(rawText, data.options ?? [], optionId);
      if (!picked || !picked.id.startsWith('infobr:')) {
        return this.repromptCurrent(activeState, data, lang, context.interactiveBookingEnabled, context.patient?.id ?? null, COPY.invalidChoice(lang));
      }
      const branchId = picked.id.replace(/^infobr:/, '');
      const branches = await this.db.tenant(scope, (tx) =>
        loadActiveBranchesInfo(tx, params.tenantId, context.clinicPhone, context.clinicAddress, context.timezone, now, lang),
      );
      const branch = branches.find((b) => b.id === branchId);
      if (!branch) return showMainMenu(COPY.staleMenu(lang), lang);
      if (data.infoBranchId === '__doctors__') {
        return this.showDoctorInfoFlow(params.tenantId, context.clinicName, context.clinicPhone, context.clinicAddress, context.timezone, branch.id, branch.name, context.patient?.id ?? null, lang, context.interactiveBookingEnabled, now, saveConversation);
      }
      const text = formatBranchInfoText(context.clinicName, branch, lang);
      const actions: InteractiveOptionSpec[] = lang === 'hi'
        ? [
            { id: 'info:doctors', title: 'यहाँ के डॉक्टर देखें' },
            { id: 'menu:book', title: 'अपॉइंटमेंट बुक करें' },
            { id: 'appt_action:back', title: 'मुख्य मेनू' },
          ]
        : [
            { id: 'info:doctors', title: 'View Doctors' },
            { id: 'menu:book', title: 'Book Appointment' },
            { id: 'appt_action:back', title: 'Main Menu' },
          ];
      const prompt = buildInteractivePrompt(text, actions, lang, { preferButtons: true });
      await saveConversation('INFO_MENU', { infoBranchId: branch.id, infoBranchName: branch.name, options: prompt.interactive.options }, context.patient?.id ?? null, { workflowType: 'CLINIC_INFORMATION' });
      return {
        reply: prompt.text,
        interactive: context.interactiveBookingEnabled ? prompt.interactive : undefined,
        patientId: context.patient?.id ?? null,
        summary: `Clinic info (${branch.name})`,
        language: lang,
      };
    }

    if (activeState === 'INFO_SELECT_DOCTOR') {
      const picked = pickOption(rawText, data.options ?? [], optionId);
      if (!picked || !picked.id.startsWith('infodoc:')) {
        return this.repromptCurrent(activeState, data, lang, context.interactiveBookingEnabled, context.patient?.id ?? null, COPY.invalidChoice(lang));
      }
      const docId = picked.id.replace(/^infodoc:/, '');
      const docs = await this.db.tenant(scope, (tx) => loadBranchDoctorsInfo(tx, params.tenantId, data.infoBranchId ?? null, lang));
      const doc = docs.find((d) => d.id === docId);
      if (!doc) return showMainMenu(COPY.staleMenu(lang), lang);
      const text = formatDoctorInfoText(context.clinicName, doc, data.infoBranchName ?? null, lang);
      const actions: InteractiveOptionSpec[] = lang === 'hi'
        ? [
            { id: 'menu:book', title: 'अपॉइंटमेंट बुक करें' },
            { id: 'appt_action:back', title: 'मुख्य मेनू' },
          ]
        : [
            { id: 'menu:book', title: 'Book Appointment' },
            { id: 'appt_action:back', title: 'Main Menu' },
          ];
      const prompt = buildInteractivePrompt(text, actions, lang, { preferButtons: true });
      await saveConversation('INFO_DOCTOR_DETAIL', { infoBranchId: data.infoBranchId, infoBranchName: data.infoBranchName, infoDoctorId: doc.id, options: prompt.interactive.options }, context.patient?.id ?? null, { workflowType: 'DOCTOR_INFORMATION' });
      return {
        reply: prompt.text,
        interactive: context.interactiveBookingEnabled ? prompt.interactive : undefined,
        patientId: context.patient?.id ?? null,
        summary: `Doctor info (${doc.displayName})`,
        language: lang,
      };
    }

    if (activeState === 'INFO_DOCTOR_DETAIL') {
      const picked = pickOption(rawText, data.options ?? [], optionId);
      if (picked?.id === 'menu:book' || rawText === '1') {
        return beginBookWithIdentity();
      }
      return showMainMenu(undefined, lang);
    }

    // --- Feature 3: Family-member appointment selector & Previous Appointments pagination ---
    if (activeState === 'SELECT_APPT_PATIENT') {
      const picked = pickOption(rawText, data.options ?? [], optionId);
      if (!picked || !picked.id.startsWith('apptpat:')) {
        return this.repromptCurrent(activeState, data, lang, context.interactiveBookingEnabled, context.patient?.id ?? null, COPY.invalidChoice(lang));
      }
      const chosenId = picked.id.replace(/^apptpat:/, '');
      const chosen = context.verifiedPatients.find((p) => p.id === chosenId);
      if (!chosen) return showMainMenu(COPY.staleMenu(lang), lang);
      return this.handleMyAppointments(params.tenantId, context.clinicName, context.clinicPhone, context.timezone, context.patientsOnPhone, context.verifiedPatients, chosen.id, context.suppressedReason, context.hasPublishedNotice, lang, context.interactiveBookingEnabled, now, data.intent ?? 'VIEW', saveConversation);
    }

    if (activeState === 'SELECT_PAST_APPOINTMENT') {
      const picked = pickOption(rawText, data.options ?? [], optionId);
      if (picked?.id === 'page:next' || picked?.id === 'page:prev') {
        const nextPage = Math.max(0, (data.page ?? 0) + (picked.id === 'page:next' ? 1 : -1));
        return this.handlePastAppointments(params.tenantId, context.clinicName, context.clinicPhone, context.timezone, context.patientsOnPhone, context.verifiedPatients, data.apptPatientId ?? null, lang, context.interactiveBookingEnabled, now, nextPage, saveConversation);
      }
      if (picked?.id === 'appt_action:back' || rawText === '0') {
        return showMainMenu(undefined, lang);
      }
      return showMainMenu(undefined, lang);
    }

    // --- State: SELECT_PATIENT (verified contact number shows minimal name + relationship list) ---
    if (activeState === 'SELECT_PATIENT') {
      const picked = pickOption(rawText, data.options ?? [], optionId);
      if (!picked) {
        return this.repromptCurrent(activeState, data, lang, context.interactiveBookingEnabled, context.patient?.id ?? null, COPY.invalidChoice(lang));
      }
      if (picked.id === 'page:next' || picked.id === 'page:prev') {
        const nextPage = (data.page ?? 0) + (picked.id === 'page:next' ? 1 : -1);
        const heading = lang === 'hi'
          ? 'इस मोबाइल नंबर से पहले से निम्न मरीज रजिस्टर हैं। आप किसके लिए अपॉइंटमेंट बुक करना चाहते हैं?'
          : 'Patients are already registered with this mobile number. Please select who the appointment is for.';
        return this.renderPaginatedState('SELECT_PATIENT', heading, data.allOptions ?? data.options ?? [], nextPage, data, context.patient?.id ?? null, lang, context.interactiveBookingEnabled, saveConversation);
      }
      if (picked.id === 'patient:new') {
        return this.promptFamilyName(context.patient?.id ?? null, lang, saveConversation);
      }
      const chosenId = picked.id.replace(/^patient:/, '');
      // Strictly verify the chosen patient belongs to this tenant, is linked to this phone, AND is verified.
      const chosen = context.verifiedPatients.find((p) => p.id === chosenId);
      if (!chosen) {
        return showMainMenu(COPY.staleMenu(lang), lang);
      }
      return this.proceedOrBlockDuplicateForPatient({
        tenantId: params.tenantId,
        clinicName: context.clinicName,
        clinicPhone: context.clinicPhone,
        timezone: context.timezone,
        selectedPatient: chosen,
        patientsOnPhoneCount: context.patientsOnPhone.length,
        hasVerifiedNumber: context.hasVerifiedNumber,
        lang,
        interactive: context.interactiveBookingEnabled,
        now,
        saveConversation,
      });
    }

    // --- State: SELECT_BOOKING_TARGET (unverified contact number never discloses registered names) ---
    if (activeState === 'SELECT_BOOKING_TARGET') {
      const picked = pickOption(rawText, data.options ?? [], optionId);
      if (!picked) {
        return this.repromptCurrent(activeState, data, lang, context.interactiveBookingEnabled, context.patient?.id ?? null, COPY.invalidChoice(lang));
      }
      if (picked.id === 'target:family' || rawText === '2') {
        return this.promptFamilyName(context.patient?.id ?? null, lang, saveConversation);
      }
      if (picked.id === 'target:self' || rawText === '1') {
        if (context.patient) {
          return this.proceedOrBlockDuplicateForPatient({
            tenantId: params.tenantId,
            clinicName: context.clinicName,
            clinicPhone: context.clinicPhone,
            timezone: context.timezone,
            selectedPatient: context.patient,
            patientsOnPhoneCount: context.patientsOnPhone.length,
            hasVerifiedNumber: context.hasVerifiedNumber,
            lang,
            interactive: context.interactiveBookingEnabled,
            now,
            saveConversation,
          });
        }
        return this.startBooking(params.tenantId, context.clinicName, context.timezone, null, lang, context.interactiveBookingEnabled, now, saveConversation, 0, { familyRelationship: 'SELF' });
      }
      return this.repromptCurrent(activeState, data, lang, context.interactiveBookingEnabled, context.patient?.id ?? null, COPY.invalidChoice(lang));
    }

    // --- State: FAMILY_NAME ---
    if (activeState === 'FAMILY_NAME') {
      const name = normalizePatientName(rawText);
      if (!name) {
        return {
          reply: COPY.invalidName(lang),
          patientId: context.patient?.id ?? null,
          summary: 'Invalid family member name',
          language: lang,
        };
      }
      const relOptions: InteractiveOptionSpec[] = (['FATHER', 'MOTHER', 'SPOUSE', 'CHILD', 'OTHER'] as const).map((rel) => ({
        id: `rel:${rel}`,
        title: relationshipLabel(rel, lang),
      }));
      const heading = lang === 'hi'
        ? `${name} का व्हाट्सएप नंबर धारक से क्या रिश्ता है?`
        : `What is ${name}'s relationship with the WhatsApp number owner?`;
      const prompt = buildInteractivePrompt(heading, relOptions, lang);
      await saveConversation(
        'FAMILY_RELATIONSHIP',
        {
          patientName: name,
          isNewFamilyMember: true,
          contactOwnerPatientId: context.patient?.id,
          options: prompt.interactive.options,
        },
        context.patient?.id ?? null,
      );
      return {
        reply: prompt.text,
        interactive: context.interactiveBookingEnabled ? prompt.interactive : undefined,
        patientId: context.patient?.id ?? null,
        summary: 'Prompt family relationship',
        language: lang,
      };
    }

    // --- State: FAMILY_RELATIONSHIP ---
    if (activeState === 'FAMILY_RELATIONSHIP') {
      const picked = pickOption(rawText, data.options ?? [], optionId);
      if (!picked || !picked.id.startsWith('rel:') || !data.patientName) {
        return this.repromptCurrent(activeState, data, lang, context.interactiveBookingEnabled, context.patient?.id ?? null, COPY.invalidChoice(lang));
      }
      const rel = picked.id.replace(/^rel:/, '') as FamilyRelationship;
      const matches = await this.db.tenant(scope, (tx) =>
        this.patients.findMatchingPatientsByPhoneAndName(tx, params.tenantId, params.phoneIndex, data.patientName!),
      );
      if (matches.length >= 2) {
        await saveConversation('FAMILY_DISAMBIGUATE', { ...data, familyRelationship: rel }, context.patient?.id ?? null);
        return {
          reply: lang === 'hi'
            ? 'इस नाम से एक से अधिक मरीज रिकॉर्ड मिले हैं। सही पहचान के लिए कृपया जन्म तिथि लिखें (उदाहरण: 1965-04-20) या रिसेप्शन के लिए 0 लिखें।'
            : 'More than one patient record has this name. To match safely, please enter the patient\'s date of birth (YYYY-MM-DD), or reply 0 for main menu.',
          patientId: context.patient?.id ?? null,
          summary: 'Disambiguate same-name family member',
          language: lang,
        };
      }
      if (matches.length === 1) {
        const matched = matches[0];
        const sameOrUnsetRel = !matched.familyRelationship || matched.familyRelationship === rel;
        if (sameOrUnsetRel && matched.isVerified) {
          return this.proceedOrBlockDuplicateForPatient({
            tenantId: params.tenantId,
            clinicName: context.clinicName,
            clinicPhone: context.clinicPhone,
            timezone: context.timezone,
            selectedPatient: matched,
            patientsOnPhoneCount: context.patientsOnPhone.length,
            hasVerifiedNumber: context.hasVerifiedNumber,
            lang,
            interactive: context.interactiveBookingEnabled,
            now,
            saveConversation,
          });
        }
        // Unverified or conflicting relationship on same name: do NOT assume or merge silently.
        await saveConversation('FAMILY_DISAMBIGUATE', { ...data, familyRelationship: rel }, context.patient?.id ?? null);
        return {
          reply: lang === 'hi'
            ? 'इसी नाम का एक रिकॉर्ड पहले से मौजूद है। सही पहचान के लिए कृपया जन्म तिथि लिखें (YYYY-MM-DD) या अलग नाम/रिसेप्शन सहायता का उपयोग करें।'
            : 'A record with this same name already exists. To avoid mixing records, please enter the date of birth (YYYY-MM-DD), or reply 0 for reception assistance.',
          patientId: context.patient?.id ?? null,
          summary: 'Disambiguate existing same-name patient',
          language: lang,
        };
      }
      // Zero matches: proceed cleanly to create a separate family-member patient record on confirmation.
      return this.startBooking(
        params.tenantId,
        context.clinicName,
        context.timezone,
        context.patient?.id ?? null,
        lang,
        context.interactiveBookingEnabled,
        now,
        saveConversation,
        0,
        {
          patientName: data.patientName,
          isNewFamilyMember: true,
          familyRelationship: rel,
          contactOwnerPatientId: context.patient?.id,
        },
      );
    }

    // --- State: FAMILY_DISAMBIGUATE ---
    if (activeState === 'FAMILY_DISAMBIGUATE') {
      const dob = rawText.match(/^(\d{4})-(\d{2})-(\d{2})$/)
        ? rawText
        : (() => {
            const m = rawText.match(/^(\d{2})-(\d{2})-(\d{4})$/);
            return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
          })();
      if (!dob) {
        return this.handoverToReception(params.tenantId, params.phoneIndex, context.clinicName, context.clinicPhone, data.branchId, context.patient?.id ?? null, lang, saveConversation);
      }
      const matches = await this.db.tenant(scope, (tx) =>
        this.patients.findMatchingPatientsByPhoneAndName(tx, params.tenantId, params.phoneIndex, data.patientName ?? ''),
      );
      const dobMatches = matches.filter((m) => m.dateOfBirth && m.dateOfBirth.toISOString().slice(0, 10) === dob);
      if (dobMatches.length === 1) {
        return this.proceedOrBlockDuplicateForPatient({
          tenantId: params.tenantId,
          clinicName: context.clinicName,
          clinicPhone: context.clinicPhone,
          timezone: context.timezone,
          selectedPatient: dobMatches[0],
          patientsOnPhoneCount: context.patientsOnPhone.length,
          hasVerifiedNumber: context.hasVerifiedNumber,
          lang,
          interactive: context.interactiveBookingEnabled,
          now,
          saveConversation,
        });
      }
      if (dobMatches.length === 0) {
        // Distinct DOB from existing same-name patient(s): safe to register as a separate family member without merging!
        return this.startBooking(
          params.tenantId,
          context.clinicName,
          context.timezone,
          context.patient?.id ?? null,
          lang,
          context.interactiveBookingEnabled,
          now,
          saveConversation,
          0,
          {
            patientName: data.patientName,
            isNewFamilyMember: true,
            familyRelationship: data.familyRelationship ?? 'OTHER',
            dateOfBirth: dob,
            contactOwnerPatientId: context.patient?.id,
          },
        );
      }
      return this.handoverToReception(params.tenantId, params.phoneIndex, context.clinicName, context.clinicPhone, data.branchId, context.patient?.id ?? null, lang, saveConversation);
    }

    // --- State: DUPLICATE_WARNING ---
    if (activeState === 'DUPLICATE_WARNING') {
      const picked = pickOption(rawText, data.options ?? [], optionId);
      if (picked?.id === 'dup:view' || rawText === '1') {
        return this.handleMyAppointments(
          params.tenantId,
          context.clinicName,
          context.clinicPhone,
          context.timezone,
          context.patientsOnPhone,
          context.verifiedPatients,
          data.bookingPatientId ?? null,
          context.suppressedReason,
          context.hasPublishedNotice,
          lang,
          context.interactiveBookingEnabled,
          now,
          'VIEW',
          saveConversation,
        );
      }
      if (picked?.id === 'dup:family' || rawText === '2') {
        return this.promptFamilyName(context.patient?.id ?? null, lang, saveConversation);
      }
      if (picked?.id === 'dup:select_other') {
        return this.beginPatientOrFamilyFlow(
          params.tenantId,
          context.clinicName,
          context.clinicPhone,
          context.timezone,
          context.patientsOnPhone,
          context.verifiedPatients,
          context.patient,
          lang,
          context.interactiveBookingEnabled,
          now,
          saveConversation,
        );
      }
      if (picked?.id === 'dup:reception' || rawText === '3') {
        return this.handoverToReception(params.tenantId, params.phoneIndex, context.clinicName, context.clinicPhone, data.branchId, context.patient?.id ?? null, lang, saveConversation);
      }
      if (picked?.id === 'dup:menu' || rawText === '4') {
        return showMainMenu(undefined, lang);
      }
      return this.repromptCurrent(activeState, data, lang, context.interactiveBookingEnabled, context.patient?.id ?? null, COPY.invalidChoice(lang));
    }

    // --- State: SELECT_BRANCH ---
    if (activeState === 'SELECT_BRANCH') {
      const picked = pickOption(rawText, data.options ?? [], optionId);
      if (!picked) {
        return this.repromptCurrent(activeState, data, lang, context.interactiveBookingEnabled, context.patient?.id ?? null, COPY.invalidChoice(lang));
      }
      if (picked.id === 'page:next' || picked.id === 'page:prev') {
        const nextPage = (data.page ?? 0) + (picked.id === 'page:next' ? 1 : -1);
        return this.renderPaginatedState(
          'SELECT_BRANCH',
          lang === 'hi' ? `${context.clinicName} की ब्रांच चुनें:` : `Please select a branch at ${context.clinicName}:`,
          data.allOptions ?? data.options ?? [],
          nextPage,
          data,
          context.patient?.id ?? null,
          lang,
          context.interactiveBookingEnabled,
          saveConversation,
        );
      }
      const branchId = picked.id.replace(/^branch:/, '');
      return this.promptDoctors(params.tenantId, branchId, picked.title, context.timezone, context.patient?.id ?? null, lang, context.interactiveBookingEnabled, now, data, saveConversation, 0);
    }

    // --- State: SELECT_DOCTOR ---
    if (activeState === 'SELECT_DOCTOR') {
      const picked = pickOption(rawText, data.options ?? [], optionId);
      if (!picked || !data.branchId) {
        return this.repromptCurrent(activeState, data, lang, context.interactiveBookingEnabled, context.patient?.id ?? null, COPY.invalidChoice(lang));
      }
      if (picked.id === 'page:next' || picked.id === 'page:prev') {
        const nextPage = (data.page ?? 0) + (picked.id === 'page:next' ? 1 : -1);
        return this.renderPaginatedState(
          'SELECT_DOCTOR',
          lang === 'hi' ? `${data.branchName ?? 'Clinic'} में डॉक्टर चुनें:` : `Choose a doctor at ${data.branchName ?? 'Clinic'}:`,
          data.allOptions ?? data.options ?? [],
          nextPage,
          data,
          context.patient?.id ?? null,
          lang,
          context.interactiveBookingEnabled,
          saveConversation,
        );
      }
      const doctorId = picked.id.replace(/^doctor:/, '');
      return this.promptDates(
        params.tenantId,
        data.branchId,
        data.branchName ?? 'Clinic',
        doctorId,
        picked.title,
        context.timezone,
        context.patient?.id ?? null,
        lang,
        context.interactiveBookingEnabled,
        now,
        'SELECT_DATE',
        data,
        saveConversation,
        0,
      );
    }

    // --- State: SELECT_DATE ---
    if (activeState === 'SELECT_DATE') {
      const picked = pickOption(rawText, data.options ?? [], optionId);
      if (!picked || !data.branchId || !data.doctorId) {
        return this.repromptCurrent(activeState, data, lang, context.interactiveBookingEnabled, context.patient?.id ?? null, COPY.invalidChoice(lang));
      }
      if (picked.id === 'page:next' || picked.id === 'page:prev') {
        const nextPage = (data.page ?? 0) + (picked.id === 'page:next' ? 1 : -1);
        return this.renderPaginatedState(
          'SELECT_DATE',
          lang === 'hi'
            ? `${data.branchName ?? 'Clinic'} में ${data.doctorName ?? 'Doctor'} के लिए उपलब्ध तारीखें:`
            : `Available dates for ${data.doctorName ?? 'Doctor'} at ${data.branchName ?? 'Clinic'}:`,
          data.allOptions ?? data.options ?? [],
          nextPage,
          data,
          context.patient?.id ?? null,
          lang,
          context.interactiveBookingEnabled,
          saveConversation,
        );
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
        0,
      );
    }

    // --- State: SELECT_SLOT ---
    if (activeState === 'SELECT_SLOT') {
      const picked = pickOption(rawText, data.options ?? [], optionId);
      if (!picked || !data.branchId || !data.doctorId || !data.date) {
        return this.repromptCurrent(activeState, data, lang, context.interactiveBookingEnabled, context.patient?.id ?? null, COPY.invalidChoice(lang));
      }
      if (picked.id === 'page:next' || picked.id === 'page:prev') {
        const nextPage = (data.page ?? 0) + (picked.id === 'page:next' ? 1 : -1);
        return this.renderPaginatedState(
          'SELECT_SLOT',
          lang === 'hi'
            ? `${formatWhatsappDate(data.date, lang)} को ${data.doctorName ?? 'Doctor'} के लिए उपलब्ध समय:`
            : `Available times on ${formatWhatsappDate(data.date, lang)} with ${data.doctorName ?? 'Doctor'}:`,
          data.allOptions ?? data.options ?? [],
          nextPage,
          data,
          context.patient?.id ?? null,
          lang,
          context.interactiveBookingEnabled,
          saveConversation,
        );
      }
      const startsAt = picked.id.replace(/^slot:/, '');
      const nextData: ConversationData = {
        ...data,
        branchId: data.branchId,
        branchName: data.branchName,
        doctorId: data.doctorId,
        doctorName: data.doctorName,
        date: data.date,
        startsAt,
        endsAt: picked.extra,
        slotLabel: picked.title,
        patientName: data.patientName ?? (!data.isNewFamilyMember ? context.patient?.fullName : undefined),
      };
      if (nextData.patientName) {
        const prompt = this.confirmPrompt(context.clinicName, nextData, context.timezone, lang, context.hasPublishedNotice);
        await saveConversation('CONFIRM', { ...nextData, options: prompt.interactive.options }, context.patient?.id ?? null);
        return {
          reply: prompt.text,
          interactive: context.interactiveBookingEnabled ? prompt.interactive : undefined,
          patientId: context.patient?.id ?? null,
          summary: 'Confirm booking summary',
          language: lang,
        };
      }
      await saveConversation('ENTER_NAME', nextData, null);
      return {
        reply: COPY.askName(lang, picked.title, formatWhatsappDate(data.date, lang), data.doctorName ?? ''),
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
      const prompt = this.confirmPrompt(context.clinicName, nextData, context.timezone, lang, context.hasPublishedNotice);
      await saveConversation('CONFIRM', { ...nextData, options: prompt.interactive.options }, context.patient?.id ?? null);
      return {
        reply: prompt.text,
        interactive: context.interactiveBookingEnabled ? prompt.interactive : undefined,
        patientId: context.patient?.id ?? null,
        summary: 'Confirm booking summary',
        language: lang,
      };
    }

    // --- State: CONFIRM ---
    if (activeState === 'CONFIRM') {
      if (rawText === '2' && !optionId) {
        if (data.branchId && data.doctorId && data.date) {
          return this.promptSlots(
            params.tenantId,
            data.branchId,
            data.branchName ?? 'Clinic',
            data.doctorId,
            data.doctorName ?? 'Doctor',
            data.date,
            context.timezone,
            context.patient?.id ?? null,
            lang,
            context.interactiveBookingEnabled,
            'SELECT_SLOT',
            data,
            saveConversation,
            0,
          );
        }
        return this.startBooking(params.tenantId, context.clinicName, context.timezone, context.patient?.id ?? null, lang, context.interactiveBookingEnabled, now, saveConversation, 0);
      }
      if (rawText === '3' && !optionId) {
        return showMainMenu(COPY.flowCancelled(lang), lang);
      }
      if (!(optionId === 'confirm:yes' || /^(confirm|yes|y|ok|1|हाँ|कन्फर्म)$/i.test(rawText))) {
        const prompt = this.confirmPrompt(context.clinicName, data, context.timezone, lang, context.hasPublishedNotice, COPY.invalidChoice(lang));
        return {
          reply: prompt.text,
          interactive: context.interactiveBookingEnabled ? prompt.interactive : undefined,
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
        let resolved: { patientId: string; fullName: string; created: boolean };
        if (data.bookingPatientId) {
          const bound = await tx.patient.findFirst({
            where: {
              id: data.bookingPatientId,
              tenantId: params.tenantId,
              phoneIndex: params.phoneIndex,
              erasedAt: null,
              isActive: true,
              mergedIntoId: null,
            },
            select: { id: true, fullName: true },
          });
          if (!bound) {
            throw AppError.conflict('INVALID_PATIENT', 'Selected patient record is no longer linked to this number.');
          }
          resolved = { patientId: bound.id, fullName: bound.fullName, created: false };
        } else if (data.isNewFamilyMember) {
          resolved = await this.patients.createFamilyMemberFromWhatsapp({
            tx,
            tenantId: params.tenantId,
            cipher,
            fromPhone: normalizedPhone,
            phoneIndex: params.phoneIndex,
            fullName: data.patientName!,
            familyRelationship: data.familyRelationship ?? 'OTHER',
            dateOfBirth: data.dateOfBirth ?? null,
            contactOwnerPatientId: data.contactOwnerPatientId ?? context.patient?.id ?? null,
          });
        } else if (context.patient) {
          resolved = { patientId: context.patient.id, fullName: context.patient.fullName, created: false };
        } else {
          resolved = await this.patients.createFamilyMemberFromWhatsapp({
            tx,
            tenantId: params.tenantId,
            cipher,
            fromPhone: normalizedPhone,
            phoneIndex: params.phoneIndex,
            fullName: data.patientName!,
            familyRelationship: 'SELF',
          });
        }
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

      const idempotencyKey = shortIdemKey('wa-book', `${context.conversation?.id ?? params.phoneIndex}:${data.bookingAttemptId ?? 'default'}:${patientId}:${data.doctorId}:${data.branchId}:${data.startsAt}`);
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
            + `${lang === 'hi' ? 'क्लिनिक' : 'Clinic'}: ${context.clinicName}\n`
            + `${lang === 'hi' ? 'ब्रांच' : 'Branch'}: ${booked.branchName}\n`
            + `${lang === 'hi' ? 'डॉक्टर' : 'Doctor'}: ${booked.doctorName}\n`
            + `${lang === 'hi' ? 'तारीख' : 'Date'}: ${dateLabel}\n`
            + `${lang === 'hi' ? 'समय' : 'Time'}: ${timeLabel}\n`
            + `${consentNote}\n`
            + footer,
          patientId,
          appointmentId: booked.id,
          notificationSync: {
            appointmentId: booked.id,
            statusLogId: (booked as { statusLogId?: string }).statusLogId,
            eventType: booked.status === 'CONFIRMED' ? 'appointment.confirmed' : 'appointment.requested',
          },
          summary: `Booked ${booked.appointmentNumber} (${booked.status})`,
          language: lang,
        };
      } catch (err) {
        if (err instanceof AppError && err.code === 'DUPLICATE_ACTIVE_APPOINTMENT') {
          const existing = (err.details as { existingAppointment?: { id: string; appointmentNumber: string; status: string; startsAt: string; branchName: string; doctorName: string } } | undefined)?.existingAppointment;
          if (existing) {
            return this.showDuplicateBookingWarning({
              tenantId: params.tenantId,
              clinicName: context.clinicName,
              clinicPhone: context.clinicPhone,
              timezone: context.timezone,
              selectedPatientId: patientId,
              selectedPatientVerified: Boolean(data.bookingPatientVerified || context.verifiedPatients.some((p) => p.id === patientId)),
              patientsOnPhoneCount: context.patientsOnPhone.length,
              hasVerifiedNumber: context.hasVerifiedNumber,
              existingAppointment: {
                id: existing.id,
                appointmentNumber: existing.appointmentNumber,
                status: existing.status,
                startsAt: new Date(existing.startsAt),
                branchName: existing.branchName,
                doctorName: existing.doctorName,
              },
              lang,
              interactive: context.interactiveBookingEnabled,
              saveConversation,
            });
          }
        }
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
            0,
            err.code === 'SLOT_TAKEN' ? COPY.slotTaken(lang) : COPY.calendarUnavailable(lang),
          );
        }
        this.logger.error(`WhatsApp booking transaction failed: ${sanitizeWhatsappError((err as Error).message || 'db_error')}`);
        await saveConversation('IDLE', {}, patientId, { language: explicitLang });
        return {
          reply: COPY.bookingFailed(lang),
          patientId,
          summary: 'Booking failed safely',
          language: lang,
        };
      }
    }

    // --- State: SELECT_APPOINTMENT ---
    if (activeState === 'SELECT_APPOINTMENT') {
      const picked = pickOption(rawText, data.options ?? [], optionId);
      if (picked?.id === 'appt:past') {
        return this.handlePastAppointments(params.tenantId, context.clinicName, context.clinicPhone, context.timezone, context.patientsOnPhone, context.verifiedPatients, data.apptPatientId ?? null, lang, context.interactiveBookingEnabled, now, 0, saveConversation);
      }
      if (!picked || !context.patient) {
        return this.repromptCurrent(activeState, data, lang, context.interactiveBookingEnabled, context.patient?.id ?? null, COPY.invalidChoice(lang));
      }
      const appointmentId = picked.id.replace(/^appt:/, '');
      const eligibleIds = context.patientsOnPhone.length > 1
        ? context.verifiedPatients.map((p) => p.id)
        : context.patientsOnPhone.map((p) => p.id);
      const appt = eligibleIds.length > 0
        ? await this.db.tenant(scope, (tx) =>
            tx.appointment.findFirst({
              where: {
                id: appointmentId,
                tenantId: params.tenantId,
                patientId: { in: eligibleIds },
              },
              select: {
                id: true,
                patientId: true,
                appointmentNumber: true,
                status: true,
                startsAt: true,
                endsAt: true,
                rescheduleCount: true,
                branchId: true,
                doctorProfileId: true,
                branch: { select: { name: true } },
                doctorProfile: { select: { membership: { select: { displayName: true } } } },
              },
            }),
          )
        : null;
      if (!appt) {
        return showMainMenu(COPY.staleMenu(lang), lang);
      }
      const nextData: ConversationData = {
        selectedAppointmentId: appt.id,
        selectedAppointmentPatientId: appt.patientId,
        selectedAppointmentNumber: appt.appointmentNumber,
        selectedAppointmentStatus: appt.status,
        selectedAppointmentStartsAt: appt.startsAt.toISOString(),
        selectedAppointmentEndsAt: appt.endsAt.toISOString(),
        originalBranchId: appt.branchId,
        originalBranchName: appt.branch.name,
        originalDoctorId: appt.doctorProfileId,
        originalDoctorName: appt.doctorProfile.membership.displayName,
        branchId: appt.branchId,
        branchName: appt.branch.name,
        doctorId: appt.doctorProfileId,
        doctorName: appt.doctorProfile.membership.displayName,
        intent: data.intent,
      };
      if (data.intent === 'RESCHEDULE') {
        return this.beginReschedule(
          params.tenantId,
          context.clinicName,
          context.timezone,
          context.settings,
          appt.rescheduleCount,
          nextData,
          appt.patientId,
          lang,
          context.interactiveBookingEnabled,
          now,
          saveConversation,
        );
      }
      if (data.intent === 'CANCEL') {
        return this.beginCancel(
          context.settings,
          appt.status,
          appt.startsAt,
          nextData,
          context.timezone,
          appt.patientId,
          lang,
          context.interactiveBookingEnabled,
          now,
          saveConversation,
        );
      }
      return this.showAppointmentActions(context.clinicName, nextData, context.timezone, appt.patientId, lang, context.interactiveBookingEnabled, saveConversation);
    }

    // --- State: APPOINTMENT_ACTIONS ---
    if (activeState === 'APPOINTMENT_ACTIONS') {
      const actionPatientId = data.selectedAppointmentPatientId ?? context.patient?.id;
      if (!actionPatientId || !data.selectedAppointmentId || !data.branchId || !data.doctorId) {
        return showMainMenu(undefined, lang);
      }
      const picked = pickOption(rawText, data.options ?? [], optionId);
      if (picked?.id === 'appt_action:reschedule' || rawText === '1') {
        const appt = await this.db.tenant(scope, (tx) =>
          tx.appointment.findFirst({
            where: { id: data.selectedAppointmentId, tenantId: params.tenantId, patientId: actionPatientId },
            select: { rescheduleCount: true },
          }),
        );
        return this.beginReschedule(
          params.tenantId,
          context.clinicName,
          context.timezone,
          context.settings,
          appt?.rescheduleCount ?? 0,
          data,
          actionPatientId,
          lang,
          context.interactiveBookingEnabled,
          now,
          saveConversation,
        );
      }
      if (picked?.id === 'appt_action:cancel' || rawText === '2') {
        return this.beginCancel(
          context.settings,
          data.selectedAppointmentStatus ?? '',
          data.selectedAppointmentStartsAt ? new Date(data.selectedAppointmentStartsAt) : null,
          data,
          context.timezone,
          actionPatientId,
          lang,
          context.interactiveBookingEnabled,
          now,
          saveConversation,
        );
      }
      return showMainMenu(undefined, lang);
    }

    // --- State: RESCHEDULE_BRANCH ---
    if (activeState === 'RESCHEDULE_BRANCH') {
      const picked = pickOption(rawText, data.options ?? [], optionId);
      if (!picked || !data.selectedAppointmentId || !data.doctorId) {
        return this.repromptCurrent(activeState, data, lang, context.interactiveBookingEnabled, context.patient?.id ?? null, COPY.invalidChoice(lang));
      }
      if (picked.id === 'page:next' || picked.id === 'page:prev') {
        const nextPage = (data.page ?? 0) + (picked.id === 'page:next' ? 1 : -1);
        return this.renderPaginatedState(
          'RESCHEDULE_BRANCH',
          lang === 'hi' ? 'अपॉइंटमेंट के लिए ब्रांच चुनें:' : 'Select a branch for your rescheduled appointment:',
          data.allOptions ?? data.options ?? [],
          nextPage,
          data,
          context.patient?.id ?? null,
          lang,
          context.interactiveBookingEnabled,
          saveConversation,
        );
      }
      const nextBranchId = picked.id.replace(/^branch:/, '');
      return this.promptDates(
        params.tenantId,
        nextBranchId,
        picked.title,
        data.doctorId,
        data.doctorName ?? 'Doctor',
        context.timezone,
        context.patient?.id ?? null,
        lang,
        context.interactiveBookingEnabled,
        now,
        'RESCHEDULE_DATE',
        { ...data, branchId: nextBranchId, branchName: picked.title },
        saveConversation,
        0,
      );
    }

    // --- State: RESCHEDULE_DATE ---
    if (activeState === 'RESCHEDULE_DATE') {
      const picked = pickOption(rawText, data.options ?? [], optionId);
      if (!picked || !data.branchId || !data.doctorId || !data.selectedAppointmentId) {
        return this.repromptCurrent(activeState, data, lang, context.interactiveBookingEnabled, context.patient?.id ?? null, COPY.invalidChoice(lang));
      }
      if (picked.id === 'page:next' || picked.id === 'page:prev') {
        const nextPage = (data.page ?? 0) + (picked.id === 'page:next' ? 1 : -1);
        return this.renderPaginatedState(
          'RESCHEDULE_DATE',
          lang === 'hi'
            ? `${data.branchName ?? 'Clinic'} में ${data.doctorName ?? 'Doctor'} के लिए उपलब्ध तारीखें:`
            : `Available dates for ${data.doctorName ?? 'Doctor'} at ${data.branchName ?? 'Clinic'}:`,
          data.allOptions ?? data.options ?? [],
          nextPage,
          data,
          context.patient?.id ?? null,
          lang,
          context.interactiveBookingEnabled,
          saveConversation,
        );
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
        0,
      );
    }

    // --- State: RESCHEDULE_SLOT ---
    if (activeState === 'RESCHEDULE_SLOT') {
      const picked = pickOption(rawText, data.options ?? [], optionId);
      if (!picked || !data.branchId || !data.doctorId || !data.date || !data.selectedAppointmentId) {
        return this.repromptCurrent(activeState, data, lang, context.interactiveBookingEnabled, context.patient?.id ?? null, COPY.invalidChoice(lang));
      }
      if (picked.id === 'page:next' || picked.id === 'page:prev') {
        const nextPage = (data.page ?? 0) + (picked.id === 'page:next' ? 1 : -1);
        return this.renderPaginatedState(
          'RESCHEDULE_SLOT',
          lang === 'hi'
            ? `${formatWhatsappDate(data.date, lang)} को ${data.doctorName ?? 'Doctor'} के लिए उपलब्ध समय:`
            : `Available times on ${formatWhatsappDate(data.date, lang)} with ${data.doctorName ?? 'Doctor'}:`,
          data.allOptions ?? data.options ?? [],
          nextPage,
          data,
          context.patient?.id ?? null,
          lang,
          context.interactiveBookingEnabled,
          saveConversation,
        );
      }
      const startsAt = picked.id.replace(/^slot:/, '');
      const nextData: ConversationData = { ...data, startsAt, endsAt: picked.extra, slotLabel: picked.title };
      const oldWhen = data.selectedAppointmentStartsAt
        ? formatWhatsappDateTime(new Date(data.selectedAppointmentStartsAt), context.timezone, lang)
        : '';
      const newWhen = `${formatWhatsappDate(data.date, lang)} · ${picked.title}`;
      const options: InteractiveOptionSpec[] = lang === 'hi'
        ? [
            { id: 'resched:confirm', title: 'कन्फर्म करें' },
            { id: 'resched:change', title: 'समय बदलें' },
            { id: 'resched:back', title: 'रद्द करें' },
          ]
        : [
            { id: 'resched:confirm', title: 'Confirm' },
            { id: 'resched:change', title: 'Change time' },
            { id: 'resched:back', title: 'Cancel' },
          ];
      const heading = lang === 'hi'
        ? `कृपया अपॉइंटमेंट ${data.selectedAppointmentNumber} का नया समय कन्फर्म करें:\n\nपुराना: ${oldWhen} (${data.originalBranchName ?? data.branchName})\nनया: ${newWhen} (${data.branchName})\nडॉक्टर: ${data.doctorName}`
        : `Please confirm rescheduling ${data.selectedAppointmentNumber}:\n\nPrevious: ${oldWhen} (${data.originalBranchName ?? data.branchName})\nNew: ${newWhen} (${data.branchName})\nDoctor: ${data.doctorName}`;
      const prompt = buildInteractivePrompt(heading, options, lang, { preferButtons: true });
      await saveConversation('RESCHEDULE_CONFIRM', { ...nextData, options }, context.patient?.id ?? null);
      return {
        reply: prompt.text,
        interactive: context.interactiveBookingEnabled ? prompt.interactive : undefined,
        patientId: context.patient?.id ?? null,
        summary: 'Confirm reschedule',
        language: lang,
      };
    }

    // --- State: RESCHEDULE_CONFIRM ---
    if (activeState === 'RESCHEDULE_CONFIRM') {
      if (rawText === '2' && !optionId && data.branchId && data.doctorId && data.date) {
        return this.promptSlots(
          params.tenantId,
          data.branchId,
          data.branchName ?? 'Clinic',
          data.doctorId,
          data.doctorName ?? 'Doctor',
          data.date,
          context.timezone,
          context.patient?.id ?? null,
          lang,
          context.interactiveBookingEnabled,
          'RESCHEDULE_SLOT',
          data,
          saveConversation,
          0,
        );
      }
      if (!(optionId === 'resched:confirm' || /^(1|confirm|yes|हाँ|कन्फर्म)$/i.test(rawText))) {
        return showMainMenu(COPY.flowCancelled(lang), lang);
      }
      const reschedPatientId = data.selectedAppointmentPatientId ?? context.patient?.id;
      if (!reschedPatientId || !data.selectedAppointmentId || !data.branchId || !data.startsAt) {
        return showMainMenu(COPY.incompleteReset(lang), lang);
      }
      try {
        const oldInstant = data.selectedAppointmentStartsAt ? new Date(data.selectedAppointmentStartsAt) : null;
        const oldDate = oldInstant ? formatWhatsappDate(localDay(oldInstant, context.timezone), lang) : '';
        const oldTime = oldInstant ? formatWhatsappTime(oldInstant.toISOString(), context.timezone, lang) : '';
        const res = await this.lifecycle.rescheduleExternalBooking(params.tenantId, {
          appointmentId: data.selectedAppointmentId,
          patientId: reschedPatientId,
          branchId: data.branchId,
          startsAt: new Date(data.startsAt),
          idempotencyKey: shortIdemKey('wa-resched', `${context.conversation?.id ?? params.phoneIndex}:${data.selectedAppointmentId}:${data.branchId}:${data.startsAt}`),
        });
        await saveConversation('IDLE', {}, reschedPatientId);
        const msg = res.status === 'RESCHEDULE_REQUESTED' ? COPY.rescheduledPending(lang) : COPY.rescheduledDirect(lang);
        const newDate = formatWhatsappDate(localDay(new Date(res.startsAt), res.timezone), lang);
        const newTime = formatWhatsappTime(String(res.startsAt), res.timezone, lang);
        const replyBody = lang === 'hi'
          ? `${msg}\n\n`
            + `रेफ़रेंस: ${res.appointmentNumber}\n`
            + `पुरानी अपॉइंटमेंट: ${oldDate} को ${oldTime}\n`
            + `नई अपॉइंटमेंट: ${newDate} को ${newTime}\n`
            + `डॉक्टर: ${res.doctorName}\n`
            + `ब्रांच: ${res.branchName}\n`
            + `क्लिनिक: ${context.clinicName}`
          : `${msg}\n\n`
            + `Ref: ${res.appointmentNumber}\n`
            + `Previous appointment:\n${oldDate} at ${oldTime}\n\n`
            + `New appointment:\n${newDate} at ${newTime}\n\n`
            + `Doctor: ${res.doctorName}\n`
            + `Branch: ${res.branchName}\n`
            + `Clinic: ${context.clinicName}`;
        return {
          reply: replyBody,
          patientId: context.patient.id,
          appointmentId: res.id,
          notificationSync: {
            appointmentId: res.id,
            statusLogId: (res as { statusLogId?: string }).statusLogId,
            eventType: res.status === 'RESCHEDULE_REQUESTED' ? 'appointment.reschedule_requested' : 'appointment.rescheduled',
          },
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
            0,
            COPY.slotTaken(lang),
          );
        }
        this.logger.error(`WhatsApp reschedule failed: ${sanitizeWhatsappError((err as Error).message || 'db_error')}`);
        await saveConversation('IDLE', {}, context.patient.id);
        return { reply: COPY.bookingFailed(lang), patientId: context.patient.id, summary: 'Reschedule failed safely', language: lang };
      }
    }

    // --- State: CANCEL_REASON ---
    if (activeState === 'CANCEL_REASON') {
      if (!context.patient || !data.selectedAppointmentId) {
        return showMainMenu(undefined, lang);
      }
      const reason = normalizeCancelReason(rawText);
      if (!reason) {
        return { reply: COPY.invalidCancelReason(lang), patientId: context.patient.id, summary: 'Invalid cancel reason', language: lang };
      }
      return this.showCancelConfirm(
        { ...data, cancelReason: reason },
        context.timezone,
        context.patient.id,
        lang,
        context.interactiveBookingEnabled,
        saveConversation,
      );
    }

    // --- State: CANCEL_CONFIRM ---
    if (activeState === 'CANCEL_CONFIRM') {
      if (!(optionId === 'cancel:confirm' || /^(1|confirm|yes|हाँ|कन्फर्म)$/i.test(rawText))) {
        return showMainMenu(COPY.flowCancelled(lang), lang);
      }
      const cancelPatientId = data.selectedAppointmentPatientId ?? context.patient?.id;
      if (!cancelPatientId || !data.selectedAppointmentId) {
        return showMainMenu(COPY.incompleteReset(lang), lang);
      }
      try {
        const reason = data.cancelReason ?? 'Cancelled by patient via WhatsApp';
        const cancelled = await this.lifecycle.cancelExternalBooking(params.tenantId, {
          appointmentId: data.selectedAppointmentId,
          patientId: cancelPatientId,
          reason,
          idempotencyKey: shortIdemKey('wa-cancel', `${context.conversation?.id ?? params.phoneIndex}:${data.selectedAppointmentId}`),
        });
        await saveConversation('IDLE', {}, cancelPatientId);
        const dateLabel = formatWhatsappDate(localDay(new Date(cancelled.startsAt), cancelled.timezone), lang);
        const timeLabel = formatWhatsappTime(String(cancelled.startsAt), cancelled.timezone, lang);
        const replyBody = lang === 'hi'
          ? `${COPY.cancelledDone(lang)}\n\n`
            + `रेफ़रेंस: ${cancelled.appointmentNumber}\n`
            + `डॉक्टर: ${cancelled.doctorName}\n`
            + `तारीख: ${dateLabel}\n`
            + `समय: ${timeLabel}\n`
            + `कारण: ${reason}`
          : `${COPY.cancelledDone(lang)}\n\n`
            + `Ref: ${cancelled.appointmentNumber}\n`
            + `Doctor: ${cancelled.doctorName}\n`
            + `Date: ${dateLabel}\n`
            + `Time: ${timeLabel}\n`
            + `Reason: ${reason}`;
        return {
          reply: replyBody,
          patientId: context.patient.id,
          appointmentId: cancelled.id,
          notificationSync: {
            appointmentId: cancelled.id,
            statusLogId: (cancelled as { statusLogId?: string }).statusLogId,
            eventType: 'appointment.cancelled',
          },
          summary: `Cancelled ${cancelled.appointmentNumber}`,
          language: lang,
        };
      } catch (err) {
        if (err instanceof AppError && err.code === 'CANCEL_CUTOFF_PASSED') {
          await saveConversation('IDLE', {}, context.patient.id);
          return { reply: COPY.cancelCutoffPassed(lang), patientId: context.patient.id, summary: 'Cancel cutoff passed', language: lang };
        }
        if (err instanceof AppError && err.code === 'INVALID_TRANSITION') {
          await saveConversation('IDLE', {}, context.patient.id);
          return { reply: COPY.cannotCancelStatus(lang), patientId: context.patient.id, summary: 'Cannot cancel status', language: lang };
        }
        throw err;
      }
    }

    return showMainMenu(undefined, lang);
  }

  private repromptCurrent(
    state: ConversationState,
    data: ConversationData,
    lang: WhatsappLang,
    interactiveEnabled: boolean,
    patientId: string | null,
    prefix: string,
  ): BookingReply {
    const opts = data.options ?? [];
    const heading = state === 'SELECT_BRANCH'
      ? (lang === 'hi' ? 'कृपया ब्रांच चुनें:' : 'Please select a branch:')
      : state === 'SELECT_DOCTOR'
        ? (lang === 'hi' ? 'कृपया डॉक्टर चुनें:' : 'Please select a doctor:')
        : state === 'SELECT_DATE' || state === 'RESCHEDULE_DATE'
          ? (lang === 'hi' ? 'कृपया तारीख चुनें:' : 'Please select a date:')
          : state === 'SELECT_SLOT' || state === 'RESCHEDULE_SLOT'
            ? (lang === 'hi' ? 'कृपया समय चुनें:' : 'Please select a time slot:')
            : (lang === 'hi' ? 'कृपया एक विकल्प चुनें:' : 'Please select an option:');
    const prompt = buildInteractivePrompt(heading, opts, lang, { prefix, preferButtons: opts.length <= 3 });
    return {
      reply: prompt.text,
      interactive: interactiveEnabled ? prompt.interactive : undefined,
      patientId,
      summary: `Invalid selection (${state})`,
      language: lang,
    };
  }

  private async renderPaginatedState(
    state: ConversationState,
    heading: string,
    allOptions: InteractiveOptionSpec[],
    requestedPage: number,
    baseData: ConversationData,
    patientId: string | null,
    lang: WhatsappLang,
    interactiveEnabled: boolean,
    saveConversation: (s: ConversationState, d: ConversationData, p: string | null) => Promise<void>,
    opts?: { preferButtons?: boolean; prefix?: string },
  ): Promise<BookingReply> {
    const paged = paginateOptions(allOptions, requestedPage, PAGE_SIZE, lang);
    const prompt = buildInteractivePrompt(heading, paged.items, lang, {
      preferButtons: opts?.preferButtons && paged.totalPages === 1 && paged.items.length <= 3,
      prefix: opts?.prefix,
      page: paged.page,
      totalPages: paged.totalPages,
    });
    await saveConversation(
      state,
      { ...baseData, page: paged.page, allOptions, options: paged.items },
      patientId,
    );
    return {
      reply: prompt.text,
      interactive: interactiveEnabled ? prompt.interactive : undefined,
      patientId,
      summary: `State ${state} (page ${paged.page + 1}/${paged.totalPages})`,
      language: lang,
    };
  }

  private confirmPrompt(
    clinicName: string,
    data: ConversationData,
    timezone: string,
    lang: WhatsappLang,
    hasPublishedNotice: boolean,
    prefix?: string,
  ): { text: string; interactive: InteractivePromptSpec } {
    const dateLabel = data.date ? formatWhatsappDate(data.date, lang) : '';
    const timeLabel = data.startsAt ? formatWhatsappTime(data.startsAt, timezone, lang) : (data.slotLabel ?? '');
    const options: InteractiveOptionSpec[] = lang === 'hi'
      ? [
          { id: 'confirm:yes', title: 'कन्फर्म करें' },
          { id: 'confirm:change', title: 'समय बदलें' },
          { id: 'confirm:cancel', title: 'रद्द करें' },
        ]
      : [
          { id: 'confirm:yes', title: 'Confirm' },
          { id: 'confirm:change', title: 'Change time' },
          { id: 'confirm:cancel', title: 'Cancel' },
        ];
    const consentLine = hasPublishedNotice
      ? (lang === 'hi'
        ? '\nकन्फर्म करने पर आप इस अपॉइंटमेंट से जुड़े व्हाट्सएप संदेश प्राप्त करने की सहमति देते हैं। बंद करने के लिए STOP लिखें।'
        : '\nBy confirming, you agree to receive WhatsApp messages about this appointment. Reply STOP anytime to opt out.')
      : COPY.privacyNoticePending(lang);
    const heading = lang === 'hi'
      ? `कृपया अपनी अपॉइंटमेंट की जानकारी जांच लें:\n\n`
        + `क्लिनिक: ${clinicName}\n`
        + `ब्रांच: ${data.branchName}\n`
        + `डॉक्टर: ${data.doctorName}\n`
        + (data.patientName ? `मरीज: ${data.patientName}\n` : '')
        + `तारीख: ${dateLabel}\n`
        + `समय: ${timeLabel}\n`
        + `\nक्या आप अपॉइंटमेंट बुक करना चाहते हैं?`
        + consentLine
      : `Please review your appointment details:\n\n`
        + `Clinic: ${clinicName}\n`
        + `Location: ${data.branchName}\n`
        + `Doctor: ${data.doctorName}\n`
        + (data.patientName ? `Patient: ${data.patientName}\n` : '')
        + `Date: ${dateLabel}\n`
        + `Time: ${timeLabel}\n`
        + `\nWould you like to confirm this appointment?`
        + consentLine;
    return buildInteractivePrompt(heading, options, lang, {
      preferButtons: true,
      prefix,
      footer: lang === 'hi' ? 'चुनने के लिए 1, 2 या 3 लिखें।' : 'Reply 1, 2, or 3 to choose.',
    });
  }

  private async handoverToReception(
    tenantId: string,
    phoneIndex: string,
    clinicName: string,
    clinicPhone: string | null,
    selectedBranchId: string | undefined,
    patientId: string | null,
    lang: WhatsappLang,
    saveConversation: (
      s: ConversationState,
      d: ConversationData,
      p: string | null,
      o?: { status?: 'OPEN' | 'HANDED_OVER' | 'PENDING' | 'RESOLVED' | 'EXPIRED'; ownerType?: 'BOT' | 'HUMAN'; automationPaused?: boolean; handoffRequestedAt?: Date | null },
    ) => Promise<void>,
    preserved?: { state: ConversationState; data: ConversationData },
  ): Promise<BookingReply> {
    const now = new Date();
    const keepState = preserved?.state && preserved.state !== 'RESUME_PROMPT' ? preserved.state : 'IDLE';
    const keepData = preserved?.data ?? {};
    await saveConversation(keepState, keepData, patientId, {
      status: 'HANDED_OVER',
      ownerType: 'HUMAN',
      automationPaused: true,
      handoffRequestedAt: now,
    });

    const contactPhones = await this.db.tenant({ tenantId, userId: '' }, async (tx) => {
      const conv = await tx.whatsappConversation.findUnique({
        where: { tenantId_phoneIndex: { tenantId, phoneIndex } },
        select: { id: true, assignedMembershipId: true },
      });
      if (conv) {
        await tx.conversationOwnershipHistory.create({
          data: {
            tenantId,
            conversationId: conv.id,
            eventType: 'TAKEOVER',
            fromOwnerType: 'BOT',
            toOwnerType: 'HUMAN',
            toMembershipId: conv.assignedMembershipId,
            reason: 'Patient selected Talk to Reception',
          },
        });
      }
      const phones: string[] = [];
      if (clinicPhone?.trim()) phones.push(clinicPhone.trim());
      if (selectedBranchId) {
        const branch = await tx.branch.findFirst({
          where: { id: selectedBranchId, tenantId, isActive: true },
          select: { phone: true },
        });
        if (branch?.phone?.trim() && !phones.includes(branch.phone.trim())) {
          phones.push(branch.phone.trim());
        }
      } else {
        const branch = await tx.branch.findFirst({
          where: { tenantId, isActive: true, phone: { not: null } },
          orderBy: { name: 'asc' },
          select: { phone: true },
        });
        if (branch?.phone?.trim() && !phones.includes(branch.phone.trim())) {
          phones.push(branch.phone.trim());
        }
      }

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
            body: 'A patient selected "Talk to Reception" on WhatsApp. Open the WhatsApp Inbox to reply.',
            linkPath: `/c/${tenantId}/inbox`,
            dedupeKey: `wa-handover:${patientId ?? 'anon'}:${member.userId}:${nowKey}`.slice(0, 160),
          })),
          skipDuplicates: true,
        });
      }
      return phones;
    }).catch(() => (clinicPhone?.trim() ? [clinicPhone.trim()] : []));

    return {
      reply: COPY.handedOver(lang, clinicName, contactPhones),
      patientId,
      summary: 'Handed over to reception',
      language: lang,
    };
  }

  private async getReceptionContactPhones(tenantId: string, clinicPhone: string | null): Promise<string[]> {
    return this.db.tenant({ tenantId, userId: '' }, async (tx) => {
      const phones: string[] = [];
      if (clinicPhone?.trim()) phones.push(clinicPhone.trim());
      const branch = await tx.branch.findFirst({
        where: { tenantId, isActive: true, phone: { not: null } },
        orderBy: { name: 'asc' },
        select: { phone: true },
      });
      if (branch?.phone?.trim() && !phones.includes(branch.phone.trim())) {
        phones.push(branch.phone.trim());
      }
      return phones;
    });
  }

  private async promptFamilyName(
    patientId: string | null,
    lang: WhatsappLang,
    saveConversation: (s: ConversationState, d: ConversationData, p: string | null) => Promise<void>,
  ): Promise<BookingReply> {
    await saveConversation('FAMILY_NAME', { isNewFamilyMember: true }, patientId);
    return {
      reply: lang === 'hi'
        ? 'कृपया परिवार के सदस्य (मरीज़) का पूरा नाम लिखें (या मुख्य मेन्यू के लिए 0 लिखें)।'
        : 'Please enter the family member\'s (patient\'s) full name (or reply 0 for main menu).',
      patientId,
      summary: 'Prompt family member name',
      language: lang,
    };
  }

  private async beginPatientOrFamilyFlow(
    tenantId: string,
    clinicName: string,
    _clinicPhone: string | null,
    timezone: string,
    patientsOnPhone: { id: string; fullName: string; familyRelationship: string | null; isVerified: boolean }[],
    verifiedPatients: { id: string; fullName: string; familyRelationship: string | null; isVerified: boolean }[],
    defaultPatient: { id: string; fullName: string; familyRelationship: string | null; isVerified: boolean } | null,
    lang: WhatsappLang,
    interactive: boolean,
    now: Date,
    saveConversation: (s: ConversationState, d: ConversationData, p: string | null) => Promise<void>,
  ): Promise<BookingReply> {
    // 1. Brand-new mobile number -> straight to booking flow (creates SELF record at confirmation).
    if (patientsOnPhone.length === 0) {
      return this.startBooking(tenantId, clinicName, timezone, null, lang, interactive, now, saveConversation, 0, { familyRelationship: 'SELF' });
    }

    // 2. Verified contact number -> suggest registered verified patient names ONLY (no appointment details).
    if (verifiedPatients.length > 0) {
      const options: InteractiveOptionSpec[] = verifiedPatients.map((p) => {
        const rel = relationshipLabel(p.familyRelationship, lang);
        return {
          id: `patient:${p.id}`,
          title: rel ? `${p.fullName} — ${rel}` : p.fullName,
        };
      });
      options.push({
        id: 'patient:new',
        title: lang === 'hi' ? 'नए परिवार के सदस्य के लिए बुक करें' : 'Book for a new family member',
      });
      const heading = lang === 'hi'
        ? 'इस मोबाइल नंबर से पहले से निम्न मरीज रजिस्टर हैं। आप किसके लिए अपॉइंटमेंट बुक करना चाहते हैं?'
        : 'Patients are already registered with this mobile number. Please select who the appointment is for.';
      return this.renderPaginatedState(
        'SELECT_PATIENT',
        heading,
        options,
        0,
        {},
        defaultPatient?.id ?? null,
        lang,
        interactive,
        saveConversation,
      );
    }

    // 3. Unverified record(s) exist -> NEVER expose registered patient names or details!
    const options: InteractiveOptionSpec[] = lang === 'hi'
      ? [
          { id: 'target:self', title: 'अपने लिए' },
          { id: 'target:family', title: 'परिवार के सदस्य के लिए' },
        ]
      : [
          { id: 'target:self', title: 'For myself' },
          { id: 'target:family', title: 'For a family member' },
        ];
    const heading = lang === 'hi'
      ? 'क्या आप अपने लिए अपॉइंटमेंट बुक करना चाहते हैं या परिवार के किसी अन्य सदस्य के लिए?'
      : 'Would you like to book an appointment for yourself or for a family member?';
    const prompt = buildInteractivePrompt(heading, options, lang, { preferButtons: true });
    await saveConversation('SELECT_BOOKING_TARGET', { options }, defaultPatient?.id ?? null);
    return {
      reply: prompt.text,
      interactive: interactive ? prompt.interactive : undefined,
      patientId: defaultPatient?.id ?? null,
      summary: 'Select self or family member',
      language: lang,
    };
  }

  private async proceedOrBlockDuplicateForPatient(params: {
    tenantId: string;
    clinicName: string;
    clinicPhone: string | null;
    timezone: string;
    selectedPatient: { id: string; fullName: string; familyRelationship: string | null; isVerified: boolean };
    patientsOnPhoneCount: number;
    hasVerifiedNumber: boolean;
    lang: WhatsappLang;
    interactive: boolean;
    now: Date;
    saveConversation: (s: ConversationState, d: ConversationData, p: string | null) => Promise<void>;
  }): Promise<BookingReply> {
    const active = await this.db.tenant({ tenantId: params.tenantId, userId: '' }, (tx) =>
      findActiveAppointmentForPatient(tx, params.tenantId, params.selectedPatient.id, params.now),
    );
    if (active) {
      return this.showDuplicateBookingWarning({
        tenantId: params.tenantId,
        clinicName: params.clinicName,
        clinicPhone: params.clinicPhone,
        timezone: params.timezone,
        selectedPatientId: params.selectedPatient.id,
        selectedPatientVerified: params.selectedPatient.isVerified,
        patientsOnPhoneCount: params.patientsOnPhoneCount,
        hasVerifiedNumber: params.hasVerifiedNumber,
        existingAppointment: {
          id: active.id,
          appointmentNumber: active.appointmentNumber,
          status: active.status,
          startsAt: active.startsAt,
          branchName: active.branch.name,
          doctorName: active.doctorProfile.membership.displayName,
        },
        lang: params.lang,
        interactive: params.interactive,
        saveConversation: params.saveConversation,
      });
    }
    return this.startBooking(
      params.tenantId,
      params.clinicName,
      params.timezone,
      params.selectedPatient.id,
      params.lang,
      params.interactive,
      params.now,
      params.saveConversation,
      0,
      {
        bookingPatientId: params.selectedPatient.id,
        bookingPatientVerified: params.selectedPatient.isVerified,
        patientName: params.selectedPatient.fullName,
        familyRelationship: (params.selectedPatient.familyRelationship as FamilyRelationship | null) ?? undefined,
      },
    );
  }

  private async showDuplicateBookingWarning(params: {
    tenantId: string;
    clinicName: string;
    clinicPhone: string | null;
    timezone: string;
    selectedPatientId: string;
    selectedPatientVerified: boolean;
    patientsOnPhoneCount: number;
    hasVerifiedNumber: boolean;
    existingAppointment: {
      id: string;
      appointmentNumber: string;
      status: string;
      startsAt: Date;
      branchName: string;
      doctorName: string;
    };
    lang: WhatsappLang;
    interactive: boolean;
    saveConversation: (s: ConversationState, d: ConversationData, p: string | null) => Promise<void>;
  }): Promise<BookingReply> {
    const { lang } = params;
    const phones = await this.getReceptionContactPhones(params.tenantId, params.clinicPhone);
    const contactText = formatContactLine(phones, lang);
    // Only reveal existing appointment details when verified, OR when a single patient owns this unverified phone.
    const revealDetails = params.selectedPatientVerified || params.patientsOnPhoneCount <= 1;
    const dateLabel = formatWhatsappDate(localDay(params.existingAppointment.startsAt, params.timezone), lang);
    const timeLabel = formatWhatsappTime(params.existingAppointment.startsAt.toISOString(), params.timezone, lang);
    const statusText = statusLabel(params.existingAppointment.status, lang);

    const heading = lang === 'hi'
      ? revealDetails
        ? `आपकी इस नाम से पहले से एक अपॉइंटमेंट बुक है।\n\n`
          + `पुरानी अपॉइंटमेंट पूरी होने से पहले आप इसी मरीज के नाम से दूसरी अपॉइंटमेंट बुक नहीं कर सकते।\n\n`
          + `पुरानी अपॉइंटमेंट:\n`
          + `डॉक्टर: ${params.existingAppointment.doctorName}\n`
          + `तारीख: ${dateLabel}\n`
          + `समय: ${timeLabel}\n`
          + `स्टेटस: ${statusText}\n\n`
          + `यदि आप परिवार के किसी अन्य सदस्य के लिए अपॉइंटमेंट लेना चाहते हैं, तो कृपया 'दूसरे परिवार के सदस्य के लिए बुक करें' विकल्प चुनें।\n\n`
          + contactText
        : `इस मरीज की पहले से एक सक्रिय अपॉइंटमेंट है।\n\n`
          + `गोपनीयता की सुरक्षा के लिए पहचान सत्यापित होने के बाद ही अपॉइंटमेंट विवरण दिखाया जाएगा।\n\n`
          + `यदि आप परिवार के किसी अन्य सदस्य के लिए अपॉइंटमेंट लेना चाहते हैं, तो कृपया 'दूसरे परिवार के सदस्य के लिए बुक करें' विकल्प चुनें।\n\n`
          + contactText
      : revealDetails
        ? `An active appointment is already booked for this patient.\n\n`
          + `You cannot book another appointment for the same patient until the current appointment is completed or closed.\n\n`
          + `Existing appointment:\n`
          + `Doctor: ${params.existingAppointment.doctorName}\n`
          + `Date: ${dateLabel}\n`
          + `Time: ${timeLabel}\n`
          + `Status: ${statusText}\n\n`
          + `If you want to book for another family member, please choose "Book for another family member".\n\n`
          + contactText
        : `An active appointment already exists for this patient.\n\n`
          + `To protect privacy, appointment details can only be viewed after reception verifies identity.\n\n`
          + `If you want to book for another family member, please choose "Book for another family member".\n\n`
          + contactText;

    const options: InteractiveOptionSpec[] = lang === 'hi'
      ? [
          ...(revealDetails ? [{ id: 'dup:view', title: 'मेरी अपॉइंटमेंट देखें' }] : []),
          ...(params.hasVerifiedNumber ? [{ id: 'dup:select_other', title: 'अन्य रजिस्टर्ड सदस्य चुनें' }] : []),
          { id: 'dup:family', title: 'दूसरे परिवार के सदस्य के लिए बुक करें' },
          { id: 'dup:reception', title: 'रिसेप्शन से संपर्क करें' },
          { id: 'dup:menu', title: 'मुख्य मेन्यू' },
        ]
      : [
          ...(revealDetails ? [{ id: 'dup:view', title: 'View my appointment' }] : []),
          ...(params.hasVerifiedNumber ? [{ id: 'dup:select_other', title: 'Select another family member' }] : []),
          { id: 'dup:family', title: 'Book for a new family member' },
          { id: 'dup:reception', title: 'Contact reception' },
          { id: 'dup:menu', title: 'Main menu' },
        ];
    const prompt = buildInteractivePrompt(heading, options, lang);
    await params.saveConversation(
      'DUPLICATE_WARNING',
      {
        bookingPatientId: params.selectedPatientId,
        bookingPatientVerified: params.selectedPatientVerified,
        duplicateAppointmentId: params.existingAppointment.id,
        options: prompt.interactive.options,
      },
      params.selectedPatientId,
    );
    return {
      reply: prompt.text,
      interactive: params.interactive ? prompt.interactive : undefined,
      patientId: params.selectedPatientId,
      summary: 'Duplicate active booking blocked',
      language: lang,
    };
  }

  private async handleMyAppointments(
    tenantId: string,
    clinicName: string,
    clinicPhone: string | null,
    timezone: string,
    patientsOnPhone: { id: string; fullName: string; familyRelationship: string | null; isVerified: boolean }[],
    verifiedPatients: { id: string; fullName: string; familyRelationship: string | null; isVerified: boolean }[],
    targetPatientId: string | null,
    suppressedReason: string | null,
    hasPublishedNotice: boolean,
    lang: WhatsappLang,
    interactive: boolean,
    now: Date,
    intent: 'VIEW' | 'RESCHEDULE' | 'CANCEL',
    saveConversation: (s: ConversationState, d: ConversationData, p: string | null) => Promise<void>,
  ): Promise<BookingReply> {
    if (suppressedReason) {
      return { reply: COPY.noAppointmentsSuppressed(lang, clinicName), patientId: patientsOnPhone[0]?.id ?? null, summary: 'STATUS skipped (STOP suppression)', language: lang };
    }
    if (patientsOnPhone.length === 0) {
      return { reply: COPY.noAppointments(lang, clinicName), patientId: null, summary: 'STATUS lookup (no patient)', language: lang };
    }
    // Privacy rule: if multiple family members share a phone number, never expose unverified profiles' appointments.
    const eligiblePatients = patientsOnPhone.length > 1 ? verifiedPatients : patientsOnPhone;
    if (eligiblePatients.length === 0) {
      const phones = await this.getReceptionContactPhones(tenantId, clinicPhone);
      const reply = lang === 'hi'
        ? `इस नंबर पर एक से अधिक मरीज़ रिकॉर्ड हैं। गोपनीयता की सुरक्षा के लिए अपॉइंटमेंट विवरण देखने से पहले कृपया रिसेप्शन पर पहचान सत्यापित कराएँ।\n\n${formatContactLine(phones, lang)}`
        : `Multiple patient records share this number. To protect privacy, please verify identity with reception before viewing appointment details.\n\n${formatContactLine(phones, lang)}`;
      return { reply, patientId: null, summary: 'STATUS requires verification (shared unverified phone)', language: lang };
    }
    if (eligiblePatients.length > 1 && !targetPatientId) {
      const relLabel = (rel: string | null): string => {
        const key = (rel ?? 'OTHER').toUpperCase();
        if (lang === 'hi') {
          if (key === 'SELF') return 'स्वयं';
          if (key === 'FATHER') return 'पिता';
          if (key === 'MOTHER') return 'माता';
          if (key === 'SPOUSE') return 'जीवनसाथी';
          if (key === 'CHILD') return 'बच्चा';
          return 'परिवार सदस्य';
        }
        if (key === 'SELF') return 'Self';
        if (key === 'FATHER') return 'Father';
        if (key === 'MOTHER') return 'Mother';
        if (key === 'SPOUSE') return 'Spouse';
        if (key === 'CHILD') return 'Child';
        return 'Family member';
      };
      const patientOptions: InteractiveOptionSpec[] = eligiblePatients.slice(0, 10).map((p) => ({
        id: `apptpat:${p.id}`,
        title: `${p.fullName} — ${relLabel(p.familyRelationship)}`,
      }));
      const headerText = lang === 'hi'
        ? 'आप किसकी अपॉइंटमेंट देखना चाहते हैं?'
        : 'Whose appointments would you like to view?';
      const prompt = buildInteractivePrompt(headerText, patientOptions, lang, { preferButtons: patientOptions.length <= 3 });
      await saveConversation('SELECT_APPT_PATIENT', { options: prompt.interactive.options, intent }, eligiblePatients[0].id);
      return {
        reply: prompt.text,
        interactive: interactive ? prompt.interactive : undefined,
        patientId: eligiblePatients[0].id,
        summary: 'SELECT_APPT_PATIENT prompt',
        language: lang,
      };
    }
    const scopedIds = targetPatientId && eligiblePatients.some((p) => p.id === targetPatientId)
      ? [targetPatientId]
      : eligiblePatients.map((p) => p.id);

    const upcoming = await this.db.tenant({ tenantId, userId: '' }, (tx) =>
      tx.appointment.findMany({
        where: {
          tenantId,
          patientId: { in: scopedIds },
          endsAt: { gt: now },
          status: { in: ['PENDING_APPROVAL', 'CONFIRMED', 'RESCHEDULE_REQUESTED'] },
        },
        orderBy: { startsAt: 'asc' },
        take: 10,
        select: {
          id: true,
          patientId: true,
          appointmentNumber: true,
          startsAt: true,
          status: true,
          patient: { select: { fullName: true } },
          branch: { select: { name: true } },
          doctorProfile: { select: { membership: { select: { displayName: true } } } },
        },
      }),
    );
    if (upcoming.length === 0) {
      const pastOption: InteractiveOptionSpec[] = lang === 'hi'
        ? [
            { id: 'appt:past', title: 'पिछली अपॉइंटमेंट देखें' },
            { id: 'appt_action:back', title: 'मुख्य मेनू' },
          ]
        : [
            { id: 'appt:past', title: 'Previous Appointments' },
            { id: 'appt_action:back', title: 'Main Menu' },
          ];
      const prompt = buildInteractivePrompt(COPY.noAppointments(lang, clinicName), pastOption, lang, { preferButtons: true });
      await saveConversation('SELECT_APPOINTMENT', { options: prompt.interactive.options, intent, apptPatientId: targetPatientId }, eligiblePatients[0].id);
      return {
        reply: prompt.text,
        interactive: interactive ? prompt.interactive : undefined,
        patientId: eligiblePatients[0].id,
        summary: 'STATUS lookup (empty)',
        language: lang,
      };
    }
    const showPatientName = eligiblePatients.length > 1;
    const options: InteractiveOptionSpec[] = [
      ...upcoming.map((a) => {
        const dateStr = formatWhatsappDate(localDay(a.startsAt, timezone), lang);
        const timeStr = formatWhatsappTime(a.startsAt.toISOString(), timezone, lang);
        return {
          id: `appt:${a.id}`,
          title: showPatientName
            ? `${a.patient.fullName} · ${dateStr} ${timeStr}`
            : `${a.doctorProfile.membership.displayName} · ${dateStr} ${timeStr}`,
          description: `${a.doctorProfile.membership.displayName} (${a.branch.name}) · ${statusLabel(a.status, lang)} · ${a.appointmentNumber}`,
        };
      }),
      {
        id: 'appt:past',
        title: lang === 'hi' ? 'पिछली अपॉइंटमेंट देखें' : 'Previous Appointments',
      },
    ];
    const heading = lang === 'hi'
      ? intent === 'RESCHEDULE'
        ? 'समय बदलने के लिए अपॉइंटमेंट चुनें:'
        : intent === 'CANCEL'
          ? 'रद्द करने के लिए अपॉइंटमेंट चुनें:'
          : `${clinicName} में आपकी आगामी अपॉइंटमेंट:`
      : intent === 'RESCHEDULE'
        ? 'Select an appointment to reschedule:'
        : intent === 'CANCEL'
          ? 'Select an appointment to cancel:'
          : `Upcoming appointments at ${clinicName}:`;
    const footer = lang === 'hi'
      ? `मेनू पर लौटने के लिए 0 लिखें।${hasPublishedNotice ? '' : COPY.privacyNoticePending('hi')}`
      : `Reply 0 for main menu.${hasPublishedNotice ? '' : COPY.privacyNoticePending('en')}`;
    const prompt = buildInteractivePrompt(heading, options, lang, { footer });
    await saveConversation('SELECT_APPOINTMENT', { options, intent, apptPatientId: targetPatientId }, eligiblePatients[0].id);
    return {
      reply: prompt.text,
      interactive: interactive ? prompt.interactive : undefined,
      patientId: eligiblePatients[0].id,
      summary: 'STATUS lookup',
      language: lang,
    };
  }

  private async handlePastAppointments(
    tenantId: string,
    clinicName: string,
    clinicPhone: string | null,
    timezone: string,
    patientsOnPhone: { id: string; fullName: string; familyRelationship: string | null; isVerified: boolean }[],
    verifiedPatients: { id: string; fullName: string; familyRelationship: string | null; isVerified: boolean }[],
    targetPatientId: string | null,
    lang: WhatsappLang,
    interactive: boolean,
    now: Date,
    page: number,
    saveConversation: (s: ConversationState, d: ConversationData, p: string | null) => Promise<void>,
  ): Promise<BookingReply> {
    const eligiblePatients = patientsOnPhone.length > 1 ? verifiedPatients : patientsOnPhone;
    if (eligiblePatients.length === 0) {
      const phones = await this.getReceptionContactPhones(tenantId, clinicPhone);
      const reply = lang === 'hi'
        ? `पिछली अपॉइंटमेंट देखने से पहले कृपया रिसेप्शन पर पहचान सत्यापित कराएँ।\n\n${formatContactLine(phones, lang)}`
        : `Please verify identity with reception before viewing previous appointments.\n\n${formatContactLine(phones, lang)}`;
      return { reply, patientId: null, summary: 'Past appointments blocked (unverified shared phone)', language: lang };
    }
    const scopedIds = targetPatientId && eligiblePatients.some((p) => p.id === targetPatientId)
      ? [targetPatientId]
      : eligiblePatients.map((p) => p.id);
    const pageSize = 5;
    const rows = await this.db.tenant({ tenantId, userId: '' }, (tx) =>
      tx.appointment.findMany({
        where: {
          tenantId,
          patientId: { in: scopedIds },
          OR: [
            { endsAt: { lte: now } },
            { status: { in: ['COMPLETED', 'CANCELLED', 'REJECTED', 'NO_SHOW', 'EXPIRED'] } },
          ],
        },
        orderBy: [{ startsAt: 'desc' }, { id: 'desc' }],
        skip: page * pageSize,
        take: pageSize + 1,
        select: {
          appointmentNumber: true,
          startsAt: true,
          status: true,
          patient: { select: { fullName: true } },
          branch: { select: { name: true } },
          doctorProfile: { select: { membership: { select: { displayName: true } } } },
        },
      }),
    );
    if (rows.length === 0) {
      const reply = lang === 'hi'
        ? `${clinicName} में कोई पिछली अपॉइंटमेंट नहीं मिली। मुख्य मेनू के लिए 0 लिखें।`
        : `No previous appointments found at ${clinicName}. Reply 0 for main menu.`;
      return { reply, patientId: eligiblePatients[0].id, summary: 'Past appointments (empty)', language: lang };
    }
    const hasNext = rows.length > pageSize;
    const slice = rows.slice(0, pageSize);
    const formatted = formatPastAppointmentsList(slice, clinicName, timezone, eligiblePatients.length > 1, lang);
    const navOptions: InteractiveOptionSpec[] = [];
    if (page > 0) navOptions.push({ id: 'page:prev', title: lang === 'hi' ? 'पिछला पृष्ठ' : 'Previous page' });
    if (hasNext) navOptions.push({ id: 'page:next', title: lang === 'hi' ? 'अगला पृष्ठ' : 'Next page' });
    navOptions.push({ id: 'appt_action:back', title: lang === 'hi' ? 'मुख्य मेनू' : 'Main Menu' });
    const prompt = buildInteractivePrompt(formatted.text, navOptions, lang, { preferButtons: navOptions.length <= 3 });
    await saveConversation('SELECT_PAST_APPOINTMENT', { options: prompt.interactive.options, page, apptPatientId: targetPatientId }, eligiblePatients[0].id);
    return {
      reply: prompt.text,
      interactive: interactive ? prompt.interactive : undefined,
      patientId: eligiblePatients[0].id,
      summary: 'Past appointments lookup',
      language: lang,
    };
  }

  private async showInfoMenu(
    clinicName: string,
    patientId: string | null,
    lang: WhatsappLang,
    interactive: boolean,
    saveConversation: (s: ConversationState, d: ConversationData, p: string | null, o?: { workflowType?: string }) => Promise<void>,
    prefix?: string,
  ): Promise<BookingReply> {
    const options: InteractiveOptionSpec[] = lang === 'hi'
      ? [
          { id: 'info:clinic', title: 'क्लिनिक और ब्रांच जानकारी' },
          { id: 'info:doctors', title: 'डॉक्टर जानकारी' },
          { id: 'menu:book', title: 'अपॉइंटमेंट बुक करें' },
        ]
      : [
          { id: 'info:clinic', title: 'Clinic & Branch Info' },
          { id: 'info:doctors', title: 'Doctor Information' },
          { id: 'menu:book', title: 'Book Appointment' },
        ];
    const heading = lang === 'hi'
      ? `${clinicName} के बारे में आप क्या जानना चाहते हैं?`
      : `What information would you like about ${clinicName}?`;
    const prompt = buildInteractivePrompt(heading, options, lang, { prefix, preferButtons: true });
    await saveConversation('INFO_MENU', { options: prompt.interactive.options }, patientId, { workflowType: 'CLINIC_INFORMATION' });
    return {
      reply: prompt.text,
      interactive: interactive ? prompt.interactive : undefined,
      patientId,
      summary: 'Clinic & doctor info menu',
      language: lang,
    };
  }

  private async showClinicInfoFlow(
    tenantId: string,
    clinicName: string,
    clinicPhone: string | null,
    clinicAddress: (string | null | undefined)[],
    timezone: string,
    patientId: string | null,
    lang: WhatsappLang,
    interactive: boolean,
    now: Date,
    saveConversation: (s: ConversationState, d: ConversationData, p: string | null, o?: { workflowType?: string }) => Promise<void>,
  ): Promise<BookingReply> {
    const branches = await this.db.tenant({ tenantId, userId: '' }, (tx) =>
      loadActiveBranchesInfo(tx, tenantId, clinicPhone, clinicAddress, timezone, now, lang),
    );
    if (branches.length === 0) {
      return { reply: COPY.noBranches(lang, clinicName), patientId, summary: 'Clinic info (no branches)', language: lang };
    }
    if (branches.length === 1) {
      const b = branches[0];
      const text = formatBranchInfoText(clinicName, b, lang);
      const actions: InteractiveOptionSpec[] = lang === 'hi'
        ? [
            { id: 'info:doctors', title: 'डॉक्टर जानकारी' },
            { id: 'menu:book', title: 'अपॉइंटमेंट बुक करें' },
            { id: 'appt_action:back', title: 'मुख्य मेनू' },
          ]
        : [
            { id: 'info:doctors', title: 'Doctor Information' },
            { id: 'menu:book', title: 'Book Appointment' },
            { id: 'appt_action:back', title: 'Main Menu' },
          ];
      const prompt = buildInteractivePrompt(text, actions, lang, { preferButtons: true });
      await saveConversation('INFO_MENU', { infoBranchId: b.id, infoBranchName: b.name, options: prompt.interactive.options }, patientId, { workflowType: 'CLINIC_INFORMATION' });
      return {
        reply: prompt.text,
        interactive: interactive ? prompt.interactive : undefined,
        patientId,
        summary: `Clinic info (${b.name})`,
        language: lang,
      };
    }
    const opts: InteractiveOptionSpec[] = branches.map((b) => ({
      id: `infobr:${b.id}`,
      title: b.name,
      ...(b.address ? { description: b.address } : {}),
    }));
    const heading = lang === 'hi' ? 'जानकारी के लिए ब्रांच चुनें:' : 'Select a branch to view details:';
    const prompt = buildInteractivePrompt(heading, opts, lang);
    await saveConversation('INFO_SELECT_BRANCH', { options: prompt.interactive.options }, patientId, { workflowType: 'CLINIC_INFORMATION' });
    return {
      reply: prompt.text,
      interactive: interactive ? prompt.interactive : undefined,
      patientId,
      summary: 'Select branch for clinic info',
      language: lang,
    };
  }

  private async showDoctorInfoFlow(
    tenantId: string,
    clinicName: string,
    clinicPhone: string | null,
    clinicAddress: (string | null | undefined)[],
    timezone: string,
    branchId: string | null,
    branchName: string | null,
    patientId: string | null,
    lang: WhatsappLang,
    interactive: boolean,
    now: Date,
    saveConversation: (s: ConversationState, d: ConversationData, p: string | null, o?: { workflowType?: string }) => Promise<void>,
  ): Promise<BookingReply> {
    if (!branchId) {
      const branches = await this.db.tenant({ tenantId, userId: '' }, (tx) =>
        loadActiveBranchesInfo(tx, tenantId, clinicPhone, clinicAddress, timezone, now, lang),
      );
      if (branches.length === 1) {
        branchId = branches[0].id;
        branchName = branches[0].name;
      } else if (branches.length > 1) {
        const opts: InteractiveOptionSpec[] = branches.map((b) => ({ id: `infobr:${b.id}`, title: b.name }));
        const heading = lang === 'hi' ? 'डॉक्टर देखने के लिए ब्रांच चुनें:' : 'Select a branch to view doctors:';
        const prompt = buildInteractivePrompt(heading, opts, lang);
        await saveConversation('INFO_SELECT_BRANCH', { infoBranchId: '__doctors__', options: prompt.interactive.options }, patientId, { workflowType: 'DOCTOR_INFORMATION' });
        return {
          reply: prompt.text,
          interactive: interactive ? prompt.interactive : undefined,
          patientId,
          summary: 'Select branch for doctor info',
          language: lang,
        };
      }
    }
    const docs = await this.db.tenant({ tenantId, userId: '' }, (tx) =>
      loadBranchDoctorsInfo(tx, tenantId, branchId, lang),
    );
    if (docs.length === 0) {
      return { reply: COPY.noDoctors(lang, branchName ?? clinicName), patientId, summary: 'Doctor info (empty)', language: lang };
    }
    if (docs.length === 1) {
      const doc = docs[0];
      const text = formatDoctorInfoText(clinicName, doc, branchName, lang);
      const actions: InteractiveOptionSpec[] = lang === 'hi'
        ? [
            { id: 'menu:book', title: 'अपॉइंटमेंट बुक करें' },
            { id: 'appt_action:back', title: 'मुख्य मेनू' },
          ]
        : [
            { id: 'menu:book', title: 'Book Appointment' },
            { id: 'appt_action:back', title: 'Main Menu' },
          ];
      const prompt = buildInteractivePrompt(text, actions, lang, { preferButtons: true });
      await saveConversation('INFO_DOCTOR_DETAIL', { infoBranchId: branchId ?? undefined, infoBranchName: branchName ?? undefined, infoDoctorId: doc.id, options: prompt.interactive.options }, patientId, { workflowType: 'DOCTOR_INFORMATION' });
      return {
        reply: prompt.text,
        interactive: interactive ? prompt.interactive : undefined,
        patientId,
        summary: `Doctor info (${doc.displayName})`,
        language: lang,
      };
    }
    const opts: InteractiveOptionSpec[] = docs.map((d) => ({
      id: `infodoc:${d.id}`,
      title: d.displayName,
      ...(d.specialization ? { description: d.specialization } : {}),
    }));
    const heading = lang === 'hi' ? 'जानकारी के लिए डॉक्टर चुनें:' : 'Select a doctor to view profile and timings:';
    const prompt = buildInteractivePrompt(heading, opts, lang);
    await saveConversation('INFO_SELECT_DOCTOR', { infoBranchId: branchId ?? undefined, infoBranchName: branchName ?? undefined, options: prompt.interactive.options }, patientId, { workflowType: 'DOCTOR_INFORMATION' });
    return {
      reply: prompt.text,
      interactive: interactive ? prompt.interactive : undefined,
      patientId,
      summary: 'Select doctor for info',
      language: lang,
    };
  }

  private async showAppointmentActions(
    clinicName: string,
    data: ConversationData,
    timezone: string,
    patientId: string,
    lang: WhatsappLang,
    interactive: boolean,
    saveConversation: (s: ConversationState, d: ConversationData, p: string | null) => Promise<void>,
  ): Promise<BookingReply> {
    const options: InteractiveOptionSpec[] = lang === 'hi'
      ? [
          { id: 'appt_action:reschedule', title: 'समय बदलें' },
          { id: 'appt_action:cancel', title: 'अपॉइंटमेंट रद्द करें' },
          { id: 'appt_action:back', title: 'मुख्य मेनू' },
        ]
      : [
          { id: 'appt_action:reschedule', title: 'Reschedule' },
          { id: 'appt_action:cancel', title: 'Cancel Appointment' },
          { id: 'appt_action:back', title: 'Main Menu' },
        ];
    const when = data.selectedAppointmentStartsAt
      ? formatWhatsappDateTime(new Date(data.selectedAppointmentStartsAt), timezone, lang)
      : '';
    const heading = `${clinicName}\n${data.selectedAppointmentNumber} · ${data.doctorName}\n${data.branchName ?? ''} · ${when}\n${statusLabel(data.selectedAppointmentStatus ?? '', lang)}`;
    const prompt = buildInteractivePrompt(heading, options, lang, { preferButtons: true });
    await saveConversation('APPOINTMENT_ACTIONS', { ...data, options }, patientId);
    return {
      reply: prompt.text,
      interactive: interactive ? prompt.interactive : undefined,
      patientId,
      summary: 'Appointment actions',
      language: lang,
    };
  }

  private async beginReschedule(
    tenantId: string,
    _clinicName: string,
    timezone: string,
    settings: { reschedulePolicy: string; maxReschedulesPerAppointment: number },
    rescheduleCount: number,
    data: ConversationData,
    patientId: string,
    lang: WhatsappLang,
    interactive: boolean,
    now: Date,
    saveConversation: (s: ConversationState, d: ConversationData, p: string | null) => Promise<void>,
  ): Promise<BookingReply> {
    if (settings.reschedulePolicy === 'NONE') {
      await saveConversation('IDLE', {}, patientId);
      return { reply: COPY.rescheduleDisabled(lang), patientId, summary: 'Reschedule disabled', language: lang };
    }
    if (rescheduleCount >= settings.maxReschedulesPerAppointment) {
      await saveConversation('IDLE', {}, patientId);
      return { reply: COPY.maxReschedules(lang), patientId, summary: 'Max reschedules reached', language: lang };
    }
    if (data.selectedAppointmentStatus !== 'PENDING_APPROVAL' && data.selectedAppointmentStatus !== 'CONFIRMED') {
      await saveConversation('IDLE', {}, patientId);
      return { reply: COPY.cannotCancelStatus(lang), patientId, summary: 'Cannot reschedule status', language: lang };
    }
    const branches = await this.db.tenant({ tenantId, userId: '' }, (tx) =>
      tx.branch.findMany({
        where: { tenantId, isActive: true },
        orderBy: { name: 'asc' },
        select: { id: true, name: true, city: true },
      }),
    );
    if (branches.length > 1) {
      const options: InteractiveOptionSpec[] = branches.map((b) => ({
        id: `branch:${b.id}`,
        title: b.name,
        description: b.id === data.originalBranchId
          ? (lang === 'hi' ? 'वर्तमान ब्रांच' : 'Current branch')
          : (b.city ?? undefined),
      }));
      return this.renderPaginatedState(
        'RESCHEDULE_BRANCH',
        lang === 'hi' ? 'अपॉइंटमेंट के लिए ब्रांच चुनें:' : 'Select a branch for your rescheduled appointment:',
        options,
        0,
        data,
        patientId,
        lang,
        interactive,
        saveConversation,
      );
    }
    return this.promptDates(
      tenantId,
      data.branchId ?? branches[0]?.id ?? '',
      data.branchName ?? branches[0]?.name ?? 'Clinic',
      data.doctorId ?? '',
      data.doctorName ?? 'Doctor',
      timezone,
      patientId,
      lang,
      interactive,
      now,
      'RESCHEDULE_DATE',
      data,
      saveConversation,
      0,
    );
  }

  private async beginCancel(
    settings: { patientCancelCutoffMinutes: number; requireCancelReason: boolean },
    status: string,
    startsAt: Date | null,
    data: ConversationData,
    timezone: string,
    patientId: string,
    lang: WhatsappLang,
    interactive: boolean,
    now: Date,
    saveConversation: (s: ConversationState, d: ConversationData, p: string | null) => Promise<void>,
  ): Promise<BookingReply> {
    if (status !== 'PENDING_APPROVAL' && status !== 'CONFIRMED' && status !== 'RESCHEDULE_REQUESTED') {
      await saveConversation('IDLE', {}, patientId);
      return { reply: COPY.cannotCancelStatus(lang), patientId, summary: 'Cannot cancel status', language: lang };
    }
    if (startsAt && startsAt.getTime() - now.getTime() < settings.patientCancelCutoffMinutes * 60_000) {
      await saveConversation('IDLE', {}, patientId);
      return { reply: COPY.cancelCutoffPassed(lang), patientId, summary: 'Cancel cutoff passed', language: lang };
    }
    if (settings.requireCancelReason) {
      await saveConversation('CANCEL_REASON', data, patientId);
      return {
        reply: COPY.askCancelReason(lang, data.selectedAppointmentNumber ?? ''),
        patientId,
        summary: 'Ask cancellation reason',
        language: lang,
      };
    }
    return this.showCancelConfirm(data, timezone, patientId, lang, interactive, saveConversation);
  }

  private async showCancelConfirm(
    data: ConversationData,
    timezone: string,
    patientId: string,
    lang: WhatsappLang,
    interactive: boolean,
    saveConversation: (s: ConversationState, d: ConversationData, p: string | null) => Promise<void>,
  ): Promise<BookingReply> {
    const options: InteractiveOptionSpec[] = lang === 'hi'
      ? [
          { id: 'cancel:confirm', title: 'हाँ, रद्द करें' },
          { id: 'cancel:back', title: 'नहीं, रखें' },
        ]
      : [
          { id: 'cancel:confirm', title: 'Yes, Cancel' },
          { id: 'cancel:back', title: 'Keep Booking' },
        ];
    const when = data.selectedAppointmentStartsAt
      ? formatWhatsappDateTime(new Date(data.selectedAppointmentStartsAt), timezone, lang)
      : '';
    const reasonLine = data.cancelReason
      ? (lang === 'hi' ? `\nकारण: ${data.cancelReason}` : `\nReason: ${data.cancelReason}`)
      : '';
    const heading = lang === 'hi'
      ? `क्या आप अपॉइंटमेंट ${data.selectedAppointmentNumber} (${data.doctorName}, ${when}) रद्द करना चाहते हैं?${reasonLine}`
      : `Are you sure you want to cancel ${data.selectedAppointmentNumber} (${data.doctorName}, ${when})?${reasonLine}`;
    const prompt = buildInteractivePrompt(heading, options, lang, { preferButtons: true });
    await saveConversation('CANCEL_CONFIRM', { ...data, options }, patientId);
    return {
      reply: prompt.text,
      interactive: interactive ? prompt.interactive : undefined,
      patientId,
      summary: 'Confirm cancellation',
      language: lang,
    };
  }

  private async startBooking(
    tenantId: string,
    clinicName: string,
    timezone: string,
    patientId: string | null,
    lang: WhatsappLang,
    interactive: boolean,
    now: Date,
    saveConversation: (s: ConversationState, d: ConversationData, p: string | null) => Promise<void>,
    page: number,
    baseData: ConversationData = {},
  ): Promise<BookingReply> {
    const branches = await this.db.tenant({ tenantId, userId: '' }, (tx) =>
      tx.branch.findMany({
        where: { tenantId, isActive: true },
        orderBy: { name: 'asc' },
        select: { id: true, name: true, city: true },
      }),
    );
    if (branches.length === 0) {
      return { reply: COPY.noBranches(lang, clinicName), patientId, summary: 'No active branches', language: lang };
    }
    if (branches.length === 1) {
      return this.promptDoctors(
        tenantId,
        branches[0].id,
        branches[0].name,
        timezone,
        patientId,
        lang,
        interactive,
        now,
        { ...baseData, bookingAttemptId: baseData.bookingAttemptId ?? randomUUID() },
        saveConversation,
        0,
      );
    }
    const allOptions: InteractiveOptionSpec[] = branches.map((b) => ({
      id: `branch:${b.id}`,
      title: b.name,
      ...(b.city ? { description: b.city } : {}),
    }));
    return this.renderPaginatedState(
      'SELECT_BRANCH',
      lang === 'hi' ? `${clinicName} की ब्रांच चुनें:` : `Please select a branch at ${clinicName}:`,
      allOptions,
      page,
      {
        ...baseData,
        bookingAttemptId: baseData.bookingAttemptId ?? randomUUID(),
      },
      patientId,
      lang,
      interactive,
      saveConversation,
    );
  }

  private async promptDoctors(
    tenantId: string,
    branchId: string,
    branchName: string,
    timezone: string,
    patientId: string | null,
    lang: WhatsappLang,
    interactive: boolean,
    now: Date,
    baseData: ConversationData,
    saveConversation: (s: ConversationState, d: ConversationData, p: string | null) => Promise<void>,
    page: number,
  ): Promise<BookingReply> {
    const from = localDay(now, timezone);
    const to = addDays(from, SEARCH_DAYS);
    const availableDoctors = await this.db.tenant({ tenantId, userId: '' }, async (tx) => {
      const doctors = await tx.doctorProfile.findMany({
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
      });
      const checks = await Promise.all(
        doctors.map(async (d) => {
          const res = await this.availability.find(tx, tenantId, d.id, { from, to, branchIds: [branchId] });
          const firstOpen = res.days.find((day) => day.slots.length > 0);
          return firstOpen ? { doctor: d, nextDate: firstOpen.date } : null;
        }),
      );
      return checks.filter((c): c is NonNullable<typeof c> => c !== null);
    });

    if (availableDoctors.length === 0) {
      await saveConversation('IDLE', {}, patientId);
      return { reply: COPY.noDoctors(lang, branchName), patientId, summary: 'No available doctors', language: lang };
    }
    if (availableDoctors.length === 1) {
      const onlyDoctor = availableDoctors[0].doctor;
      return this.promptDates(
        tenantId,
        branchId,
        branchName,
        onlyDoctor.id,
        onlyDoctor.membership.displayName,
        timezone,
        patientId,
        lang,
        interactive,
        now,
        'SELECT_DATE',
        { ...baseData, branchId, branchName, doctorId: onlyDoctor.id, doctorName: onlyDoctor.membership.displayName },
        saveConversation,
        0,
      );
    }
    const allOptions: InteractiveOptionSpec[] = availableDoctors.map(({ doctor: d, nextDate }) => {
      const parts: string[] = [];
      if (d.specialization) parts.push(d.specialization);
      parts.push(
        lang === 'hi'
          ? `अगली उपलब्ध: ${formatWhatsappDate(nextDate, lang)}`
          : `Next open: ${formatWhatsappDate(nextDate, lang)}`,
      );
      return {
        id: `doctor:${d.id}`,
        title: d.membership.displayName,
        description: parts.join(' · '),
      };
    });
    return this.renderPaginatedState(
      'SELECT_DOCTOR',
      lang === 'hi' ? `${branchName} में डॉक्टर चुनें:` : `Choose a doctor at ${branchName}:`,
      allOptions,
      page,
      { ...baseData, branchId, branchName },
      patientId,
      lang,
      interactive,
      saveConversation,
    );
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
    page: number,
  ): Promise<BookingReply> {
    const from = localDay(now, timezone);
    const to = addDays(from, SEARCH_DAYS);
    const availabilityResult = await this.db.tenant({ tenantId, userId: '' }, (tx) =>
      this.availability.find(tx, tenantId, doctorId, { from, to, branchIds: [branchId] }),
    );
    const openDays = availabilityResult.days.filter((d) => d.slots.length > 0);
    if (openDays.length === 0) {
      await saveConversation('IDLE', {}, patientId);
      return { reply: COPY.noDates(lang, doctorName, branchName), patientId, summary: 'No available dates', language: lang };
    }
    const allOptions: InteractiveOptionSpec[] = openDays.map((d) => ({
      id: `date:${d.date}`,
      title: formatWhatsappDate(d.date, lang),
      description: lang === 'hi' ? `${d.slots.length} समय उपलब्ध` : `${d.slots.length} slots free`,
    }));
    const heading = lang === 'hi'
      ? `${branchName} में ${doctorName} के लिए उपलब्ध तारीखें:`
      : `Available dates for ${doctorName} at ${branchName}:`;
    return this.renderPaginatedState(
      nextState,
      heading,
      allOptions,
      page,
      { ...baseData, branchId, branchName, doctorId, doctorName },
      patientId,
      lang,
      interactive,
      saveConversation,
    );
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
    page: number,
    headingOverride?: string,
  ): Promise<BookingReply> {
    const availabilityResult = await this.db.tenant({ tenantId, userId: '' }, (tx) =>
      this.availability.find(tx, tenantId, doctorId, { from: date, to: date, branchIds: [branchId] }),
    );
    const day = availabilityResult.days[0];
    if (!day || day.slots.length === 0) {
      if (nextState === 'SELECT_SLOT') {
        const wlOptions: InteractiveOptionSpec[] = lang === 'hi'
          ? [
              { id: 'wl:join', title: 'हाँ, वेटिंग लिस्ट में जोड़ें' },
              { id: 'wl:other', title: 'दूसरा समय चुनें' },
              { id: 'menu:reception', title: 'रिसेप्शन से बात करें' },
            ]
          : [
              { id: 'wl:join', title: 'Yes, join waiting list' },
              { id: 'wl:other', title: 'Choose another time' },
              { id: 'menu:reception', title: 'Talk to reception' },
            ];
        const body = `${COPY.noSlots(lang, formatWhatsappDate(date, lang), doctorName)}\n\n${lang === 'hi' ? 'क्या आप वेटिंग लिस्ट में शामिल होना चाहते हैं?' : 'Would you like to join the waiting list?'}`;
        const prompt = buildInteractivePrompt(body, wlOptions, lang, { preferButtons: true });
        await saveConversation(
          'WAITLIST_PROMPT',
          { ...baseData, branchId, branchName, doctorId, doctorName, date, options: prompt.interactive.options },
          patientId,
        );
        return {
          reply: prompt.text,
          interactive: interactive ? prompt.interactive : undefined,
          patientId,
          summary: 'No slots — waitlist prompt',
          language: lang,
        };
      }
      await saveConversation('IDLE', {}, patientId);
      return { reply: COPY.noSlots(lang, formatWhatsappDate(date, lang), doctorName), patientId, summary: 'No available slots', language: lang };
    }
    const allOptions: InteractiveOptionSpec[] = day.slots.map((s) => {
      const startsAt = new Date(s.startsAt).toISOString();
      const endsAt = new Date(s.endsAt).toISOString();
      return { id: `slot:${startsAt}`, extra: endsAt, title: formatWhatsappTime(startsAt, timezone, lang) };
    });
    const heading = headingOverride ?? (
      lang === 'hi'
        ? `${formatWhatsappDate(date, lang)} को ${doctorName} के लिए उपलब्ध समय:`
        : `Available times on ${formatWhatsappDate(date, lang)} with ${doctorName}:`
    );
    return this.renderPaginatedState(
      nextState,
      heading,
      allOptions,
      page,
      { ...baseData, branchId, branchName, doctorId, doctorName, date },
      patientId,
      lang,
      interactive,
      saveConversation,
      { preferButtons: allOptions.length <= 3 },
    );
  }

  private async showRebookingOptions(
    tenantId: string,
    clinicName: string,
    patientId: string | null,
    lang: WhatsappLang,
    interactive: boolean,
    saveConversation: (s: ConversationState, d: ConversationData, p: string | null) => Promise<void>,
  ): Promise<BookingReply> {
    if (!patientId) {
      const msg = lang === 'hi'
        ? `${clinicName} में आपकी पिछली अपॉइंटमेंट नहीं मिली। नई अपॉइंटमेंट बुक करने के लिए 1 लिखें।`
        : `We could not find a previous appointment for you at ${clinicName}. Reply 1 to book a new appointment.`;
      return { reply: msg, patientId: null, summary: 'Rebook (no patient)', language: lang };
    }
    const opts = await this.rebooking.getOptions({ tenantId }, patientId);
    const activeDocs = opts.options.filter((o) => o.doctorAvailable);
    const seen = new Set<string>();
    const unique: typeof activeDocs = [];
    for (const o of activeDocs) {
      const k = `${o.doctor.id}:${o.branch.id}`;
      if (!seen.has(k)) {
        seen.add(k);
        unique.push(o);
      }
    }
    if (unique.length === 0) {
      const msg = lang === 'hi'
        ? 'आपके पिछले डॉक्टर अभी उपलब्ध नहीं हैं। दूसरा डॉक्टर चुनने के लिए 1 लिखें।'
        : 'Your previous doctor is currently unavailable. Reply 1 to choose another eligible doctor.';
      return { reply: msg, patientId, summary: 'Rebook (no available doctor)', language: lang };
    }
    const options: InteractiveOptionSpec[] = [
      ...unique.slice(0, 6).map((o) => ({
        id: `rebookdoc:${o.doctor.id}:${o.branch.id}`,
        title: o.doctor.displayName,
        description: `${o.branch.name}${o.doctor.specialization ? ` · ${o.doctor.specialization}` : ''}`,
      })),
      { id: 'rebook:other', title: lang === 'hi' ? 'दूसरा डॉक्टर चुनें' : 'Choose Another Doctor' },
    ];
    const body = lang === 'hi'
      ? 'क्या आप अपने पिछले डॉक्टर के साथ दोबारा अपॉइंटमेंट बुक करना चाहते हैं?'
      : 'Would you like to book again with your previous doctor?';
    const prompt = buildInteractivePrompt(body, options, lang, { preferButtons: options.length <= 3 });
    await saveConversation('REBOOK_SELECT', { options: prompt.interactive.options }, patientId);
    return {
      reply: prompt.text,
      interactive: interactive ? prompt.interactive : undefined,
      patientId,
      summary: 'REBOOK_SELECT prompt',
      language: lang,
    };
  }
}
