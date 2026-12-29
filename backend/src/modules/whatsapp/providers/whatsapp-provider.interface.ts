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
 * Provider-agnostic WhatsApp transport contract implemented by OpenWA (active)
 * and Meta WhatsApp Business Cloud API (future post-verification migration).
 */
export interface WhatsappProvider {
  readonly kind: WhatsappProviderKind;
  initialize(tenantId: string): Promise<SessionStatusResult>;
  sendTextMessage(input: SendTextMessageInput): Promise<SendMessageResult>;
  sendTemplateMessage(input: SendTemplateMessageInput): Promise<SendMessageResult>;
  processIncomingMessage(payload: unknown): ParsedProviderWebhook;
  getSessionStatus(tenantId: string): Promise<SessionStatusResult>;
  disconnectSession(tenantId: string, options?: { logout?: boolean }): Promise<void>;
  validateWebhook(input: WebhookValidationInput): WebhookValidationResult;
}
