import type { Tx } from '../../database/db.service.js';
import { addDays, localDay } from '../scheduling/time.js';
import {
  formatWhatsappDate,
  formatWhatsappTime,
  statusLabel,
  type InteractiveOptionSpec,
  type WhatsappLang,
} from './whatsapp-copy.js';

export type WorkflowType =
  | 'IDLE'
  | 'NEW_BOOKING'
  | 'RESCHEDULING'
  | 'CANCELLATION'
  | 'APPOINTMENT_LOOKUP'
  | 'DOCTOR_INFORMATION'
  | 'CLINIC_INFORMATION';

export const DEFAULT_INACTIVITY_WARNING_MINUTES = 20;
export const DEFAULT_CONVERSATION_EXPIRY_MINUTES = 1440;
export const DEFAULT_RESUME_WINDOW_MINUTES = 1440;

const RESUMABLE_STATES = new Set([
  'SELECT_PATIENT',
  'SELECT_BOOKING_TARGET',
  'FAMILY_NAME',
  'FAMILY_RELATIONSHIP',
  'FAMILY_DISAMBIGUATE',
  'SELECT_BRANCH',
  'SELECT_DOCTOR',
  'SELECT_DATE',
  'SELECT_SLOT',
  'ENTER_NAME',
  'CONFIRM',
  'SELECT_APPOINTMENT',
  'APPOINTMENT_ACTIONS',
  'RESCHEDULE_BRANCH',
  'RESCHEDULE_DATE',
  'RESCHEDULE_SLOT',
  'RESCHEDULE_CONFIRM',
  'CANCEL_REASON',
  'CANCEL_CONFIRM',
]);

export function inferWorkflowType(state: string): WorkflowType {
  switch (state) {
    case 'SELECT_PATIENT':
    case 'SELECT_BOOKING_TARGET':
    case 'FAMILY_NAME':
    case 'FAMILY_RELATIONSHIP':
    case 'FAMILY_DISAMBIGUATE':
    case 'DUPLICATE_WARNING':
    case 'SELECT_BRANCH':
    case 'SELECT_DOCTOR':
    case 'SELECT_DATE':
    case 'SELECT_SLOT':
    case 'ENTER_NAME':
    case 'CONFIRM':
      return 'NEW_BOOKING';
    case 'RESCHEDULE_BRANCH':
    case 'RESCHEDULE_DATE':
    case 'RESCHEDULE_SLOT':
    case 'RESCHEDULE_CONFIRM':
      return 'RESCHEDULING';
    case 'CANCEL_REASON':
    case 'CANCEL_CONFIRM':
      return 'CANCELLATION';
    case 'SELECT_APPT_MODE':
    case 'SELECT_APPT_PATIENT':
    case 'SELECT_APPOINTMENT':
    case 'SELECT_PAST_APPOINTMENT':
    case 'APPOINTMENT_ACTIONS':
      return 'APPOINTMENT_LOOKUP';
    case 'INFO_SELECT_DOCTOR':
    case 'INFO_DOCTOR_DETAIL':
      return 'DOCTOR_INFORMATION';
    case 'INFO_MENU':
    case 'INFO_SELECT_BRANCH':
      return 'CLINIC_INFORMATION';
    default:
      return 'IDLE';
  }
}

export function isResumableState(state: string): boolean {
  return RESUMABLE_STATES.has(state);
}

/**
 * Returns true when an active conversation has been idle long enough (or restarted) that offering
 * an explicit "Continue / Start Again / Talk to Reception" prompt is safer than jumping blindly.
 */
export function shouldPromptResume(params: {
  state: string;
  lastInteractionAt: Date | null;
  expiresAt: Date;
  inactivityWarningMinutes: number;
  resumeWindowMinutes: number;
  now: Date;
}): boolean {
  if (!isResumableState(params.state)) return false;
  if (params.expiresAt <= params.now) return false;
  if (!params.lastInteractionAt) return false;
  const elapsedMs = params.now.getTime() - params.lastInteractionAt.getTime();
  const warnMs = Math.max(1, params.inactivityWarningMinutes) * 60_000;
  const windowMs = Math.max(warnMs, params.resumeWindowMinutes * 60_000);
  return elapsedMs >= warnMs && elapsedMs <= windowMs;
}

