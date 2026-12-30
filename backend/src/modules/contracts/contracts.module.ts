import { Module } from '@nestjs/common';
import { ContractBillingLicenseService } from './contract-billing-license.service.js';
import { ContractCoreService } from './contract-core.service.js';
import { ContractPaymentsService } from './contract-payments.service.js';
import { ContractPdfService } from './contract-pdf.service.js';
import {
  ClinicContractsController,
  PlatformContractsController,
  RazorpayWebhookController,
} from './contracts.controller.js';

@Module({
  controllers: [
    PlatformContractsController,
    ClinicContractsController,
    RazorpayWebhookController,
  ],
  providers: [
    ContractPdfService,
    ContractCoreService,
    ContractPaymentsService,
    ContractBillingLicenseService,
  ],
  exports: [
    ContractCoreService,
    ContractPaymentsService,
    ContractBillingLicenseService,
  ],
})
export class ContractsModule {}
