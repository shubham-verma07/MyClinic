import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import {
  CurrentActor,
  CurrentClinic,
  Public,
  RequirePermission,
  SuperAdminOnly,
} from '../../common/access.js';
import type { Actor, ClinicContext } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import type { ContractDocKind, ContractStatus, LicenseStatus } from '../../generated/prisma/enums.js';
import { RateLimiter } from '../../redis/rate-limiter.js';
import { ContractBillingLicenseService } from './contract-billing-license.service.js';
import { ContractCoreService } from './contract-core.service.js';
import { ContractPaymentsService } from './contract-payments.service.js';
import {
  ClinicSubmitPaymentProofDto,
  ConvertQuotationDto,
  CreateContractDto,
  CreateCreditNoteDto,
  CreateInvoiceDto,
  CreatePackageDto,
  CreateQuotationDto,
  CreateRazorpayOrderDto,
  LicenseActionDto,
  ReasonDto,
  RecordManualPaymentDto,
  RefundPaymentDto,
  RejectPaymentDto,
  RenewContractDto,
  ReviewRenewalDto,
  SubmitRenewalRequestDto,
  UpdateDraftContractDto,
  UpdateQuotationStatusDto,
  UpsertBillingProfileDto,
  UpsertTaxConfigDto,
  VerifyPaymentDto,
  VerifyRazorpayCheckoutDto,
} from './contracts.dto.js';

interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

const VALID_DOC_KINDS = new Set<ContractDocKind>([
  'SIGNED_CONTRACT',
  'PAYMENT_PROOF',
  'RENEWAL_DOC',
  'OTHER',
]);

function sendPdf(res: Response, fileName: string, buffer: Buffer) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${fileName.replace(/[^A-Za-z0-9._-]/g, '_')}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(buffer);
}

@ApiTags('Platform: contracts, payments, invoices & licenses')
@SuperAdminOnly()
@Controller('platform')
export class PlatformContractsController {
  constructor(
    private readonly core: ContractCoreService,
    private readonly payments: ContractPaymentsService,
    private readonly billingLicense: ContractBillingLicenseService,
  ) {}

  // --- Service Packages & Tax / Billing Profile ---
  @Get('service-packages')
  @ApiOperation({ summary: 'List annual service packages and add-ons' })
  listPackages(@CurrentActor() actor: Actor) {
    return this.core.listPackages(actor.userId);
  }

  @Post('service-packages')
  @ApiOperation({ summary: 'Create a configurable annual service package' })
  createPackage(@CurrentActor() actor: Actor, @Body() dto: CreatePackageDto) {
    return this.core.createPackage(actor, dto);
  }

  @Get('tax-config')
  @ApiOperation({ summary: 'Get tax configurations and seller billing profile' })
  taxConfig(@CurrentActor() actor: Actor) {
    return this.core.getTaxAndBilling(actor.userId);
  }

  @Put('tax-config')
  @ApiOperation({ summary: 'Create or update a configurable tax rule' })
  upsertTax(@CurrentActor() actor: Actor, @Body() dto: UpsertTaxConfigDto) {
    return this.core.upsertTaxConfig(actor, dto);
  }

  @Put('billing-profile')
  @ApiOperation({ summary: 'Create or update the platform seller billing profile' })
  upsertSeller(@CurrentActor() actor: Actor, @Body() dto: UpsertBillingProfileDto) {
    return this.core.upsertSellerProfile(actor, dto);
  }

  // --- Contracts ---
  @Get('contracts')
  @ApiOperation({ summary: 'List clinic annual service contracts' })
  listContracts(
    @CurrentActor() actor: Actor,
    @Query('tenantId') tenantId?: string,
    @Query('status') status?: ContractStatus,
    @Query('search') search?: string,
  ) {
    return this.core.listPlatformContracts(actor.userId, { tenantId, status, search });
  }

