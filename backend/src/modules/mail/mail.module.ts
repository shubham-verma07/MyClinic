import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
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
        return new SmtpTransport({
          host: get('SMTP_HOST')!, port: get('SMTP_PORT'), secure: get('SMTP_SECURITY') === 'tls',
          requireTls: get('SMTP_SECURITY') === 'starttls',
          user: get('SMTP_USER'), password: get('SMTP_PASSWORD'), from: get('MAIL_FROM')!, proxy: get('SMTP_PROXY'),
        });
      },
    },
    Mailer,
  ],
  exports: [Mailer],
})
export class MailModule {}
