import { Body, Controller, Get, HttpCode, Module, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentClinic, Public, RequirePermission } from '../../common/access.js';
import type { AppRequest, ClinicContext } from '../../common/access.js';
import { PageQuery } from '../../common/pagination.js';
import { RateLimiter } from '../../redis/rate-limiter.js';
import { PatientsService } from './patients.service.js';
import {
  CompleteErasureDto, CreatePatientDto, ErasureQuery, MergePatientDto, NoticeQuery, PatientAppointmentsQuery,
  PatientQuery, PatientSearchQuery, PublishNoticeDto, RecordConsentDto, RejectErasureDto, RetentionDto, UpdatePatientDto,
  VerifyPatientDto,
} from './privacy.dto.js';
import { PrivacyService } from './privacy.service.js';

@ApiTags('Clinic: patients')
@Controller('clinic/patients')
export class PatientsController {
  constructor(private readonly patients: PatientsService) {}

  @Get() @RequirePermission('patient:read')
  @ApiOperation({ summary: 'List patients with masked phone numbers' })
  list(@CurrentClinic() ctx: ClinicContext, @Query() q: PatientQuery) {
    return this.patients.list(ctx, q);
  }

  // Must stay before `:id` so Nest does not parse `search` as a UUID param.
  @Get('search') @RequirePermission('patient:read')
  @ApiOperation({ summary: 'Quick-search active patients by name or full phone number' })
  search(@CurrentClinic() ctx: ClinicContext, @Query() q: PatientSearchQuery) {
    return this.patients.search(ctx, q);
  }

  @Post() @RequirePermission('patient:manage')
  @ApiOperation({ summary: 'Register a patient' })
  create(@CurrentClinic() ctx: ClinicContext, @Body() dto: CreatePatientDto) {
    return this.patients.create(ctx, dto);
  }

  @Get(':id') @RequirePermission('patient:read')
  @ApiOperation({ summary: 'Get patient details with decrypted phone and active consents' })
  get(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.patients.get(ctx, id);
  }

  @Patch(':id') @RequirePermission('patient:manage')
  @ApiOperation({ summary: 'Update patient details or active status' })
  update(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdatePatientDto) {
    return this.patients.update(ctx, id, dto);
  }

  @Post(':id/verify') @HttpCode(200) @RequirePermission('patient:manage')
  @ApiOperation({ summary: 'Verify or unverify a patient identity' })
  verify(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: VerifyPatientDto) {
    return this.patients.verify(ctx, id, dto);
  }

  @Get(':id/communications') @RequirePermission('patient:read')
  @ApiOperation({ summary: 'List patient WhatsApp messages and notification delivery history' })
  communications(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string, @Query() q: PageQuery) {
    return this.patients.communications(ctx, id, q);
  }

  @Get(':id/appointments') @RequirePermission('patient:read')
  @ApiOperation({ summary: 'List appointments for a patient' })
  appointments(
    @CurrentClinic() ctx: ClinicContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() q: PatientAppointmentsQuery,
  ) {
    return this.patients.appointments(ctx, id, q);
  }

  @Post(':id/merge') @HttpCode(200) @RequirePermission('patient:merge')
  @ApiOperation({ summary: 'Merge a duplicate patient record into another patient' })
  merge(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: MergePatientDto) {
    return this.patients.merge(ctx, id, dto);
  }

  @Get(':id/consents') @RequirePermission('patient:read')
  consents(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.patients.consentHistory(ctx, id);
  }

  /** Grants or withdraws one purpose. Records are added, never changed. */
  @Post(':id/consents') @RequirePermission('patient:manage')
  recordConsent(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RecordConsentDto) {
    return this.patients.recordConsent(ctx, id, dto);
  }

  @Post(':id/erasure-requests') @RequirePermission('patient:manage')
  requestErasure(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.patients.requestErasure(ctx, id);
  }

  @Get(':id/export') @RequirePermission('privacy:manage')
  export(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.patients.export(ctx, id);
  }

  @Get(':id/access-log') @RequirePermission('privacy:manage')
  accessLog(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string, @Query() q: PageQuery) {
    return this.patients.accessLog(ctx, id, q);
  }
}

@ApiTags('Clinic: privacy')
@Controller('clinic/privacy')
export class PrivacyController {
  constructor(private readonly privacy: PrivacyService) {}

  @Get('notices') @RequirePermission('patient:read')
  notices(@CurrentClinic() ctx: ClinicContext) {
    return this.privacy.notices(ctx);
  }

  @Post('notices') @RequirePermission('privacy:manage')
  publish(@CurrentClinic() ctx: ClinicContext, @Body() dto: PublishNoticeDto) {
    return this.privacy.publish(ctx, dto);
  }

  @Get('retention') @RequirePermission('privacy:manage')
  retention(@CurrentClinic() ctx: ClinicContext) {
    return this.privacy.retention(ctx);
  }

  @Put('retention') @RequirePermission('privacy:manage')
  setRetention(@CurrentClinic() ctx: ClinicContext, @Body() dto: RetentionDto) {
    return this.privacy.setRetention(ctx, dto);
  }

  @Get('erasure-requests') @RequirePermission('privacy:manage')
  erasureRequests(@CurrentClinic() ctx: ClinicContext, @Query() q: ErasureQuery) {
    return this.privacy.erasureRequests(ctx, q);
  }

  /** Irreversible: removes the patient's name and phone number. */
  @Post('erasure-requests/:id/complete') @HttpCode(200) @RequirePermission('privacy:manage')
  complete(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CompleteErasureDto) {
    return this.privacy.completeErasure(ctx, id, dto.reason);
  }

  @Post('erasure-requests/:id/reject') @HttpCode(200) @RequirePermission('privacy:manage')
  reject(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RejectErasureDto) {
    return this.privacy.rejectErasure(ctx, id, dto.reason);
  }
}

@ApiTags('Public')
@Public()
@Controller('public/clinics')
export class PublicPrivacyController {
  constructor(
    private readonly privacy: PrivacyService,
    private readonly limiter: RateLimiter,
  ) {}

  @Get(':slug/privacy-notice')
  async notice(@Param('slug') slug: string, @Query() q: NoticeQuery, @Req() req: AppRequest) {
    await this.limiter.consume(`ip:notice:${req.ip}`, 60, 60);
    return this.privacy.publicNotice(slug, q.language);
  }
}

@Module({
  controllers: [PatientsController, PrivacyController, PublicPrivacyController],
  providers: [PatientsService, PrivacyService],
  exports: [PatientsService],
})
export class PrivacyModule {}
