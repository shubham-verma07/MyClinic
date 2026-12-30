import { ALLOWED_TEMPLATE_VARIABLES, type TemplateVariableMap } from '../notification-events.js';

const ALLOW_SET = new Set<string>(ALLOWED_TEMPLATE_VARIABLES);
const VARIABLE_ALIASES: Readonly<Record<string, keyof TemplateVariableMap>> = {
  patientName: 'patient_name',
  doctorName: 'doctor_name',
  clinicName: 'clinic_name',
  branchName: 'branch_name',
  appointmentNumber: 'appointment_number',
  appointmentDate: 'appointment_date',
  appointmentTime: 'appointment_time',
  clinicAddress: 'clinic_address',
  oldDate: 'old_date',
  oldTime: 'old_time',
  newDate: 'new_date',
  newTime: 'new_time',
  oldDoctorName: 'old_doctor_name',
  newDoctorName: 'new_doctor_name',
  oldBranchName: 'old_branch_name',
  newBranchName: 'new_branch_name',
  cancelledBy: 'cancelled_by',
  receptionPhone: 'reception_phone',
};
const VARIABLE_PATTERN = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;
const DANGEROUS_MARKUP_PATTERN =
  /<\s*script\b|<\s*iframe\b|<\s*object\b|<\s*embed\b|<\s*style\b|javascript:|vbscript:|data\s*:\s*text\/html|\bon[a-z]+\s*=/i;

export function resolveTemplateVariableKey(rawKey: string): keyof TemplateVariableMap | null {
  if (ALLOW_SET.has(rawKey)) return rawKey as keyof TemplateVariableMap;
  return VARIABLE_ALIASES[rawKey] ?? null;
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function extractTemplateVariables(text: string | null | undefined): string[] {
  if (!text) return [];
  const found = new Set<string>();
  for (const match of text.matchAll(VARIABLE_PATTERN)) {
    found.add(match[1]);
  }
  return [...found].sort();
}

export function sanitizeHeaderLine(text: string): string {
  return text.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
}

export interface TemplateValidationIssue {
  field: 'subject' | 'bodyText' | 'bodyHtml';
  reason: string;
}

export function validateTemplateContent(input: {
  subject?: string | null;
  bodyText: string;
  bodyHtml?: string | null;
}): { variables: string[]; issues: TemplateValidationIssue[] } {
  const issues: TemplateValidationIssue[] = [];
  const allVars = new Set<string>();

  const checkField = (field: TemplateValidationIssue['field'], value: string | null | undefined) => {
    if (!value) return;
    if (field === 'subject' && /[\r\n]/.test(value)) {
      issues.push({ field, reason: 'Subject must not contain newline characters.' });
    }
    if (DANGEROUS_MARKUP_PATTERN.test(value)) {
      issues.push({ field, reason: 'Scripts, event handlers, embeds, or javascript: URLs are not allowed.' });
    }
    for (const variable of extractTemplateVariables(value)) {
      const canonical = resolveTemplateVariableKey(variable);
      if (!canonical) {
        issues.push({ field, reason: `Unsupported template variable "{{${variable}}}".` });
      } else {
        allVars.add(canonical);
      }
    }
  };

  if (!input.bodyText.trim()) {
    issues.push({ field: 'bodyText', reason: 'Template text body cannot be empty.' });
  }
  checkField('subject', input.subject);
  checkField('bodyText', input.bodyText);
  checkField('bodyHtml', input.bodyHtml);

  return { variables: [...allVars].sort(), issues };
}

export function renderTemplate(
  template: { subject?: string | null; bodyText: string; bodyHtml?: string | null },
  variables: TemplateVariableMap,
  opts: { strict?: boolean } = {},
): { subject?: string; text: string; html: string; missingVariables: string[] } {
  const missing = new Set<string>();

  const replaceText = (raw: string, htmlEscapeValues: boolean): string =>
    raw.replace(VARIABLE_PATTERN, (_whole, rawKey: string) => {
      const key = resolveTemplateVariableKey(rawKey);
      if (!key) {
        missing.add(rawKey);
        return '';
      }
      const val = variables[key];
      if (val === undefined || val === null) {
        missing.add(key);
        return '';
      }
      const text = String(val);
      return htmlEscapeValues ? escapeHtml(text) : text;
    });

  const text = replaceText(template.bodyText, false);
  const subject = template.subject ? sanitizeHeaderLine(replaceText(template.subject, false)) : undefined;
  const html = template.bodyHtml
    ? replaceText(template.bodyHtml, true)
    : `<div style="font-family:sans-serif;line-height:1.5;color:#111827">${escapeHtml(text).replaceAll('\n', '<br>')}</div>`;

  if (opts.strict && missing.size > 0) {
    throw new Error(`Missing template variables: ${[...missing].sort().join(', ')}`);
  }

  return { subject, text, html, missingVariables: [...missing].sort() };
}

/** Checks whether a local HH:mm time falls inside a [start, end) quiet window (supports overnight wrap). */
export function isWithinQuietHours(localHm: string, startHm?: string | null, endHm?: string | null): boolean {
  if (!startHm || !endHm) return false;
  const parse = (hm: string) => {
    const m = /^(\d{2}):(\d{2})$/.exec(hm.trim());
    if (!m) return null;
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (h < 0 || h > 23 || min < 0 || min > 59) return null;
    return h * 60 + min;
  };
  const now = parse(localHm);
  const start = parse(startHm);
  const end = parse(endHm);
  if (now === null || start === null || end === null || start === end) return false;
  return start < end ? now >= start && now < end : now >= start || now < end;
}

/** Formats an instant as local HH:mm in the given IANA timezone. */
export function localHourMinute(instant: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(instant);
  const h = parts.find((p) => p.type === 'hour')?.value ?? '00';
  const m = parts.find((p) => p.type === 'minute')?.value ?? '00';
  return `${h}:${m}`;
}

/** Computes the next instant when quiet hours end (handles DST via iterative local minute stepping). */
export function nextQuietHoursEnd(instant: Date, timezone: string, startHm: string, endHm: string): Date {
  const hm = localHourMinute(instant, timezone);
  if (!isWithinQuietHours(hm, startHm, endHm)) return instant;
  const candidate = new Date(instant.getTime());
  // Step forward in 15-minute increments up to 24h; handles DST transitions cleanly.
  for (let i = 0; i < 96; i += 1) {
    candidate.setUTCMinutes(candidate.getUTCMinutes() + 15);
    if (!isWithinQuietHours(localHourMinute(candidate, timezone), startHm, endHm)) {
      return candidate;
    }
  }
  return new Date(instant.getTime() + 8 * 60 * 60_000);
}

/** Strips secrets and phone/email PII from upstream provider error strings. */
export function sanitizeNotificationError(raw: unknown): string {
  const text = raw instanceof Error ? raw.message : String(raw);
  return text
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
    .replace(/(api[_-]?key|authkey|token|secret|password)=([^&\s]+)/gi, '$1=[redacted]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[redacted-email]')
    .replace(/\+?\d{10,15}/g, '[redacted-phone]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500);
}
