import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.js';
import { AppointmentsModule } from '../appointments/appointments.module.js';
import { WHATSAPP_MESSENGER } from '../integrations/whatsapp/whatsapp.port.js';
import { OperationsModule } from '../operations/operations.module.js';
import { PrivacyModule } from '../privacy/privacy.module.js';
import { SchedulingModule } from '../scheduling/scheduling.module.js';
import { MetaCloudApiProvider } from './providers/meta/meta-cloud-api.provider.js';
import { OpenWaClient } from './providers/openwa/openwa.client.js';
import { OpenWaProvider } from './providers/openwa/openwa.provider.js';
import { OpenWaWebhookController } from './providers/openwa/openwa.webhook.controller.js';
import { OpenWaWebhookService } from './providers/openwa/openwa.webhook.service.js';
import { WHATSAPP_PROVIDER } from './providers/whatsapp-provider.interface.js';
import { WhatsappConversationService } from './services/whatsapp-conversation.service.js';
import { WhatsappMessageService } from './services/whatsapp-message.service.js';
import { WhatsappSessionService } from './services/whatsapp-session.service.js';
import { WhatsappBookingService } from './whatsapp-booking.service.js';
import { WhatsappClient } from './whatsapp.client.js';
import { WhatsappController, WhatsappWebhookController } from './whatsapp.controller.js';
import { WhatsappService } from './whatsapp.service.js';
import { WhatsappWebhookService } from './whatsapp-webhook.service.js';

@Module({
  imports: [AppointmentsModule, OperationsModule, SchedulingModule, PrivacyModule],
  controllers: [WhatsappController, WhatsappWebhookController, OpenWaWebhookController],
  providers: [
    WhatsappClient,
    OpenWaClient,
    WhatsappBookingService,
    WhatsappConversationService,
    WhatsappMessageService,
    WhatsappSessionService,
    OpenWaProvider,
    MetaCloudApiProvider,
    {
      provide: WHATSAPP_PROVIDER,
      inject: [ConfigService, OpenWaProvider, MetaCloudApiProvider],
      useFactory: (config: ConfigService<Env, true>, openwa: OpenWaProvider, meta: MetaCloudApiProvider) =>
        config.get('WHATSAPP_PROVIDER', { infer: true }) === 'openwa' ? openwa : meta,
    },
    WhatsappService,
    WhatsappWebhookService,
    OpenWaWebhookService,
    { provide: WHATSAPP_MESSENGER, useExisting: WhatsappService },
  ],
  exports: [
    WhatsappClient,
    OpenWaClient,
    WhatsappService,
    WhatsappBookingService,
    WhatsappConversationService,
    WhatsappMessageService,
    WhatsappSessionService,
    OpenWaProvider,
    MetaCloudApiProvider,
    WHATSAPP_PROVIDER,
    WHATSAPP_MESSENGER,
  ],
})
export class WhatsappModule {}
