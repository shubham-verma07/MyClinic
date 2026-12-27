import { Module } from '@nestjs/common';
import { AvailabilityService } from './availability.service.js';
import { CalendarService } from './calendar.service.js';
import { ScheduleHistory } from './history.service.js';
import { HolidaysService } from './holidays.service.js';
import { LeavesService } from './leaves.service.js';
import { SchedulesService } from './schedules.service.js';
import { ClinicSchedulingController, DoctorScheduleController, SchedulingRateLimit } from './scheduling.controller.js';

@Module({
  controllers: [DoctorScheduleController, ClinicSchedulingController],
  providers: [SchedulesService, LeavesService, HolidaysService, AvailabilityService, CalendarService, ScheduleHistory, SchedulingRateLimit],
  // Bookings and the chatbot of later phases use this and nothing else
  exports: [AvailabilityService],
})
export class SchedulingModule {}
