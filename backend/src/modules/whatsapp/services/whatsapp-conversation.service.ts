import { Injectable } from '@nestjs/common';
import { DbService } from '../../../database/db.service.js';
import { WhatsappBookingService, type BookingReply } from '../whatsapp-booking.service.js';

/**
 * Provider-agnostic conversation service facade.
 * Reuses `WhatsappBookingService` directly so appointment booking, availability,
 * approval, double-booking protection, and consent logic live in one place.
 */
@Injectable()
export class WhatsappConversationService {
  constructor(
    private readonly db: DbService,
    private readonly booking: WhatsappBookingService,
  ) {}

  handleInboundMessage(params: {
    tenantId: string;
    accountId: string | null;
    fromPhone: string;
    phoneIndex: string;
    text: string | null;
    selectedOptionId?: string | null;
    providerMessageId?: string;
    now?: Date;
  }): Promise<BookingReply | null> {
    return this.booking.handleInboundMessage({
      ...params,
      selectedOptionId: params.selectedOptionId ?? undefined,
    });
  }

  /** Gracefully migrates votes from legacy WhatsApp poll messages into the new numbered menu. */
  handleLegacyPollVote(params: {
    tenantId: string;
    accountId: string | null;
    fromPhone: string;
    phoneIndex: string;
    pollMessageId: string;
    now?: Date;
  }): Promise<BookingReply | null> {
    return this.booking.handleLegacyPollVote(params);
  }

  async resetConversation(tenantId: string, phoneIndex: string): Promise<void> {
    await this.db.tenant({ tenantId, userId: '' }, (tx) =>
      tx.whatsappConversation.updateMany({
        where: { tenantId, phoneIndex },
        data: { state: 'IDLE', data: {} },
      }),
    );
  }
}
