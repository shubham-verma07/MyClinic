import { Body, Controller, Delete, Get, Headers, HttpCode, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentClinic, Public, RequirePermission } from '../../common/access.js';
import type { AppRequest, ClinicContext } from '../../common/access.js';
import { RateLimiter } from '../../redis/rate-limiter.js';
import { ConfigureWhatsappDto, SendWhatsappTestDto, WhatsappMessageQuery } from './whatsapp.dto.js';
import { WhatsappService } from './whatsapp.service.js';
import { WhatsappWebhookService } from './whatsapp-webhook.service.js';

@ApiTags('WhatsApp integration')
@Controller('integrations/whatsapp')
export class WhatsappController {
  constructor(
    private readonly whatsapp: WhatsappService,
    private readonly limiter: RateLimiter,
  ) {}

  @Get('status')
  @RequirePermission('doctor:manage')
  @ApiOperation({ summary: 'Get WhatsApp Business Cloud API connection status (no secrets returned)' })
  status(@CurrentClinic() ctx: ClinicContext) {
    return this.whatsapp.getStatus(ctx);
  }

  @Put('config')
  @RequirePermission('doctor:manage')
  @ApiOperation({ summary: 'Configure encrypted WhatsApp Business Cloud API credentials for this clinic' })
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
