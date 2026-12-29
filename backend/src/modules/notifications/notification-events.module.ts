import { Global, Module } from '@nestjs/common';
import { NotificationEventsService } from './notification-events.service.js';

@Global()
@Module({
  providers: [NotificationEventsService],
  exports: [NotificationEventsService],
})
export class NotificationEventsModule {}
