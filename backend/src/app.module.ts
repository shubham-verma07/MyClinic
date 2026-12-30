import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_FILTER } from '@nestjs/core';
import { LoggerModule } from 'nestjs-pino';
import { GlobalExceptionFilter } from './common/exception.filter.js';
import { validateEnv, type Env } from './config/env.js';
import { CryptoModule } from './crypto/crypto.module.js';
import { DatabaseModule } from './database/database.module.js';
import { AppointmentsModule } from './modules/appointments/appointments.module.js';
import { AuditModule } from './modules/audit/audit.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { BillingModule } from './modules/billing/billing.module.js';
import { BranchesModule } from './modules/branches/branches.module.js';
import { ClinicProfileModule } from './modules/clinic-profile/clinic-profile.module.js';
import { ClinicsModule } from './modules/clinics/clinics.module.js';
import { ContractsModule } from './modules/contracts/contracts.module.js';
import { DashboardModule } from './modules/dashboard/dashboard.module.js';
import { DoctorsModule } from './modules/doctors/doctors.module.js';
import { GoogleCalendarModule } from './modules/google-calendar/google-calendar.module.js';
import { HealthModule } from './modules/health/health.module.js';
import { IdentityModule } from './modules/identity/identity.module.js';
import { MailModule } from './modules/mail/mail.module.js';
import { NotificationEventsModule } from './modules/notifications/notification-events.module.js';
import { NotificationsModule } from './modules/notifications/notifications.module.js';
import { OperationsModule } from './modules/operations/operations.module.js';
import { PrivacyModule } from './modules/privacy/privacy.module.js';
import { SchedulingModule } from './modules/scheduling/scheduling.module.js';
import { StaffModule } from './modules/staff/staff.module.js';
import { WhatsappModule } from './modules/whatsapp/whatsapp.module.js';
import { RedisModule } from './redis/redis.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, cache: true, validate: validateEnv }),
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        pinoHttp: {
          level: config.get('LOG_LEVEL', { infer: true }),
          genReqId: (_req: IncomingMessage, res: ServerResponse) => {
            const id = randomUUID();
            res.setHeader('X-Request-Id', id);
            return id;
          },
          // Allow-list: headers and bodies (tokens, passwords, contact data) are never logged.
          serializers: {
            req: (req: { id: string; method: string; url: string }) => ({
              id: req.id, method: req.method, path: req.url.split('?')[0],
            }),
            res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
          },
          autoLogging: { ignore: (req: IncomingMessage) => req.url?.startsWith('/api/v1/health') ?? false },
        },
      }),
    }),
    DatabaseModule,
    RedisModule,
    CryptoModule,
    MailModule,
    NotificationEventsModule,
    IdentityModule,
    AuditModule,
    BillingModule,
    ContractsModule,
    AuthModule,
    ClinicsModule,
    ClinicProfileModule,
    BranchesModule,
    StaffModule,
    DoctorsModule,
    SchedulingModule,
    GoogleCalendarModule,
    OperationsModule,
    WhatsappModule,
    NotificationsModule,
    AppointmentsModule,
    PrivacyModule,
    DashboardModule,
    HealthModule,
  ],
  providers: [{ provide: APP_FILTER, useClass: GlobalExceptionFilter }],
})
export class AppModule {}
