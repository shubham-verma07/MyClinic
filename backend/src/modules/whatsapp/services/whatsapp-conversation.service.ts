import { Injectable } from '@nestjs/common';
import { DbService } from '../../../database/db.service.js';
import { WhatsappBookingService, type BookingReply, type ConversationState } from '../whatsapp-booking.service.js';
import type { PollOptionSpec } from '../whatsapp-copy.js';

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
    selectedOptionId?: string;
    now?: Date;
  }): Promise<BookingReply | null> {
    return this.booking.handleInboundMessage(params);
  }

  handlePollVote(params: {
    tenantId: string;
    accountId: string | null;
    fromPhone: string;
    phoneIndex: string;
    pollMessageId: string;
    selectedOptions: string[];
    now?: Date;
  }): Promise<BookingReply | null> {
    return this.booking.handlePollVote(params);
  }

  saveActivePoll(params: {
    tenantId: string;
    phoneIndex: string;
    pollMessageId: string;
    state: ConversationState;
    options: PollOptionSpec[];
  }): Promise<void> {
    return this.booking.saveActivePoll(params);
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
