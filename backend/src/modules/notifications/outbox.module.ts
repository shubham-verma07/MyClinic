import { Module } from '@nestjs/common';
import { NOTIFICATION_OUTBOX } from './notification.port.js';
import { OutboxService } from './outbox.service.js';

@Module({
  providers: [
    OutboxService,
    { provide: NOTIFICATION_OUTBOX, useExisting: OutboxService },
  ],
  exports: [OutboxService, NOTIFICATION_OUTBOX],
})
export class OutboxModule {}
