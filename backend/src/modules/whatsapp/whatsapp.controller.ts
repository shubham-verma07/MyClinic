import { Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentClinic, Public, RequirePermission } from '../../common/access.js';
import type { AppRequest, ClinicContext } from '../../common/access.js';
import { RateLimiter } from '../../redis/rate-limiter.js';
import {
  AddConversationNoteDto, AssignConversationDto, ConfigureWhatsappDto, ConversationOwnershipActionDto,
  DisconnectOpenWaSessionDto, SendWhatsappReplyDto, SendWhatsappTestDto, StartOpenWaSessionDto,
  UpdateWhatsappAutomationDto, UpdateWhatsappConversationDto, WhatsappConversationQuery, WhatsappMessageQuery,
} from './whatsapp.dto.js';
import { WhatsappSessionService } from './services/whatsapp-session.service.js';
import { WhatsappService } from './whatsapp.service.js';
import { WhatsappWebhookService } from './whatsapp-webhook.service.js';

@ApiTags('WhatsApp integration')
@Controller('integrations/whatsapp')
export class WhatsappController {
  constructor(
    private readonly whatsapp: WhatsappService,
    private readonly sessions: WhatsappSessionService,
    private readonly limiter: RateLimiter,
  ) {}

  @Get('status')
  @RequirePermission('doctor:manage')
  @ApiOperation({ summary: 'Get active WhatsApp provider and connection status (no secrets returned)' })
  status(@CurrentClinic() ctx: ClinicContext) {
    return this.whatsapp.getStatus(ctx);
  }

  @Patch('automation')
  @RequirePermission('doctor:manage')
  @ApiOperation({ summary: 'Update WhatsApp default language, interactive booking toggle, approval confirmation, and 2-hour reminder settings' })
  updateAutomation(@CurrentClinic() ctx: ClinicContext, @Body() dto: UpdateWhatsappAutomationDto) {
    return this.whatsapp.updateAutomation(ctx, dto);
  }

  @Post('session/start')
  @HttpCode(200)
  @RequirePermission('doctor:manage')
  @ApiOperation({ summary: 'Create/start the clinic OpenWA session and register its webhook' })
  startSession(@CurrentClinic() ctx: ClinicContext, @Body() dto: StartOpenWaSessionDto) {
    return this.sessions.initializeSession(ctx.tenantId, ctx, dto.sessionName);
  }

  @Get('session/qr')
  @RequirePermission('doctor:manage')
  @ApiOperation({ summary: 'Fetch the live QR code data URL for OpenWA session pairing' })
  sessionQr(@CurrentClinic() ctx: ClinicContext) {
    return this.sessions.getQrCode(ctx);
  }

  @Post('session/disconnect')
  @HttpCode(200)
  @RequirePermission('doctor:manage')
  @ApiOperation({ summary: 'Stop or unlink the clinic OpenWA session' })
  async disconnectSession(@CurrentClinic() ctx: ClinicContext, @Body() dto: DisconnectOpenWaSessionDto) {
    await this.sessions.disconnect(ctx.tenantId, { logout: dto.logout, ctx });
    return { disconnected: true };
  }

  @Put('config')
  @RequirePermission('doctor:manage')
  @ApiOperation({ summary: 'Configure encrypted Meta WhatsApp Business Cloud API credentials (future provider)' })
  configure(@CurrentClinic() ctx: ClinicContext, @Body() dto: ConfigureWhatsappDto) {
    return this.whatsapp.configure(ctx, dto);
  }

  @Delete()
  @HttpCode(204)
  @RequirePermission('doctor:manage')
  @ApiOperation({ summary: 'Disconnect WhatsApp Business Cloud API and clear stored secrets' })
  disconnect(@CurrentClinic() ctx: ClinicContext) {
    return this.whatsapp.disconnect(ctx);
  }

  @Get('messages')
  @RequirePermission('doctor:manage')
  @ApiOperation({ summary: 'List privacy-preserving WhatsApp inbound and outbound message logs' })
  messages(@CurrentClinic() ctx: ClinicContext, @Query() q: WhatsappMessageQuery) {
    return this.whatsapp.listMessages(ctx, q);
  }

  @Get('conversations')
  @RequirePermission('patient:manage')
  @ApiOperation({ summary: 'List clinic WhatsApp inbox conversations' })
  conversations(@CurrentClinic() ctx: ClinicContext, @Query() q: WhatsappConversationQuery) {
    return this.whatsapp.listConversations(ctx, q);
  }

  @Get('conversations/staff')
  @RequirePermission('patient:manage')
  @ApiOperation({ summary: 'List active staff members eligible for WhatsApp conversation assignment' })
  assignableStaff(@CurrentClinic() ctx: ClinicContext) {
    return this.whatsapp.listAssignableStaff(ctx);
  }

  @Get('conversations/:id/messages')
  @RequirePermission('patient:manage')
  @ApiOperation({ summary: 'Load decrypted message thread for a WhatsApp conversation and mark inbound read' })
  conversationMessages(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.whatsapp.getConversationMessages(ctx, id);
  }

  @Patch('conversations/:id')
  @RequirePermission('patient:manage')
  @ApiOperation({ summary: 'Update WhatsApp conversation handover status, assignment, or read state' })
  updateConversation(
    @CurrentClinic() ctx: ClinicContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateWhatsappConversationDto,
  ) {
    return this.whatsapp.updateConversation(ctx, id, dto);
  }

