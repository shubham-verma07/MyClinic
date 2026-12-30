import type { IntegrationStatus } from '../../../generated/prisma/enums.js';

export type WhatsappProviderKind = 'openwa' | 'meta' | 'none';

export type WhatsappProviderSessionStatus =
  | 'DISCONNECTED'
  | 'INITIALIZING'
  | 'QR_READY'
  | 'AUTHENTICATING'
  | 'CONNECTED'
  | 'ACTION_REQUIRED'
  | 'FAILED';

export interface WhatsappProviderCapabilities {
  /** Native clickable reply buttons (e.g. Meta Cloud API). When false, providers fall back to numbered text. */
  interactiveButtons: boolean;
  /** Native single-select list messages (e.g. Meta Cloud API). When false, providers fall back to numbered text. */
  interactiveList: boolean;
  /** Native WhatsApp poll creation support (strictly restricted to explicit non-booking polls). */
  polls: boolean;
}

export interface InteractiveOptionSpec {
  /** Stable machine-readable ID (e.g. `lang:hi`, `menu:book`, `branch:<uuid>`). Never depend on translated text. */
  id: string;
  /** Human-readable option label shown to the patient. */
  title: string;
  /** Optional secondary line (e.g. doctor specialty, slot availability, appointment details). */
  description?: string;
  /** Optional internal metadata (e.g. slot endsAt ISO string). */
  extra?: string;
}

export interface InteractivePromptSpec {
  kind: 'buttons' | 'list';
  header?: string;
  body: string;
  footer?: string;
  /** Label for the list-opener button on native interactive list messages (e.g. "Choose option"). */
  buttonLabel?: string;
  options: InteractiveOptionSpec[];
}

export interface NormalizedInboundMessage {
  provider: Exclude<WhatsappProviderKind, 'none'>;
  /** OpenWA sessionId or Meta phoneNumberId used to resolve tenant routing. */
  routingKey: string;
  providerMessageId: string;
  /** Normalized E.164 phone number (e.g. +919876543210). */
  from: string;
  timestamp: string | null;
  type: 'text' | 'interactive' | 'other';
  text: string | null;
  /** Machine-readable button/list reply ID when the provider delivers an interactive selection. */
  selectedOptionId?: string | null;
}

export interface NormalizedStatusUpdate {
  provider: Exclude<WhatsappProviderKind, 'none'>;
  routingKey: string;
  providerMessageId: string;
  status: 'SENT' | 'DELIVERED' | 'READ' | 'FAILED';
  errorCode: string | null;
  errorMessage: string | null;
}

export interface NormalizedSessionEvent {
  provider: Exclude<WhatsappProviderKind, 'none'>;
  routingKey: string;
  event: 'session.status' | 'session.qr' | 'session.authenticated' | 'session.disconnected';
  status: WhatsappProviderSessionStatus;
  phone?: string | null;
  reason?: string | null;
}

export interface NormalizedPollVote {
  provider: Exclude<WhatsappProviderKind, 'none'>;
  routingKey: string;
  pollMessageId: string;
  /** Normalized E.164 phone number of the voter/chat (after @lid resolution if needed). */
  from: string;
  selectedOptions: string[];
  pollName?: string | null;
  timestampMs: number;
}

export interface ParsedProviderWebhook {
  deliveryId?: string | null;
  idempotencyKey?: string | null;
  messages: NormalizedInboundMessage[];
  statuses: NormalizedStatusUpdate[];
  sessions: NormalizedSessionEvent[];
  pollVotes?: NormalizedPollVote[];
}

export interface SendTextMessageInput {
  tenantId: string;
  sessionId?: string;
  to: string;
  body: string;
  idempotencyKey?: string;
}

export interface SendInteractiveButtonsInput {
  tenantId: string;
  sessionId?: string;
  to: string;
  header?: string;
  body: string;
  footer?: string;
  buttons: InteractiveOptionSpec[];
  idempotencyKey?: string;
}

export interface SendInteractiveListInput {
  tenantId: string;
  sessionId?: string;
  to: string;
  header?: string;
  body: string;
  footer?: string;
  buttonLabel?: string;
  options: InteractiveOptionSpec[];
  idempotencyKey?: string;
}

