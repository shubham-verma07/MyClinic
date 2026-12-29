import { Module } from '@nestjs/common';
import { GoogleCalendarClient } from './google-calendar.client.js';
import {
  CalendarConflictsController,
  DoctorGoogleCalendarController,
  GoogleCalendarWebhookController,
  GoogleIntegrationController,
} from './google-calendar.controller.js';
import { GoogleCalendarQueueService } from './google-calendar.queue.js';
import { GoogleCalendarService } from './google-calendar.service.js';
import { GoogleCalendarSyncService } from './google-calendar-sync.service.js';
import { GoogleCalendarWorkerRunner } from './google-calendar.worker.js';
import { GoogleOAuthService } from './google-oauth.service.js';

@Module({
  controllers: [
    DoctorGoogleCalendarController,
    GoogleIntegrationController,
    GoogleCalendarWebhookController,
    CalendarConflictsController,
  ],
  providers: [
    GoogleCalendarClient,
    GoogleOAuthService,
    GoogleCalendarSyncService,
    GoogleCalendarQueueService,
    GoogleCalendarService,
    GoogleCalendarWorkerRunner,
  ],
  exports: [
    GoogleCalendarClient,
    GoogleOAuthService,
    GoogleCalendarSyncService,
    GoogleCalendarQueueService,
    GoogleCalendarService,
    GoogleCalendarWorkerRunner,
  ],
})
export class GoogleCalendarModule {}
