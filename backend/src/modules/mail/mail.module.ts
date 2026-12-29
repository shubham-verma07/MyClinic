import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BRAND } from '../../common/brand.js';
import type { Env } from '../../config/env.js';
import { MAIL_TRANSPORT, SmtpTransport } from './mail.transport.js';
import { Mailer } from './mailer.service.js';

@Global()
@Module({
  providers: [
    {
      provide: MAIL_TRANSPORT,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => {
        const get = <K extends keyof Env>(key: K) => config.get(key, { infer: true }) as Env[K];
        if (get('MAIL_PROVIDER') === 'none') return null;
        const from = get('MAIL_FROM')!;
        return new SmtpTransport({
          host: get('SMTP_HOST')!, port: get('SMTP_PORT'), secure: get('SMTP_SECURITY') === 'tls',
          requireTls: get('SMTP_SECURITY') === 'starttls',
          user: get('SMTP_USER'), password: get('SMTP_PASSWORD'), from: from.includes('<') ? from : `${BRAND.name} <${from}>`, proxy: get('SMTP_PROXY'),
        });
      },
    },
    Mailer,
  ],
  exports: [Mailer, MAIL_TRANSPORT],
})
export class MailModule {}
