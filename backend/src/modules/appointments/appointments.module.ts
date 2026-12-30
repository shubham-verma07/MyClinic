import { Module } from '@nestjs/common';
import { GoogleCalendarModule } from '../google-calendar/google-calendar.module.js';
import { OutboxModule } from '../notifications/outbox.module.js';
import { OperationsModule } from '../operations/operations.module.js';
import { SchedulingModule } from '../scheduling/scheduling.module.js';
import { AppointmentsLifecycleService } from './appointments-lifecycle.service.js';
import { AppointmentsController } from './appointments.controller.js';
import { AppointmentsService } from './appointments.service.js';
import { IdempotencyService } from './idempotency.service.js';
import { NumberingService } from './numbering.service.js';

@Module({
  imports: [SchedulingModule, OutboxModule, GoogleCalendarModule, OperationsModule],
  controllers: [AppointmentsController],
  providers: [AppointmentsService, AppointmentsLifecycleService, NumberingService, IdempotencyService],
  exports: [AppointmentsService, AppointmentsLifecycleService, NumberingService, IdempotencyService],
})
export class AppointmentsModule {}
