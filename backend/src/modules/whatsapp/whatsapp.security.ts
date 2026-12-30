import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export interface ParsedWhatsappInboundMessage {
  phoneNumberId: string;
  providerMessageId: string;
  from: string;
  timestamp: string | null;
  type: 'text' | 'interactive' | 'other';
  text: string | null;
  selectedOptionId?: string | null;
}

export interface ParsedWhatsappStatusUpdate {
  phoneNumberId: string;
  providerMessageId: string;
  recipientId: string | null;
  status: 'SENT' | 'DELIVERED' | 'READ' | 'FAILED';
  errorCode: string | null;
  errorMessage: string | null;
}

export interface ParsedWhatsappWebhook {
  messages: ParsedWhatsappInboundMessage[];
  statuses: ParsedWhatsappStatusUpdate[];
}

export type InboundCommand = 'STOP' | 'START' | 'STATUS' | 'BOOK' | 'CANCEL' | 'LANGUAGE' | 'HELP' | 'UNKNOWN';

export function hashVerifyToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Verifies Meta's X-Hub-Signature-256 header against the exact raw request bytes. */
export function verifyMetaSignature(
  rawBody: Buffer | undefined,
  signatureHeader: string | undefined,
  appSecret: string,
): boolean {
  if (!rawBody || !signatureHeader || !appSecret) return false;
  if (!signatureHeader.startsWith('sha256=')) return false;
  const providedHex = signatureHeader.slice('sha256='.length).trim();
  if (!/^[0-9a-f]{64}$/i.test(providedHex)) return false;
  const expected = createHmac('sha256', appSecret).update(rawBody).digest();
  const provided = Buffer.from(providedHex, 'hex');
  if (expected.length !== provided.length) return false;
  return timingSafeEqual(expected, provided);
}

/** Normalizes digits into E.164 with India (+91) default for 10-digit mobile numbers. */
export function normalizeWhatsappPhone(input: string): string | null {
  const cleaned = input.replace(/[\s()-]/g, '');
  if (/^\+[1-9]\d{7,14}$/.test(cleaned)) return cleaned;
  if (/^\d{10}$/.test(cleaned)) return `+91${cleaned}`;
  if (/^[1-9]\d{7,14}$/.test(cleaned)) return `+${cleaned}`;
  return null;
}

export function phoneLast4(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 4 ? digits.slice(-4) : null;
}

