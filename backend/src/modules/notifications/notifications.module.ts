import { Module } from '@nestjs/common';
import { WhatsappModule } from '../whatsapp/whatsapp.module.js';
import { AutomationService } from './automation.service.js';
import { NotificationWebhooksController } from './notification-webhooks.controller.js';
import {
  AutomationRulesController,
  NotificationDeliveriesController,
  NotificationPreferencesController,
  NotificationProvidersController,
  NotificationsController,
  NotificationTemplatesController,
} from './notifications.controller.js';
import { NotificationsService } from './notifications.service.js';
import { NotificationsWorkerRunner } from './notifications.worker.js';
import { EmailNotificationAdapter } from './providers/email.adapter.js';
import { SmsNotificationAdapter } from './providers/sms.adapter.js';
import { WhatsappNotificationAdapter } from './providers/whatsapp.adapter.js';

@Module({
  imports: [WhatsappModule],
  controllers: [
    NotificationsController,
    NotificationPreferencesController,
    NotificationTemplatesController,
    AutomationRulesController,
    NotificationDeliveriesController,
    NotificationProvidersController,
    NotificationWebhooksController,
  ],
  providers: [
    EmailNotificationAdapter,
    SmsNotificationAdapter,
    WhatsappNotificationAdapter,
    AutomationService,
    NotificationsService,
    NotificationsWorkerRunner,
  ],
  exports: [
    AutomationService,
    NotificationsService,
    NotificationsWorkerRunner,
  ],
})
export class NotificationsModule {}
