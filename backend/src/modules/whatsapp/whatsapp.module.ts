import { Module } from '@nestjs/common';
import { WHATSAPP_MESSENGER } from '../integrations/whatsapp/whatsapp.port.js';
import { WhatsappClient } from './whatsapp.client.js';
import { WhatsappController, WhatsappWebhookController } from './whatsapp.controller.js';
import { WhatsappService } from './whatsapp.service.js';
import { WhatsappWebhookService } from './whatsapp-webhook.service.js';

@Module({
  controllers: [WhatsappController, WhatsappWebhookController],
  providers: [
    WhatsappClient,
    WhatsappService,
    WhatsappWebhookService,
    { provide: WHATSAPP_MESSENGER, useExisting: WhatsappService },
  ],
  exports: [WhatsappClient, WhatsappService, WHATSAPP_MESSENGER],
})
export class WhatsappModule {}