/** Redacts tokens, secrets and full phone numbers from upstream error strings. */
export function sanitizeWhatsappError(message: string): string {
  return message
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
    .replace(/\+?\d{10,15}/g, '[redacted-phone]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500);
}

export function classifyInboundCommand(text: string | null | undefined): InboundCommand {
  if (!text) return 'UNKNOWN';
  const normalized = text.trim().toLowerCase();
  if (/^(stop|unsubscribe|opt ?out|dnd|बंद|रोकें)\b/.test(normalized)) return 'STOP';
  if (/^(start|subscribe|opt ?in|शुरू)\b/.test(normalized)) return 'START';
  if (/^(lang|language|change language|भाषा|भाषा बदलें)\b/.test(normalized)) return 'LANGUAGE';
  if (/^(status|my\s+appointments?|appointments?|my\s+visits?|schedule|मेरी अपॉइंटमेंट)\b/.test(normalized)) return 'STATUS';
  if (/^(book|new appointment|appointment|बुक)\b/.test(normalized)) return 'BOOK';
  if (/^(cancel|रद्द)\b/.test(normalized)) return 'CANCEL';
  if (/^(help|menu|hi|hello|namaste|नमस्ते|मेनू|मदद)\b/.test(normalized)) return 'HELP';
  return 'UNKNOWN';
}

export function parseWhatsappWebhook(payload: unknown): ParsedWhatsappWebhook {
  const messages: ParsedWhatsappInboundMessage[] = [];
  const statuses: ParsedWhatsappStatusUpdate[] = [];
  if (!payload || typeof payload !== 'object') return { messages, statuses };

  const entries = (payload as { entry?: unknown[] }).entry;
  if (!Array.isArray(entries)) return { messages, statuses };

  for (const entry of entries) {
    const changes = (entry as { changes?: unknown[] })?.changes;
    if (!Array.isArray(changes)) continue;
    for (const change of changes) {
      const value = (change as { value?: Record<string, unknown> })?.value;
      if (!value || typeof value !== 'object') continue;
      const phoneNumberId = (value.metadata as { phone_number_id?: unknown } | undefined)?.phone_number_id;
      if (typeof phoneNumberId !== 'string' || !phoneNumberId.trim()) continue;

      if (Array.isArray(value.messages)) {
        for (const msg of value.messages) {
          if (!msg || typeof msg !== 'object') continue;
          const m = msg as Record<string, unknown>;
          const id = typeof m.id === 'string' ? m.id : null;
          const fromRaw = typeof m.from === 'string' ? m.from : null;
          const from = fromRaw ? normalizeWhatsappPhone(fromRaw) : null;
          if (!id || !from) continue;

          const rawType = typeof m.type === 'string' ? m.type : 'other';
          let type: ParsedWhatsappInboundMessage['type'] = 'other';
          let text: string | null = null;
          let selectedOptionId: string | null = null;
          if (rawType === 'text' && m.text && typeof m.text === 'object') {
            type = 'text';
            const body = (m.text as { body?: unknown }).body;
            text = typeof body === 'string' ? body.trim().slice(0, 500) : null;
          } else if (rawType === 'interactive' && m.interactive && typeof m.interactive === 'object') {
            type = 'interactive';
            const interactive = m.interactive as {
              button_reply?: { title?: unknown; id?: unknown };
              list_reply?: { title?: unknown; id?: unknown };
            };
            const rawId = interactive.button_reply?.id ?? interactive.list_reply?.id;
            if (typeof rawId === 'string' && rawId.trim()) {
              selectedOptionId = rawId.trim().slice(0, 200);
            }
            const picked = interactive.button_reply?.title ?? interactive.button_reply?.id
              ?? interactive.list_reply?.title ?? interactive.list_reply?.id;
            text = typeof picked === 'string' ? picked.trim().slice(0, 200) : null;
          }

          messages.push({
            phoneNumberId,
            providerMessageId: id,
            from,
            timestamp: typeof m.timestamp === 'string' ? m.timestamp : null,
            type,
            text,
            ...(selectedOptionId ? { selectedOptionId } : {}),
          });
        }
      }

      if (Array.isArray(value.statuses)) {
        for (const st of value.statuses) {
          if (!st || typeof st !== 'object') continue;
          const s = st as Record<string, unknown>;
          const id = typeof s.id === 'string' ? s.id : null;
          const rawStatus = typeof s.status === 'string' ? s.status.toUpperCase() : '';
          if (!id) continue;
          if (rawStatus !== 'SENT' && rawStatus !== 'DELIVERED' && rawStatus !== 'READ' && rawStatus !== 'FAILED') {
            continue;
          }
          const firstErr = Array.isArray(s.errors) && s.errors[0] && typeof s.errors[0] === 'object'
            ? (s.errors[0] as { code?: unknown; title?: unknown; message?: unknown })
            : undefined;
          statuses.push({
            phoneNumberId,
            providerMessageId: id,
            recipientId: typeof s.recipient_id === 'string' ? s.recipient_id : null,
            status: rawStatus,
            errorCode: firstErr?.code !== undefined ? String(firstErr.code).slice(0, 80) : null,
            errorMessage: firstErr
              ? sanitizeWhatsappError(String(firstErr.title ?? firstErr.message ?? 'Delivery failed'))
              : null,
          });
        }
      }
    }
  }

  return { messages, statuses };
}

export function buildTemplateComponents(variables: Record<string, string>) {
  const entries = Object.entries(variables)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, value]) => ({ type: 'text' as const, text: value.slice(0, 200) }));
  return entries.length > 0 ? [{ type: 'body' as const, parameters: entries }] : [];
}