const WEEKDAY_EN = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const WEEKDAY_HI = ['', 'सोम', 'मंगल', 'बुध', 'गुरु', 'शुक्र', 'शनि', 'रवि'];

function formatMinute(min: number, lang: WhatsappLang): string {
  const h24 = Math.floor(min / 60);
  const m = min % 60;
  const suffix = h24 >= 12 ? (lang === 'hi' ? 'बजे' : 'PM') : (lang === 'hi' ? 'बजे' : 'AM');
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const mm = String(m).padStart(2, '0');
  if (lang === 'hi') {
    const part = h24 < 12 ? 'सुबह' : h24 < 17 ? 'दोपहर' : 'शाम';
    return `${part} ${h12}:${mm}`;
  }
  return `${h12}:${mm} ${suffix}`;
}

export interface BranchInfoView {
  id: string;
  name: string;
  phone: string | null;
  address: string | null;
  mapsUrl: string | null;
  facilities: string | null;
  workingHoursLines: string[];
  upcomingHolidays: { date: string; name: string }[];
}

export interface DoctorInfoView {
  id: string;
  displayName: string;
  specialization: string | null;
  qualification: string | null;
  experienceYears: number | null;
  description: string | null;
  branches: { id: string; name: string }[];
  weeklyTimings: string[];
}

function formatAddress(parts: (string | null | undefined)[]): string | null {
  const clean = parts.map((p) => p?.trim()).filter((p): p is string => Boolean(p));
  return clean.length > 0 ? clean.join(', ') : null;
}

function summarizeSessions(
  sessions: { weekday: number; startMinute: number; endMinute: number }[],
  lang: WhatsappLang,
): string[] {
  if (sessions.length === 0) return [];
  const names = lang === 'hi' ? WEEKDAY_HI : WEEKDAY_EN;
  const byDay = new Map<number, { startMinute: number; endMinute: number }[]>();
  for (const s of sessions) {
    const list = byDay.get(s.weekday) ?? [];
    list.push({ startMinute: s.startMinute, endMinute: s.endMinute });
    byDay.set(s.weekday, list);
  }
  const lines: string[] = [];
  for (let d = 1; d <= 7; d += 1) {
    const daySlots = byDay.get(d);
    if (!daySlots || daySlots.length === 0) continue;
    daySlots.sort((a, b) => a.startMinute - b.startMinute);
    const formatted = daySlots.map((s) => `${formatMinute(s.startMinute, lang)} – ${formatMinute(s.endMinute, lang)}`).join(', ');
    lines.push(`${names[d]}: ${formatted}`);
  }
  return lines;
}

