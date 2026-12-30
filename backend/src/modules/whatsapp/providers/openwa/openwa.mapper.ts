import { createHmac, timingSafeEqual } from 'node:crypto';
import type { IntegrationStatus } from '../../../../generated/prisma/enums.js';
import { normalizeWhatsappPhone } from '../../whatsapp.security.js';
import type {
  NormalizedInboundMessage,
  NormalizedPollVote,
  NormalizedSessionEvent,
  NormalizedStatusUpdate,
  ParsedProviderWebhook,
  WhatsappProviderSessionStatus,
} from '../whatsapp-provider.interface.js';

/** Exact event names supported by OpenWA v0.42.1 (`CreateWebhookDto.events`). */
export const OPENWA_SUBSCRIBED_EVENTS = [
  'message.received',
  'message.ack',
  'message.failed',
  'poll.vote',
  'session.status',
  'session.qr',
  'session.authenticated',
  'session.disconnected',
] as const;

/** Formats a phone number into OpenWA's individual chatId (`<digits>@c.us`). */
export function toOpenWaChatId(phone: string): string | null {
  const normalized = normalizeWhatsappPhone(phone);
  if (!normalized) return null;
  return `${normalized.slice(1)}@c.us`;
}

/**
 * Extracts a normalized E.164 phone number from an OpenWA JID/chatId (`<digits>@c.us` or
 * `<digits>:<device>@s.whatsapp.net`). Rejects groups, broadcasts, newsletters, and unresolvable LIDs.
 */
export function fromOpenWaChatId(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.includes('@g.us') || trimmed.includes('@broadcast') || trimmed.includes('@newsletter') || trimmed.includes('@lid')) {
    return null;
  }
  const beforeAt = trimmed.split('@')[0] ?? '';
  const withoutDevice = beforeAt.split(':')[0] ?? '';
  return normalizeWhatsappPhone(withoutDevice);
}

/** Normalizes a clinic session name to OpenWA's alphanumeric-and-hyphen rule (3-50 chars). */
export function sanitizeOpenWaSessionName(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 50);
  if (cleaned.length >= 3) return cleaned;
  return `docdin-${cleaned || 'clinic'}`.slice(0, 50);
}

export function mapOpenWaSessionStatus(raw: string | null | undefined): WhatsappProviderSessionStatus {
  switch ((raw ?? '').toLowerCase()) {
    case 'ready':
      return 'CONNECTED';
    case 'qr_ready':
      return 'QR_READY';
    case 'authenticating':
      return 'AUTHENTICATING';
    case 'created':
    case 'initializing':
      return 'INITIALIZING';
    case 'action_required':
      return 'ACTION_REQUIRED';
    case 'failed':
      return 'FAILED';
    case 'disconnected':
    default:
      return 'DISCONNECTED';
  }
}

export function mapSessionToIntegrationStatus(status: WhatsappProviderSessionStatus): IntegrationStatus {
  switch (status) {
    case 'CONNECTED':
      return 'CONNECTED';
    case 'INITIALIZING':
    case 'AUTHENTICATING':
      return 'CONNECTING';
    case 'QR_READY':
      return 'PENDING';
    case 'ACTION_REQUIRED':
    case 'FAILED':
      return 'ERROR';
    case 'DISCONNECTED':
    default:
      return 'DISCONNECTED';
  }
}

/**
 * Maps OpenWA v0.42.1 `message.ack` / `message.failed` neutral `DeliveryStatus` strings
 * (and legacy integer ack codes) onto DocDin's monotonic delivery status values.
 */
export function mapOpenWaAckStatus(
  raw: string | number | null | undefined,
): NormalizedStatusUpdate['status'] | null {
  if (typeof raw === 'string') {
    switch (raw.toLowerCase()) {
      case 'sent':
        return 'SENT';
      case 'delivered':
        return 'DELIVERED';
      case 'read':
      case 'played':
        return 'READ';
      case 'failed':
      case 'error':
        return 'FAILED';
      default:
        return null;
    }
  }
  if (typeof raw === 'number') {
    if (raw === -1) return 'FAILED';
    if (raw === 1) return 'SENT';
    if (raw === 2) return 'DELIVERED';
    if (raw >= 3) return 'READ';
  }
  return null;
}

/**
 * Verifies OpenWA's `X-OpenWA-Signature: sha256=<hex>` HMAC-SHA256 header against exact raw bytes.
 */
