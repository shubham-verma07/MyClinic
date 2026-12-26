/**
 * Phase 2 boundary: one WhatsApp Business Cloud API account per clinic.
 *
 * Storage: `whatsapp_accounts` (RLS-protected; tokens encrypted before insert).
 * Inbound webhooks carry no user. Resolve the clinic from the globally unique
 * `phone_number_id` after checking Meta's signature, then use DbService.tenant().
 */
export const WHATSAPP_MESSENGER = Symbol('WHATSAPP_MESSENGER');

export interface WhatsappMessenger {
  /** `idempotencyKey` must be stable across retries of the same notification. */
  sendTemplate(message: {
    tenantId: string;
    to: string;
    template: string;
    variables: Record<string, string>;
    idempotencyKey: string;
  }): Promise<{ providerMessageId: string }>;
}