export async function loadActiveBranchesInfo(
  tx: Tx,
  tenantId: string,
  clinicPhone: string | null,
  clinicAddress: (string | null | undefined)[],
  timezone: string,
  now: Date,
  lang: WhatsappLang,
): Promise<BranchInfoView[]> {
  const todayStr = localDay(now, timezone);
  const horizonStr = addDays(todayStr, 30);
  const [branches, holidays, sessions] = await Promise.all([
    tx.branch.findMany({
      where: { tenantId, isActive: true },
      orderBy: { name: 'asc' },
      select: {
        id: true,
        name: true,
        phone: true,
        addressLine: true,
        city: true,
        state: true,
        postalCode: true,
        mapsUrl: true,
        facilities: true,
      },
    }),
    tx.clinicHoliday.findMany({
      where: {
        tenantId,
        date: { gte: new Date(`${todayStr}T00:00:00Z`), lte: new Date(`${horizonStr}T00:00:00Z`) },
      },
      orderBy: { date: 'asc' },
      take: 10,
      select: { branchId: true, date: true, name: true },
    }),
    tx.doctorScheduleSession.findMany({
      where: {
        tenantId,
        schedule: { kind: 'WEEKLY', status: 'APPROVED', doctorProfile: { isActive: true, membership: { status: 'ACTIVE' } } },
      },
      select: { branchId: true, weekday: true, startMinute: true, endMinute: true },
    }),
  ]);

  return branches.map((b) => {
    const bSessions = sessions.filter((s) => s.branchId === b.id);
    const byDayBounds = new Map<number, { startMinute: number; endMinute: number }>();
    for (const s of bSessions) {
      const prev = byDayBounds.get(s.weekday);
      if (!prev) {
        byDayBounds.set(s.weekday, { startMinute: s.startMinute, endMinute: s.endMinute });
      } else {
        byDayBounds.set(s.weekday, {
          startMinute: Math.min(prev.startMinute, s.startMinute),
          endMinute: Math.max(prev.endMinute, s.endMinute),
        });
      }
    }
    const mergedSessions = Array.from(byDayBounds.entries()).map(([weekday, r]) => ({ weekday, ...r }));
    const bHolidays = holidays
      .filter((h) => !h.branchId || h.branchId === b.id)
      .map((h) => ({ date: h.date.toISOString().slice(0, 10), name: h.name }));
    return {
      id: b.id,
      name: b.name,
      phone: b.phone?.trim() || clinicPhone?.trim() || null,
      address: formatAddress([b.addressLine, b.city, b.state, b.postalCode]) ?? formatAddress(clinicAddress),
      mapsUrl: b.mapsUrl?.trim() || null,
      facilities: b.facilities?.trim() || null,
      workingHoursLines: summarizeSessions(mergedSessions, lang),
      upcomingHolidays: bHolidays,
    };
  });
}

export async function loadBranchDoctorsInfo(
  tx: Tx,
  tenantId: string,
  branchId: string | null,
  lang: WhatsappLang,
): Promise<DoctorInfoView[]> {
  const docs = await tx.doctorProfile.findMany({
    where: {
      tenantId,
      isActive: true,
      publicProfileEnabled: true,
      membership: {
        status: 'ACTIVE',
        ...(branchId
          ? {
              OR: [
                { branches: { some: { branchId } } },
                { branches: { none: {} } },
              ],
            }
          : {}),
      },
    },
    orderBy: { membership: { displayName: 'asc' } },
    select: {
      id: true,
      specialization: true,
      qualification: true,
      experienceYears: true,
      description: true,
      membership: {
        select: {
          displayName: true,
          branches: {
            where: { branch: { isActive: true } },
            select: { branch: { select: { id: true, name: true } } },
          },
        },
      },
      schedules: {
        where: { kind: 'WEEKLY', status: 'APPROVED' },
        orderBy: { effectiveFrom: 'desc' },
        take: 1,
        select: {
          sessions: {
            ...(branchId ? { where: { branchId } } : {}),
            select: { weekday: true, startMinute: true, endMinute: true },
          },
        },
      },
    },
  });

  return docs.map((d) => ({
    id: d.id,
    displayName: d.membership.displayName,
    specialization: d.specialization?.trim() || null,
    qualification: d.qualification?.trim() || null,
    experienceYears: d.experienceYears ?? null,
    description: d.description?.trim() || null,
    branches: d.membership.branches.map((mb) => mb.branch),
    weeklyTimings: summarizeSessions(d.schedules[0]?.sessions ?? [], lang),
  }));
}

export function formatBranchInfoText(clinicName: string, branch: BranchInfoView, lang: WhatsappLang): string {
  const lines: string[] = [clinicName, `${lang === 'hi' ? 'ब्रांच' : 'Branch'}: ${branch.name}`];
  if (branch.address) {
    lines.push(`${lang === 'hi' ? 'पता' : 'Address'}: ${branch.address}`);
  }
  if (branch.phone) {
    lines.push(`${lang === 'hi' ? 'संपर्क' : 'Contact'}: ${branch.phone}`);
  }
  if (branch.facilities) {
    lines.push(`${lang === 'hi' ? 'सुविधाएँ' : 'Facilities'}: ${branch.facilities}`);
  }
  if (branch.workingHoursLines.length > 0) {
    lines.push('');
    lines.push(lang === 'hi' ? 'खुलने का समय:' : 'Working Hours:');
    lines.push(...branch.workingHoursLines);
  }
  if (branch.upcomingHolidays.length > 0) {
    lines.push('');
    lines.push(lang === 'hi' ? 'आगामी अवकाश:' : 'Upcoming Holidays:');
    for (const h of branch.upcomingHolidays.slice(0, 5)) {
      lines.push(`• ${formatWhatsappDate(h.date, lang)} — ${h.name}`);
    }
  }
  if (branch.mapsUrl && /^https?:\/\//i.test(branch.mapsUrl)) {
    lines.push('');
    lines.push(`${lang === 'hi' ? 'लोकेशन' : 'Location'}: ${branch.mapsUrl}`);
  }
  return lines.join('\n');
}