export function verifyOpenWaSignature(
  rawBody: Buffer | undefined,
  signatureHeader: string | undefined,
  secret: string,
): boolean {
  if (!rawBody || !signatureHeader || !secret) return false;
  if (!signatureHeader.startsWith('sha256=')) return false;
  const providedHex = signatureHeader.slice('sha256='.length).trim();
  if (!/^[0-9a-f]{64}$/i.test(providedHex)) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  const provided = Buffer.from(providedHex, 'hex');
  if (expected.length !== provided.length) return false;
  return timingSafeEqual(expected, provided);
}

/**
 * Parses an OpenWA v0.42.1 webhook envelope (`{ event, timestamp, sessionId, idempotencyKey, deliveryId, data }`)
 * into provider-neutral DocDin events.
 */
export function parseOpenWaWebhook(payload: unknown): ParsedProviderWebhook {
  const messages: NormalizedInboundMessage[] = [];
  const statuses: NormalizedStatusUpdate[] = [];
  const sessions: NormalizedSessionEvent[] = [];
  const pollVotes: NormalizedPollVote[] = [];

  if (!payload || typeof payload !== 'object') {
    return { messages, statuses, sessions, pollVotes };
  }

  const envelope = payload as Record<string, unknown>;
  const event = typeof envelope.event === 'string' ? envelope.event : '';
  const sessionId = typeof envelope.sessionId === 'string' ? envelope.sessionId.trim() : '';
  const deliveryId = typeof envelope.deliveryId === 'string' ? envelope.deliveryId : null;
  const idempotencyKey = typeof envelope.idempotencyKey === 'string' ? envelope.idempotencyKey : null;
  const data = envelope.data && typeof envelope.data === 'object'
    ? (envelope.data as Record<string, unknown>)
    : {};

  if (!event || !sessionId) {
    return { deliveryId, idempotencyKey, messages, statuses, sessions };
  }

  if (event === 'message.received') {
    const fromMe = Boolean(data.fromMe);
    const isGroup = Boolean(data.isGroup);
    const isStatusBroadcast = Boolean(data.isStatusBroadcast);
    if (fromMe || isGroup || isStatusBroadcast) {
      return { deliveryId, idempotencyKey, messages, statuses, sessions };
    }
    const id = typeof data.id === 'string' ? data.id : null;
    const rawSender = typeof data.from === 'string' ? data.from : typeof data.chatId === 'string' ? data.chatId : null;
    const from = fromOpenWaChatId(rawSender);
    if (!id || !from) {
      return { deliveryId, idempotencyKey, messages, statuses, sessions };
    }
    const rawType = typeof data.type === 'string' ? data.type.toLowerCase() : 'other';
    const rawBody = typeof data.body === 'string' ? data.body.trim().slice(0, 500) : null;
    const selectedOptionId = extractOpenWaSelectedOptionId(data);
    const type: NormalizedInboundMessage['type'] = rawType === 'text' || rawType === 'chat'
      ? (selectedOptionId ? 'interactive' : 'text')
      : rawType.includes('button') || rawType.includes('list') || rawType === 'interactive' || selectedOptionId
        ? 'interactive'
        : 'other';

    messages.push({
      provider: 'openwa',
      routingKey: sessionId,
      providerMessageId: id,
      from,
      timestamp: data.timestamp !== undefined ? String(data.timestamp) : null,
      type,
      text: rawBody || selectedOptionId || null,
      ...(selectedOptionId ? { selectedOptionId } : {}),
    });
    return { deliveryId, idempotencyKey, messages, statuses, sessions };
  }

  if (event === 'message.ack' || event === 'message.failed') {
    const messageId = typeof data.messageId === 'string'
      ? data.messageId
      : typeof data.id === 'string'
        ? data.id
        : null;
    const mapped = event === 'message.failed'
      ? 'FAILED'
      : mapOpenWaAckStatus(
        typeof data.status === 'string' || typeof data.status === 'number'
          ? data.status
          : typeof data.ack === 'number'
            ? data.ack
            : null,
      );
    if (messageId && mapped) {
      statuses.push({
        provider: 'openwa',
        routingKey: sessionId,
        providerMessageId: messageId,
        status: mapped,
        errorCode: mapped === 'FAILED' ? 'DELIVERY_FAILED' : null,
        errorMessage: mapped === 'FAILED' && typeof data.error === 'string'
          ? data.error.slice(0, 500)
          : mapped === 'FAILED'
            ? 'OpenWA reported message delivery failure'
            : null,
      });
    }
    return { deliveryId, idempotencyKey, messages, statuses, sessions };
  }

  if (event === 'poll.vote') {
    const pollMessageId = typeof data.pollMessageId === 'string' ? data.pollMessageId.trim() : '';
    const rawVoter = typeof data.voterId === 'string' && data.voterId.trim()
      ? data.voterId
      : typeof data.chatId === 'string'
        ? data.chatId
        : null;
    const from = fromOpenWaChatId(rawVoter);
    const selectedOptions = Array.isArray(data.selectedOptions)
      ? data.selectedOptions.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim().slice(0, 100))
      : [];
    const timestampMs = typeof data.timestampMs === 'number' && Number.isFinite(data.timestampMs)
      ? Math.floor(data.timestampMs)
      : typeof data.timestamp === 'number' && Number.isFinite(data.timestamp)
        ? Math.floor(data.timestamp * 1000)
        : Date.now();
    const pollName = typeof data.pollName === 'string' ? data.pollName.slice(0, 255) : null;
    if (pollMessageId && from && selectedOptions.length > 0) {
      pollVotes.push({
        provider: 'openwa',
        routingKey: sessionId,
        pollMessageId,
        from,
        selectedOptions,
        pollName,
        timestampMs,
      });
    }
    return { deliveryId, idempotencyKey, messages, statuses, sessions, pollVotes };
  }

  if (event === 'session.status') {
    sessions.push({
      provider: 'openwa',
      routingKey: sessionId,
      event: 'session.status',
      status: mapOpenWaSessionStatus(typeof data.status === 'string' ? data.status : undefined),
    });
  } else if (event === 'session.qr') {
    sessions.push({
      provider: 'openwa',
      routingKey: sessionId,
      event: 'session.qr',
      status: 'QR_READY',
    });
  } else if (event === 'session.authenticated') {
    sessions.push({
      provider: 'openwa',
      routingKey: sessionId,
      event: 'session.authenticated',
      status: 'CONNECTED',
      phone: typeof data.phone === 'string' ? normalizeWhatsappPhone(data.phone) : null,
    });
  } else if (event === 'session.disconnected') {
    sessions.push({
      provider: 'openwa',
      routingKey: sessionId,
      event: 'session.disconnected',
      status: 'DISCONNECTED',
      reason: typeof data.reason === 'string' ? data.reason.slice(0, 240) : null,
    });
  }

  return { deliveryId, idempotencyKey, messages, statuses, sessions, pollVotes };
}

