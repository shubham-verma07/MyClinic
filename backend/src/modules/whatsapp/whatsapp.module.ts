import { Module } from '@nestjs/common';
import { AppointmentsModule } from '../appointments/appointments.module.js';
import { WHATSAPP_MESSENGER } from '../integrations/whatsapp/whatsapp.port.js';
import { SchedulingModule } from '../scheduling/scheduling.module.js';
import { WhatsappBookingService } from './whatsapp-booking.service.js';
import { WhatsappClient } from './whatsapp.client.js';
import { WhatsappController, WhatsappWebhookController } from './whatsapp.controller.js';
import { WhatsappService } from './whatsapp.service.js';
import { WhatsappWebhookService } from './whatsapp-webhook.service.js';

@Module({
  imports: [AppointmentsModule, SchedulingModule],
  controllers: [WhatsappController, WhatsappWebhookController],
  providers: [
    WhatsappClient,
    WhatsappService,
    WhatsappBookingService,
    WhatsappWebhookService,
    { provide: WHATSAPP_MESSENGER, useExisting: WhatsappService },
  ],
  exports: [WhatsappClient, WhatsappService, WhatsappBookingService, WHATSAPP_MESSENGER],
})
export class WhatsappModule {}
