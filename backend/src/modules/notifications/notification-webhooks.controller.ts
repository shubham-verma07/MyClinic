import { Body, Controller, Headers, HttpCode, Post, Req } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { CLINIC_HEADER, Public } from '../../common/access.js';
import { RateLimiter } from '../../redis/rate-limiter.js';
import { NotificationsService } from './notifications.service.js';

interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

@ApiTags('webhooks')
@Controller('webhooks')
export class NotificationWebhooksController {
  constructor(
    private readonly service: NotificationsService,
    private readonly limiter: RateLimiter,
  ) {}

  @Post('email')
  @Public()
  @HttpCode(200)
  @ApiOperation({ summary: 'Signed delivery/bounce webhook for transactional Email providers.' })
  async emailWebhook(
    @Req() req: RawBodyRequest,
    @Headers(CLINIC_HEADER) tenantHeader: string | undefined,
    @Headers('x-webhook-signature') signature: string | undefined,
    @Body() payload: unknown,
  ) {
    await this.limiter.consume(`email-webhook:${req.ip ?? 'unknown'}`, 120, 60);
    const bodyTenant = payload && typeof payload === 'object' ? (payload as { tenantId?: unknown }).tenantId : undefined;
    const tenantId = tenantHeader ?? (typeof bodyTenant === 'string' ? bodyTenant : undefined);
    return this.service.handleProviderWebhook({
      channel: 'EMAIL',
      tenantId,
      rawBody: req.rawBody,
      signatureHeader: signature,
      payload,
    });
  }

  @Post('sms')
  @Public()
  @HttpCode(200)
  @ApiOperation({ summary: 'Signed delivery/STOP webhook for SMS gateway providers.' })
  async smsWebhook(
    @Req() req: RawBodyRequest,
    @Headers(CLINIC_HEADER) tenantHeader: string | undefined,
    @Headers('x-webhook-signature') signature: string | undefined,
    @Body() payload: unknown,
  ) {
    await this.limiter.consume(`sms-webhook:${req.ip ?? 'unknown'}`, 120, 60);
    const bodyTenant = payload && typeof payload === 'object' ? (payload as { tenantId?: unknown }).tenantId : undefined;
    const tenantId = tenantHeader ?? (typeof bodyTenant === 'string' ? bodyTenant : undefined);
    return this.service.handleProviderWebhook({
      channel: 'SMS',
      tenantId,
      rawBody: req.rawBody,
      signatureHeader: signature,
      payload,
    });
  }
}