/**
 * Extracts a stable machine-readable interactive button/list reply ID from OpenWA/Baileys payloads
 * when present, without trusting translated display labels.
 */
function extractOpenWaSelectedOptionId(data: Record<string, unknown>): string | null {
  const direct = data.selectedButtonId
    ?? data.selectedRowId
    ?? data.buttonId
    ?? data.rowId
    ?? (data.button && typeof data.button === 'object' ? (data.button as Record<string, unknown>).id : null)
    ?? (data.listReply && typeof data.listReply === 'object' ? (data.listReply as Record<string, unknown>).rowId : null);
  if (typeof direct === 'string' && direct.trim()) {
    return direct.trim().slice(0, 200);
  }
  const interactive = data.interactive && typeof data.interactive === 'object'
    ? (data.interactive as Record<string, unknown>)
    : null;
  if (interactive) {
    const btn = interactive.button_reply as { id?: unknown } | undefined;
    const row = interactive.list_reply as { id?: unknown } | undefined;
    const nested = btn?.id ?? row?.id;
    if (typeof nested === 'string' && nested.trim()) {
      return nested.trim().slice(0, 200);
    }
  }
  const nativeFlow = data.nativeFlowResponseMessage && typeof data.nativeFlowResponseMessage === 'object'
    ? (data.nativeFlowResponseMessage as Record<string, unknown>)
    : null;
  if (nativeFlow && typeof nativeFlow.paramsJson === 'string') {
    try {
      const parsed = JSON.parse(nativeFlow.paramsJson) as { id?: unknown };
      if (typeof parsed.id === 'string' && parsed.id.trim()) {
        return parsed.id.trim().slice(0, 200);
      }
    } catch {
      return null;
    }
  }
  return null;
}