  @Post('contracts')
  @ApiOperation({ summary: 'Create a new draft annual service contract' })
  createContract(@CurrentActor() actor: Actor, @Body() dto: CreateContractDto) {
    if (!dto.clinicLegalName?.trim() || !dto.clinicAddress?.trim()) {
      throw AppError.badRequest('BILLING_DETAILS_REQUIRED', 'clinicLegalName and clinicAddress are required.');
    }
    return this.core.createContract(actor, {
      tenantId: dto.tenantId,
      packageId: dto.packageId,
      clinicLegalName: dto.clinicLegalName,
      clinicAddress: dto.clinicAddress,
      clinicGstin: dto.clinicGstin,
      placeOfSupplyState: dto.placeOfSupplyState,
      placeOfSupplyStateCode: dto.placeOfSupplyStateCode,
      authorizedRepresentative: dto.authorizedRepresentative,
      contactEmail: dto.contactEmail,
      contactPhone: dto.contactPhone,
      startDate: dto.startDate,
      endDate: dto.endDate,
      durationMonths: dto.durationMonths,
      discountPaise: dto.discountPaise,
      taxRateBpsOverride: dto.taxRateBps,
      gstEnabledOverride: dto.gstEnabled,
      pricingType: dto.pricingType,
      paymentTerms: dto.paymentTerms,
      internalNotes: dto.internalNotes,
      items: dto.items,
    });
  }

  @Get('contracts/:id')
  @ApiOperation({ summary: 'Get contract details with computed balance, license, payments, invoices, and history' })
  getContract(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.core.getPlatformContract(actor.userId, id);
  }

  @Patch('contracts/:id')
  @ApiOperation({ summary: 'Update a draft contract' })
  updateDraft(
    @CurrentActor() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateDraftContractDto,
  ) {
    return this.core.updateDraftContract(actor, id, {
      clinicLegalName: dto.clinicLegalName,
      clinicAddress: dto.clinicAddress,
      clinicGstin: dto.clinicGstin,
      authorizedRepresentative: dto.authorizedRepresentative,
      contactEmail: dto.contactEmail,
      contactPhone: dto.contactPhone,
      startDate: dto.startDate,
      durationMonths: dto.durationMonths,
      discountPaise: dto.discountPaise,
      paymentTerms: dto.paymentTerms,
      internalNotes: dto.internalNotes,
    });
  }

  @Post('contracts/:id/approve')
  @ApiOperation({ summary: 'Manually approve a contract (never auto-triggered by payment)' })
  approveContract(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto) {
    return this.core.transitionContract(actor, id, 'APPROVED', dto.reason);
  }

  @Post('contracts/:id/activate')
  @ApiOperation({ summary: 'Manually activate an approved contract and issue its clinic license' })
  activateContract(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto) {
    return this.core.transitionContract(actor, id, 'ACTIVE', dto.reason);
  }

  @Post('contracts/:id/suspend')
  @ApiOperation({ summary: 'Manually suspend a contract with a written reason' })
  suspendContract(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto) {
    return this.core.transitionContract(actor, id, 'SUSPENDED', dto.reason);
  }

  @Post('contracts/:id/terminate')
  @ApiOperation({ summary: 'Manually terminate a contract with a written reason' })
  terminateContract(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto) {
    return this.core.transitionContract(actor, id, 'TERMINATED', dto.reason);
  }

  @Post('contracts/:id/renew')
  @ApiOperation({ summary: 'Create a renewal contract linked to an existing contract' })
  renewContract(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RenewContractDto) {
    return this.core.renewContract(actor, id, dto);
  }

  @Get('contracts/:id/pdf')
  @ApiOperation({ summary: 'Download contract PDF' })
  async contractPdf(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const { fileName, buffer } = await this.core.renderContractPdf(actor.userId, id);
    sendPdf(res, fileName, buffer);
  }

  @Post('contracts/:id/documents')
  @ApiOperation({ summary: 'Upload a signed contract or supporting document (raw PDF/PNG/JPEG/WebP, max 5 MB)' })
  async uploadContractDoc(
    @CurrentActor() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('kind') kindQuery: string | undefined,
    @Query('fileName') fileNameQuery: string | undefined,
    @Headers('content-type') contentType: string | undefined,
    @Req() req: Request,
  ) {
    const kind = (kindQuery?.toUpperCase() || 'SIGNED_CONTRACT') as ContractDocKind;
    if (!VALID_DOC_KINDS.has(kind)) throw AppError.badRequest('INVALID_DOC_KIND', 'Invalid document kind.');
    const body = req.body as Buffer;
    if (!Buffer.isBuffer(body) || body.length === 0) {
      throw AppError.badRequest('EMPTY_FILE', 'Send the binary file body with Content-Type application/pdf, image/png, image/jpeg, or image/webp.');
    }
    const detail = await this.core.getPlatformContract(actor.userId, id);
    return this.core.uploadDocument({
      tenantId: detail.tenantId,
      contractId: id,
      kind,
      fileName: fileNameQuery || `${kind.toLowerCase()}.pdf`,
      declaredMime: contentType || '',
      content: body,
      actor,
      role: 'SUPER_ADMIN',
    });
  }