  @Post('conversations/:id/reply')
  @HttpCode(200)
  @RequirePermission('patient:manage')
  @ApiOperation({ summary: 'Send a manual staff reply through the active OpenWA session and pause bot replies' })
  async replyConversation(
    @CurrentClinic() ctx: ClinicContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SendWhatsappReplyDto,
  ) {
    await this.limiter.consume(`wa-reply:${ctx.tenantId}:${ctx.membershipId}`, 30, 60);
    return this.whatsapp.replyToConversation(ctx, id, dto);
  }

  @Post('conversations/:id/takeover')
  @HttpCode(200)
  @RequirePermission('patient:manage')
  @ApiOperation({ summary: 'Take human ownership of a WhatsApp conversation and suppress automated bot responses' })
  takeoverConversation(
    @CurrentClinic() ctx: ClinicContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ConversationOwnershipActionDto,
  ) {
    return this.whatsapp.takeoverConversation(ctx, id, dto);
  }

  @Post('conversations/:id/handback')
  @HttpCode(200)
  @RequirePermission('patient:manage')
  @ApiOperation({ summary: 'Return a human-owned WhatsApp conversation back to bot automation safely' })
  handbackConversation(
    @CurrentClinic() ctx: ClinicContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ConversationOwnershipActionDto,
  ) {
    return this.whatsapp.handbackConversation(ctx, id, dto);
  }

  @Post('conversations/:id/assign')
  @HttpCode(200)
  @RequirePermission('patient:manage')
  @ApiOperation({ summary: 'Assign or reassign a WhatsApp conversation to an active clinic staff member' })
  assignConversation(
    @CurrentClinic() ctx: ClinicContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AssignConversationDto,
  ) {
    return this.whatsapp.assignConversation(ctx, id, dto);
  }

  @Post('conversations/:id/notes')
  @HttpCode(201)
  @RequirePermission('patient:manage')
  @ApiOperation({ summary: 'Record an internal staff note on a WhatsApp conversation (never sent to the patient)' })
  addConversationNote(
    @CurrentClinic() ctx: ClinicContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AddConversationNoteDto,
  ) {
    return this.whatsapp.addConversationNote(ctx, id, dto);
  }

  @Post('conversations/:id/resume')
  @HttpCode(200)
  @RequirePermission('patient:manage')
  @ApiOperation({ summary: 'Inspect and revalidate saved workflow state for smart conversation resume' })
  resumeConversation(
    @CurrentClinic() ctx: ClinicContext,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.whatsapp.inspectConversationResume(ctx, id);
  }

  @Get('patients/:id/appointments')
  @RequirePermission('patient:manage')
  @ApiOperation({ summary: 'Fetch upcoming and previous appointments (non-clinical metadata only) for a clinic patient' })
  patientAppointments(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.whatsapp.getPatientAppointmentContext(ctx, id);
  }

  @Get('clinic-info')
  @RequirePermission('patient:manage')
  @ApiOperation({ summary: 'Fetch configured clinic and active branch details used by the WhatsApp info workflow' })
  clinicInfo(@CurrentClinic() ctx: ClinicContext) {
    return this.whatsapp.getClinicInfo(ctx);
  }

  @Get('clinic-info/doctors')
  @RequirePermission('patient:manage')
  @ApiOperation({ summary: 'Fetch public doctor profiles and consultation hours used by the WhatsApp info workflow' })
  clinicDoctors(@CurrentClinic() ctx: ClinicContext, @Query('branchId') branchId?: string) {
    return this.whatsapp.getDoctorInfo(ctx, branchId || undefined);
  }

  @Post('test')
  @HttpCode(200)
  @RequirePermission('doctor:manage')
  @ApiOperation({ summary: 'Send a consent-checked WhatsApp template test message to a patient' })
  async sendTest(@CurrentClinic() ctx: ClinicContext, @Body() dto: SendWhatsappTestDto) {
    await this.limiter.consume(`wa-test:${ctx.tenantId}`, 10, 60);
    return this.whatsapp.sendTestMessage(ctx, dto);
  }
}

@ApiTags('WhatsApp webhooks')
@Controller('webhooks/whatsapp')
export class WhatsappWebhookController {
  constructor(
    private readonly webhooks: WhatsappWebhookService,
    private readonly limiter: RateLimiter,
  ) {}

  @Get()
  @Public()
  @ApiOperation({ summary: 'Verify Meta WhatsApp webhook subscription challenge' })
  async verify(
    @Query('hub.mode') mode: string | undefined,
    @Query('hub.verify_token') token: string | undefined,
    @Query('hub.challenge') challenge: string | undefined,
    @Req() req: AppRequest,
    @Res() res: Response,
  ) {
    await this.limiter.consume(`wa-verify:${req.ip ?? 'unknown'}`, 60, 60);
    const result = await this.webhooks.verifyChallenge(mode, token, challenge);
    res.status(200).type('text/plain').send(result);
  }

  @Post()
  @Public()
  @HttpCode(200)
  @ApiOperation({ summary: 'Receive signature-verified Meta WhatsApp webhook events and messages' })
  async receive(
    @Headers('x-hub-signature-256') signature: string | undefined,
    @Body() payload: unknown,
    @Req() req: AppRequest & { rawBody?: Buffer },
  ) {
    await this.limiter.consume(`wa-webhook:${req.ip ?? 'unknown'}`, 300, 60);
    return this.webhooks.handleWebhook({
      rawBody: req.rawBody,
      signatureHeader: signature,
      payload,
    });
  }
}
