import { Body, Controller, Headers, HttpCode, Post, Req } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../../../../common/access.js';
import type { AppRequest } from '../../../../common/access.js';
import { RateLimiter } from '../../../../redis/rate-limiter.js';
import { OpenWaWebhookService } from './openwa.webhook.service.js';

@ApiTags('WhatsApp webhooks')
@Controller('webhooks/openwa')
export class OpenWaWebhookController {
  constructor(
    private readonly webhooks: OpenWaWebhookService,
    private readonly limiter: RateLimiter,
  ) {}

  @Post()
  @Public()
  @HttpCode(200)
  @ApiOperation({ summary: 'Receive HMAC-SHA256 verified OpenWA webhook events and messages' })
  async receive(
    @Headers('x-openwa-signature') signature: string | undefined,
    @Body() payload: unknown,
    @Req() req: AppRequest & { rawBody?: Buffer },
  ) {
    await this.limiter.consume(`wa-openwa-webhook:${req.ip ?? 'unknown'}`, 300, 60);
    return this.webhooks.handleWebhook({
      rawBody: req.rawBody,
      signatureHeader: signature,
      payload,
    });
  }
}