  @Get('contract-documents/:docId')
  @ApiOperation({ summary: 'Download a contract document' })
  async downloadContractDoc(@CurrentActor() actor: Actor, @Param('docId', ParseUUIDPipe) docId: string, @Res() res: Response) {
    const doc = await this.core.downloadDocument(docId, actor);
    res.setHeader('Content-Type', doc.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${doc.fileName.replace(/[^A-Za-z0-9._-]/g, '_')}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(Buffer.from(doc.content));
  }

  // --- Quotations ---
  @Get('quotations')
  @ApiOperation({ summary: 'List service quotations' })
  listQuotations(@CurrentActor() actor: Actor) {
    return this.core.listQuotations(actor.userId);
  }

  @Post('quotations')
  @ApiOperation({ summary: 'Create a quotation draft' })
  createQuotation(@CurrentActor() actor: Actor, @Body() dto: CreateQuotationDto) {
    return this.core.createQuotation(actor, dto);
  }

  @Get('quotations/:id')
  @ApiOperation({ summary: 'Get quotation details' })
  getQuotation(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.core.getQuotation(actor.userId, id);
  }

  @Patch('quotations/:id/status')
  @ApiOperation({ summary: 'Update quotation status (SENT / ACCEPTED / REJECTED / EXPIRED)' })
  updateQuotationStatus(
    @CurrentActor() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateQuotationStatusDto,
  ) {
    return this.core.updateQuotationStatus(actor, id, dto.status);
  }

  @Post('quotations/:id/convert')
  @ApiOperation({ summary: 'Convert an accepted quotation into a draft contract (never auto-activates)' })
  convertQuotation(
    @CurrentActor() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ConvertQuotationDto,
  ) {
    return this.core.convertQuotationToContract(actor, id, {
      clinicAddress: dto.clinicAddress ?? 'On file',
      authorizedRepresentative: dto.authorizedRepresentative,
      contactEmail: dto.contactEmail,
      contactPhone: dto.contactPhone,
      startDate: dto.startDate,
    });
  }

  // --- Payments & Refunds ---
  @Get('payments')
  @ApiOperation({ summary: 'List all manual and online payments' })
  listPayments(@CurrentActor() actor: Actor, @Query('contractId') contractId?: string) {
    return this.payments.listPlatformPayments(actor.userId, contractId);
  }

  @Post('payments/manual')
  @ApiOperation({ summary: 'Record a manual payment (requires separate verification)' })
  recordManual(@CurrentActor() actor: Actor, @Body() dto: RecordManualPaymentDto) {
    return this.payments.recordManualPayment(actor, dto);
  }

  @Get('payments/:id')
  @ApiOperation({ summary: 'Get payment details, verifications, refunds, and receipt' })
  getPayment(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.payments.getPlatformPayment(actor.userId, id);
  }

  @Post('payments/:id/verify')
  @ApiOperation({ summary: 'Verify a payment and generate an immutable payment receipt (does not auto-activate contract)' })
  verifyPayment(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: VerifyPaymentDto) {
    return this.payments.verifyPayment(actor, id, dto.notes);
  }

  @Post('payments/:id/reject')
  @ApiOperation({ summary: 'Reject an unverified payment with a written note' })
  rejectPayment(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RejectPaymentDto) {
    return this.payments.rejectPayment(actor, id, dto.notes);
  }

  @Post('payments/:id/refund')
  @ApiOperation({ summary: 'Record a partial or full refund against a verified payment' })
  refundPayment(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RefundPaymentDto) {
    return this.payments.refundPayment(actor, id, dto.amountPaise, dto.reason);
  }

  // --- Invoices, Credit Notes & Receipts ---
  @Get('invoices')
  @ApiOperation({ summary: 'List all issued invoices' })
  listInvoices(
    @CurrentActor() actor: Actor,
    @Query('tenantId') tenantId?: string,
    @Query('contractId') contractId?: string,
  ) {
    return this.billingLicense.listPlatformInvoices(actor.userId, { tenantId, contractId });
  }

  @Post('invoices')
  @ApiOperation({ summary: 'Issue an immutable GST-capable invoice' })
  createInvoice(@CurrentActor() actor: Actor, @Body() dto: CreateInvoiceDto) {
    return this.billingLicense.createInvoice(actor, dto);
  }

  @Get('invoices/:id')
  @ApiOperation({ summary: 'Get invoice details and live contract payment balance' })
  getInvoice(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.billingLicense.getInvoice(actor, id);
  }

  @Get('invoices/:id/pdf')
  @ApiOperation({ summary: 'Download immutable invoice PDF' })
  async invoicePdf(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const { fileName, buffer } = await this.billingLicense.renderInvoicePdf(actor, id);
    sendPdf(res, fileName, buffer);
  }

  @Post('credit-notes')
  @ApiOperation({ summary: 'Issue a credit note against a contract or invoice' })
  createCreditNote(@CurrentActor() actor: Actor, @Body() dto: CreateCreditNoteDto) {
    return this.billingLicense.createCreditNote(actor, dto);
  }

  @Get('credit-notes/:id/pdf')
  @ApiOperation({ summary: 'Download credit note PDF' })
  async creditNotePdf(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const { fileName, buffer } = await this.billingLicense.renderCreditNotePdf(actor, id);
    sendPdf(res, fileName, buffer);
  }

  @Get('receipts')
  @ApiOperation({ summary: 'List all verified payment receipts' })
  listReceipts(
    @CurrentActor() actor: Actor,
    @Query('tenantId') tenantId?: string,
    @Query('contractId') contractId?: string,
  ) {
    return this.billingLicense.listPlatformReceipts(actor.userId, { tenantId, contractId });
  }

  @Get('receipts/:id/pdf')
  @ApiOperation({ summary: 'Download verified payment receipt PDF' })
  async receiptPdf(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const { fileName, buffer } = await this.billingLicense.renderReceiptPdf(actor, id);
    sendPdf(res, fileName, buffer);
  }

  // --- Licenses (manual suspension / reactivation only) ---
  @Get('licenses')
  @ApiOperation({ summary: 'List clinic licenses' })
  listLicenses(
    @CurrentActor() actor: Actor,
    @Query('tenantId') tenantId?: string,
    @Query('status') status?: LicenseStatus,
  ) {
    return this.billingLicense.listPlatformLicenses(actor.userId, { tenantId, status });
  }

  @Get('licenses/:id')
  @ApiOperation({ summary: 'Get license details, entitlements, live usage, and pre-suspension summary' })
  getLicense(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.billingLicense.getPlatformLicense(actor.userId, id);
  }

  @Post('licenses/:id/activate')
  @ApiOperation({ summary: 'Manually activate a license' })
  activateLicense(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: LicenseActionDto) {
    return this.billingLicense.transitionLicense(actor, id, 'ACTIVE', dto);
  }

  @Post('licenses/:id/suspend')
  @ApiOperation({ summary: 'Manually suspend a license with a written reason' })
  suspendLicense(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: LicenseActionDto) {
    return this.billingLicense.transitionLicense(actor, id, 'SUSPENDED', dto);
  }

  @Post('licenses/:id/reactivate')
  @ApiOperation({ summary: 'Manually reactivate a suspended license' })
  reactivateLicense(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: LicenseActionDto) {
    return this.billingLicense.transitionLicense(actor, id, 'ACTIVE', dto);
  }

  @Post('licenses/:id/extend')
  @ApiOperation({ summary: 'Extend a license validity date or adjust limits' })
  extendLicense(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: LicenseActionDto) {
    return this.billingLicense.transitionLicense(actor, id, 'ACTIVE', dto);
  }

  // --- Renewals & Audit Logs ---
  @Get('renewals')
  @ApiOperation({ summary: 'List clinic renewal requests and expiring/expired contracts' })
  listRenewals(@CurrentActor() actor: Actor) {
    return this.billingLicense.listPlatformRenewals(actor.userId);
  }

  @Post('renewals/:id/review')
  @ApiOperation({ summary: 'Approve or reject a clinic renewal request' })
  reviewRenewal(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReviewRenewalDto) {
    return this.billingLicense.reviewRenewalRequest(actor, id, dto);
  }

  @Get('contract-audit-logs')
  @ApiOperation({ summary: 'List contract and financial audit logs' })
  auditLogs(
    @CurrentActor() actor: Actor,
    @Query('tenantId') tenantId?: string,
    @Query('kind') kind?: 'contract' | 'financial',
  ) {
    return this.billingLicense.listAuditLogs(actor.userId, { tenantId, kind });
  }

  // --- Reports ---
  @Get('reports/revenue')
  @ApiOperation({ summary: 'Financial summary separating contract value, invoiced, collected, and outstanding amounts' })
  async revenueReport(@CurrentActor() actor: Actor, @Query('format') format: 'csv' | undefined, @Res() res: Response) {
    const out = await this.billingLicense.getRevenueReport(actor.userId, format);
    if (format === 'csv' && 'csv' in out) {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="revenue-report.csv"');
      res.send(out.csv);
      return;
    }
    res.json(out);
  }

  @Get('reports/outstanding')
  @ApiOperation({ summary: 'Contracts with positive outstanding balance' })
  async outstandingReport(@CurrentActor() actor: Actor, @Query('format') format: 'csv' | undefined, @Res() res: Response) {
    const out = await this.billingLicense.getOutstandingReport(actor.userId, format);
    if (format === 'csv' && 'csv' in out) {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="outstanding-report.csv"');
      res.send(out.csv);
      return;
    }
    res.json(out);
  }

  @Get('reports/payments')
  @ApiOperation({ summary: 'Payment ledger report with optional CSV export' })
  async paymentsReport(@CurrentActor() actor: Actor, @Query('format') format: 'csv' | undefined, @Res() res: Response) {
    const out = await this.billingLicense.getPaymentsReport(actor.userId, format);
    if (format === 'csv' && 'csv' in out) {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="payments-report.csv"');
      res.send(out.csv);
      return;
    }
    res.json(out);
  }
}

@ApiTags('Clinic: contract, payments, invoices & license')
@Controller('clinic')
export class ClinicContractsController {
  constructor(
    private readonly core: ContractCoreService,
    private readonly payments: ContractPaymentsService,
    private readonly billingLicense: ContractBillingLicenseService,
  ) {}

