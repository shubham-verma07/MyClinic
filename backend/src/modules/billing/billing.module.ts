import { Global, Module } from '@nestjs/common';
import { ClinicBillingController, PlatformBillingController } from './billing.controller.js';
import { ENTITLEMENTS } from './billing.port.js';
import { BillingService } from './billing.service.js';

@Global()
@Module({
  controllers: [PlatformBillingController, ClinicBillingController],
  providers: [
    BillingService,
    { provide: ENTITLEMENTS, useExisting: BillingService },
  ],
  exports: [BillingService, ENTITLEMENTS],
})
export class BillingModule {}