/** Strictly reserved for explicitly requested non-booking polls (never booking/menus/reschedule/cancel). */
export interface SendPollMessageInput {
  tenantId: string;
  sessionId?: string;
  to: string;
  name: string;
  options: string[];
  allowMultipleAnswers?: boolean;
  quotedMessageId?: string;
  idempotencyKey?: string;
}

export interface SendTemplateMessageInput {
  tenantId: string;
  sessionId?: string;
  to: string;
  template: string;
  renderedText?: string;
  variables: Record<string, string>;
  idempotencyKey: string;
}

export interface SendMessageResult {
  providerMessageId: string;
  acceptedAt: Date;
  deliveredAs?: 'text' | 'interactive_buttons' | 'interactive_list' | 'poll';
  usedFallback?: 'text';
  fallbackReason?: string;
  verificationStatus?: 'handset_verified' | 'experimental_unverified';
}

export interface SessionStatusResult {
  provider: WhatsappProviderKind;
  configured: boolean;
  status: WhatsappProviderSessionStatus;
  integrationStatus: IntegrationStatus;
  sessionId?: string | null;
  sessionName?: string | null;
  displayPhone?: string | null;
  pushName?: string | null;
  qrCode?: string | null;
  gatewayHealthy?: boolean | null;
  lastError?: string | null;
  capabilities?: WhatsappProviderCapabilities;
}

export interface WebhookValidationInput {
  rawBody?: Buffer;
  signatureHeader?: string;
  secret: string;
}

export interface WebhookValidationResult {
  valid: boolean;
  reason?: string;
}

export const WHATSAPP_PROVIDER = Symbol('WHATSAPP_PROVIDER');

/**
 * Formats an interactive button/list prompt as a clean numbered plain-text WhatsApp message.
 * Used strictly as graceful fallback when a provider (such as OpenWA v0.42.1) does not expose
 * native outbound interactive button/list endpoints. Never produces WhatsApp poll UI.
 */
export function formatInteractiveFallbackText(prompt: InteractivePromptSpec): string {
  const parts: string[] = [];
  if (prompt.header?.trim()) parts.push(prompt.header.trim());
  if (prompt.body.trim()) parts.push(prompt.body.trim());
  if (prompt.options.length > 0) {
    const lines = prompt.options.map((opt, idx) => {
      const desc = opt.description?.trim();
      return desc ? `${idx + 1}. ${opt.title.trim()} — ${desc}` : `${idx + 1}. ${opt.title.trim()}`;
    });
    parts.push(lines.join('\n'));
  }
  if (prompt.footer?.trim()) parts.push(prompt.footer.trim());
  return parts.join('\n\n').slice(0, 4096);
}

/**
 * Provider-agnostic WhatsApp transport contract implemented by OpenWA (active)
 * and Meta WhatsApp Business Cloud API (future post-verification migration).
 */
export interface WhatsappProvider {
  readonly kind: WhatsappProviderKind;
  readonly capabilities: WhatsappProviderCapabilities;
  initialize(tenantId: string): Promise<SessionStatusResult>;
  sendTextMessage(input: SendTextMessageInput): Promise<SendMessageResult>;
  sendInteractiveButtons(input: SendInteractiveButtonsInput): Promise<SendMessageResult>;
  sendInteractiveList(input: SendInteractiveListInput): Promise<SendMessageResult>;
  /**
   * Sends a WhatsApp poll message. Reserved strictly for explicit non-booking polls.
   * Appointment booking, language selection, menus, rescheduling, and cancellation must NEVER call this.
   */
  sendPollMessage(input: SendPollMessageInput): Promise<SendMessageResult>;
  sendTemplateMessage(input: SendTemplateMessageInput): Promise<SendMessageResult>;
  processIncomingMessage(payload: unknown): ParsedProviderWebhook;
  getSessionStatus(tenantId: string): Promise<SessionStatusResult>;
  disconnectSession(tenantId: string, options?: { logout?: boolean }): Promise<void>;
  validateWebhook(input: WebhookValidationInput): WebhookValidationResult;
}