export function formatDoctorInfoText(clinicName: string, doc: DoctorInfoView, branchName: string | null, lang: WhatsappLang): string {
  const lines: string[] = [doc.displayName];
  if (doc.specialization) {
    lines.push(`${lang === 'hi' ? 'विशेषज्ञता' : 'Specialty'}: ${doc.specialization}`);
  }
  if (doc.qualification) {
    lines.push(`${lang === 'hi' ? 'योग्यता' : 'Qualification'}: ${doc.qualification}`);
  }
  if (doc.experienceYears !== null && doc.experienceYears >= 0) {
    lines.push(
      lang === 'hi'
        ? `अनुभव: ${doc.experienceYears} वर्ष`
        : `Experience: ${doc.experienceYears} ${doc.experienceYears === 1 ? 'year' : 'years'}`,
    );
  }
  const locations = branchName
    ? `${clinicName} — ${branchName}`
    : doc.branches.length > 0
      ? doc.branches.map((b) => `${clinicName} — ${b.name}`).join(', ')
      : clinicName;
  lines.push(`${lang === 'hi' ? 'उपलब्ध स्थान' : 'Available at'}: ${locations}`);
  if (doc.weeklyTimings.length > 0) {
    lines.push('');
    lines.push(lang === 'hi' ? 'परामर्श समय:' : 'Consultation timings:');
    lines.push(...doc.weeklyTimings);
  } else {
    lines.push('');
    lines.push(
      lang === 'hi'
        ? 'उपलब्ध समय की सटीक जानकारी के लिए बुकिंग शुरू करें या रिसेप्शन से संपर्क करें।'
        : 'Start booking or contact reception for exact available appointment slots.',
    );
  }
  return lines.join('\n');
}

export function formatPastAppointmentsList(
  rows: {
    appointmentNumber: string;
    startsAt: Date;
    status: string;
    patient: { fullName: string };
    branch: { name: string };
    doctorProfile: { membership: { displayName: string } };
  }[],
  clinicName: string,
  timezone: string,
  showPatientName: boolean,
  lang: WhatsappLang,
): { text: string; options: InteractiveOptionSpec[] } {
  const lines: string[] = [
    lang === 'hi'
      ? `${clinicName} में आपकी पिछली अपॉइंटमेंट:`
      : `Your previous appointments at ${clinicName}:`,
    '',
  ];
  const options: InteractiveOptionSpec[] = [];
  rows.forEach((a, idx) => {
    const dateStr = formatWhatsappDate(localDay(a.startsAt, timezone), lang);
    const timeStr = formatWhatsappTime(a.startsAt.toISOString(), timezone, lang);
    const who = showPatientName ? `${a.patient.fullName} · ` : '';
    lines.push(
      `${idx + 1}. ${who}${a.doctorProfile.membership.displayName}\n` +
      `   ${dateStr} · ${timeStr} · ${a.branch.name}\n` +
      `   ${lang === 'hi' ? 'स्टेटस' : 'Status'}: ${statusLabel(a.status, lang)} · ${a.appointmentNumber}`,
    );
    options.push({
      id: `past:${a.appointmentNumber}`,
      title: `${who}${a.doctorProfile.membership.displayName} · ${dateStr}`,
      description: `${a.branch.name} · ${statusLabel(a.status, lang)}`,
    });
  });
  return { text: lines.join('\n'), options };
}
