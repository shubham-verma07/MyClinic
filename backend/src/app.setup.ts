import type { IncomingMessage } from 'node:http';
import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import { json } from 'express';
import helmet from 'helmet';
import { BRAND } from './common/brand.js';
import { DEFAULT_OPENWA_WEBHOOK_PATH, DEFAULT_WHATSAPP_WEBHOOK_PATH } from './config/urls.js';
import { PHOTO_TYPES } from './modules/doctors/doctors.dto.js';
import type { Env } from './config/env.js';

/** Shared by main.ts and the integration tests, so tests exercise the real HTTP setup. */
export function configureApp(app: NestExpressApplication): void {
  const config = app.get<ConfigService<Env, true>>(ConfigService);
  app.set('trust proxy', config.get('TRUST_PROXY_HOPS', { infer: true }));
  app.setGlobalPrefix('api/v1');
  app.use(helmet());
  app.use(cookieParser());
  app.use(json({
    limit: '100kb',
    verify: (req: IncomingMessage & { originalUrl?: string; rawBody?: Buffer }, _res: unknown, buf: Buffer) => {
      // Only capture raw bytes for HMAC-SHA256 webhook signature verification.
      const waPath = process.env.WHATSAPP_WEBHOOK_PATH?.trim() || DEFAULT_WHATSAPP_WEBHOOK_PATH;
      const openwaPath = process.env.OPENWA_WEBHOOK_PATH?.trim() || DEFAULT_OPENWA_WEBHOOK_PATH;
      if (
        req.originalUrl?.startsWith(waPath)
        || req.originalUrl?.startsWith(DEFAULT_WHATSAPP_WEBHOOK_PATH)
        || req.originalUrl?.startsWith(openwaPath)
        || req.originalUrl?.startsWith(DEFAULT_OPENWA_WEBHOOK_PATH)
        || req.originalUrl?.startsWith('/api/v1/webhooks/email')
        || req.originalUrl?.startsWith('/api/v1/webhooks/sms')
        || req.originalUrl?.startsWith('/api/v1/webhooks/razorpay')
      ) {
        req.rawBody = Buffer.from(buf);
      }
    },
  }));
  app.useBodyParser('raw', { type: ['application/pdf', ...PHOTO_TYPES], limit: 5 * 1024 * 1024 });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.enableShutdownHooks();

  if (config.get('SWAGGER_ENABLED', { infer: true }) === 'true') {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder()
        .setTitle(`${BRAND.name} API`)
        .setDescription(
          'Sign in with POST /auth/login and send the access token as a Bearer token. ' +
            'Clinic routes also need X-Clinic-Id, which is checked against your memberships.',
        )
        .setVersion('1.0')
        .addBearerAuth()
        .addCookieAuth('clinic_refresh')
        .build(),
    );
    SwaggerModule.setup('api/docs', app, document);
  }
}
