import { Module } from '@nestjs/common';
import { IdempotencyService } from '../appointments/idempotency.service.js';
import { NumberingService } from '../appointments/numbering.service.js';
import { GoogleCalendarModule } from '../google-calendar/google-calendar.module.js';
import { OutboxModule } from '../notifications/outbox.module.js';
import { SchedulingModule } from '../scheduling/scheduling.module.js';
import { AlternativesService } from './alternatives.service.js';
import { CheckInQueueService } from './check-in-queue.service.js';
import { DoctorSubstitutionService } from './doctor-substitution.service.js';
import { FeedbackService } from './feedback.service.js';
import { NoShowService } from './no-show.service.js';
import {
  AppointmentOperationsController,
  NoShowController,
  PatientQueueController,
  PublicCheckInController,
  WaitingListController,
} from './operations.controller.js';
import {
  AppointmentAutomationController,
  DoctorSubstitutionsController,
  FeedbackController,
  PatientAutomationController,
  PublicFeedbackController,
} from './phase-c.controller.js';
import { QueueEventsService } from './queue-events.service.js';
import { RebookingService } from './rebooking.service.js';
import { WaitingListService } from './waiting-list.service.js';
import { WalkInService } from './walk-in.service.js';

@Module({
  imports: [SchedulingModule, OutboxModule, GoogleCalendarModule],
  controllers: [
    WaitingListController,
    AppointmentAutomationController,
    AppointmentOperationsController,
    DoctorSubstitutionsController,
    PatientAutomationController,
    FeedbackController,
    PublicFeedbackController,
    PatientQueueController,
    NoShowController,
    PublicCheckInController,
  ],
  providers: [
    NumberingService,
    IdempotencyService,
    QueueEventsService,
    CheckInQueueService,
    NoShowService,
    WaitingListService,
    WalkInService,
    DoctorSubstitutionService,
    AlternativesService,
    FeedbackService,
    RebookingService,
  ],
  exports: [
    QueueEventsService,
    CheckInQueueService,
    NoShowService,
    WaitingListService,
    WalkInService,
    DoctorSubstitutionService,
    AlternativesService,
    FeedbackService,
    RebookingService,
  ],
})
export class OperationsModule {}