  @Get('contract')
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'View the current clinic annual contract and balance summary' })
  contract(@CurrentClinic() ctx: ClinicContext) {
    return this.core.getClinicContract(ctx);
  }

  @Get('contract/history')
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'View contract lifecycle history for the current clinic' })
  history(@CurrentClinic() ctx: ClinicContext) {
    return this.core.getClinicContractHistory(ctx);
  }

  @Get('contract/:id/pdf')
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'Download this clinic contract PDF' })
  async contractPdf(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const { fileName, buffer } = await this.core.renderContractPdf(ctx.userId, id, ctx.tenantId);
    sendPdf(res, fileName, buffer);
  }

  @Post('contract/renewal-request')
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'Submit a contract renewal request for Super Admin review' })
  requestRenewal(@CurrentClinic() ctx: ClinicContext, @Body() dto: SubmitRenewalRequestDto) {
    return this.core.submitRenewalRequest(ctx, dto);
  }

  @Post('contract/documents')
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'Upload a payment proof or renewal document (max 5 MB, PDF/PNG/JPEG/WebP)' })
  async uploadDoc(
    @CurrentClinic() ctx: ClinicContext,
    @Query('kind') kindQuery: string | undefined,
    @Query('contractId') contractId: string | undefined,
    @Query('fileName') fileNameQuery: string | undefined,
    @Headers('content-type') contentType: string | undefined,
    @Req() req: Request,
  ) {
    const kind = (kindQuery?.toUpperCase() || 'PAYMENT_PROOF') as ContractDocKind;
    if (kind !== 'PAYMENT_PROOF' && kind !== 'RENEWAL_DOC') {
      throw AppError.forbidden('DOC_KIND_FORBIDDEN', 'Clinic admins may only upload PAYMENT_PROOF or RENEWAL_DOC files.');
    }
    const body = req.body as Buffer;
    if (!Buffer.isBuffer(body) || body.length === 0) {
      throw AppError.badRequest('EMPTY_FILE', 'Send the binary file body with Content-Type application/pdf, image/png, image/jpeg, or image/webp.');
    }
    return this.core.uploadDocument({
      tenantId: ctx.tenantId,
      contractId: contractId ?? null,
      kind,
      fileName: fileNameQuery || `${kind.toLowerCase()}.pdf`,
      declaredMime: contentType || '',
      content: body,
      actor: ctx,
      role: 'CLINIC_ADMIN',
    });
  }

  @Get('contract-documents/:docId')
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'Download a contract document belonging to this clinic' })
  async downloadDoc(@CurrentClinic() ctx: ClinicContext, @Param('docId', ParseUUIDPipe) docId: string, @Res() res: Response) {
    const doc = await this.core.downloadDocument(docId, ctx, ctx.tenantId);
    res.setHeader('Content-Type', doc.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${doc.fileName.replace(/[^A-Za-z0-9._-]/g, '_')}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(Buffer.from(doc.content));
  }

  @Get('payments')
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'List payments recorded for this clinic contract' })
  listPayments(@CurrentClinic() ctx: ClinicContext) {
    return this.payments.listClinicPayments(ctx);
  }

  @Post('payments/submit-proof')
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'Submit a manual payment proof for Super Admin verification (never self-verifies)' })
  submitProof(@CurrentClinic() ctx: ClinicContext, @Body() dto: ClinicSubmitPaymentProofDto) {
    return this.payments.submitClinicPaymentProof(ctx, dto);
  }

  @Post('payments/razorpay/order')
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'Create a one-time Razorpay order (test/sandbox mode by default; no auto-debit)' })
  createOrder(@CurrentClinic() ctx: ClinicContext, @Body() dto: CreateRazorpayOrderDto) {
    return this.payments.createRazorpayOrder(ctx, dto);
  }

  @Post('payments/razorpay/verify')
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'Verify a Razorpay checkout signature server-side (never auto-activates contract)' })
  verifyOrder(@CurrentClinic() ctx: ClinicContext, @Body() dto: VerifyRazorpayCheckoutDto) {
    return this.payments.verifyRazorpayCheckout(ctx, dto);
  }

  @Get('invoices')
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'List invoices issued to this clinic' })
  listInvoices(@CurrentClinic() ctx: ClinicContext) {
    return this.billingLicense.listClinicInvoices(ctx);
  }

  @Get('invoices/:id/pdf')
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'Download an invoice PDF for this clinic' })
  async invoicePdf(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const { fileName, buffer } = await this.billingLicense.renderInvoicePdf(ctx, id, ctx.tenantId);
    sendPdf(res, fileName, buffer);
  }

  @Get('receipts')
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'List verified payment receipts for this clinic' })
  listReceipts(@CurrentClinic() ctx: ClinicContext) {
    return this.billingLicense.listClinicReceipts(ctx);
  }

  @Get('receipts/:id/pdf')
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'Download a payment receipt PDF for this clinic' })
  async receiptPdf(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const { fileName, buffer } = await this.billingLicense.renderReceiptPdf(ctx, id, ctx.tenantId);
    sendPdf(res, fileName, buffer);
  }

  @Get('license')
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'View clinic license validity, limits, entitlements, and live resource usage' })
  license(@CurrentClinic() ctx: ClinicContext) {
    return this.billingLicense.getClinicLicense(ctx);
  }
}

@ApiTags('webhooks')
@Controller('webhooks')
export class RazorpayWebhookController {
  constructor(
    private readonly payments: ContractPaymentsService,
    private readonly limiter: RateLimiter,
  ) {}

  @Post('razorpay')
  @Public()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Signed Razorpay webhook endpoint (verifies raw-body HMAC-SHA256 signature and deduplicates events)' })
  async razorpayWebhook(
    @Req() req: RawBodyRequest,
    @Headers('x-razorpay-signature') signature: string | undefined,
    @Headers('x-razorpay-event-id') eventId: string | undefined,
    @Body() payload: Record<string, unknown>,
  ) {
    await this.limiter.consume(`razorpay-webhook:${req.ip ?? 'unknown'}`, 120, 60);
    return this.payments.handleRazorpayWebhook(req.rawBody, signature, eventId, payload ?? {});
  }
}
