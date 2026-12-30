import { plainToInstance, Type } from 'class-transformer';
import {
  IsIn, IsInt, IsNotIn, IsOptional, IsString, IsUrl, Matches, Max, MaxLength, Min, MinLength, ValidateIf, validateSync,
} from 'class-validator';
import { DEFAULT_OPENWA_WEBHOOK_PATH, DEFAULT_WHATSAPP_WEBHOOK_PATH, isLoopbackHttpUrl } from './urls.js';

/** Compose passes unset variables as empty strings. */
const IfSet = () => ValidateIf((_e, value) => value !== undefined && value !== '');

export class Env {
  @IsIn(['development', 'test', 'production'])
  NODE_ENV: 'development' | 'test' | 'production' = 'development';

  @IfSet() @IsString() @MinLength(1)
  APP_NAME = 'DocDin';

  @IfSet() @IsIn(['development', 'staging', 'production', 'test'])
  APP_ENVIRONMENT?: 'development' | 'staging' | 'production' | 'test';

  @Type(() => Number) @IsInt() @Min(1) @Max(65535)
  PORT = 3000;

  /** Restricted, RLS-bound runtime role. Never the migration owner. */
  @Matches(/^postgres(ql)?:\/\//)
  APP_DATABASE_URL!: string;

  @Matches(/^rediss?:\/\//)
  REDIS_URL!: string;

  @IsString() @MinLength(32)
  @IsNotIn(['change-me-change-me-change-me-change-me'])
  JWT_ACCESS_SECRET!: string;

  @Type(() => Number) @IsInt() @Min(60) @Max(3600)
  ACCESS_TOKEN_TTL_SECONDS = 900;

  @Type(() => Number) @IsInt() @Min(1) @Max(90)
  REFRESH_IDLE_DAYS = 7;

  @Type(() => Number) @IsInt() @Min(1) @Max(365)
  SESSION_MAX_DAYS = 30;

  @Type(() => Number) @IsInt() @Min(1) @Max(30)
  INVITATION_TTL_DAYS = 7;

  /** Public origin of the web app; used to build invitation and reset links. */
  @IsUrl({ require_tld: false, require_protocol: true })
  APP_PUBLIC_URL!: string;

  /** Optional explicit public API base URL (defaults to `${APP_PUBLIC_URL}/api/v1`). */
  @IfSet() @IsUrl({ require_tld: false, require_protocol: true })
  API_BASE_URL?: string;

  /** Optional explicit frontend origin (defaults to `APP_PUBLIC_URL`). */
  @IfSet() @IsUrl({ require_tld: false, require_protocol: true })
  FRONTEND_URL?: string;

  /** Internal backend address used by reverse proxies / service tooling. */
  @IfSet() @IsUrl({ require_tld: false, require_protocol: true })
  BACKEND_INTERNAL_URL = 'http://backend:3000';

  /** Set to 'false' only when serving over plain HTTP during local development. */
  @IsIn(['true', 'false'])
  COOKIE_SECURE: 'true' | 'false' = 'true';

  /** Number of reverse proxies in front of the API. */
  @Type(() => Number) @IsInt() @Min(0) @Max(5)
  TRUST_PROXY_HOPS = 1;

  @IsIn(['true', 'false'])
  SWAGGER_ENABLED: 'true' | 'false' = 'false';

  @IsOptional() @IsString()
  LOG_LEVEL = 'info';

  /** 'required' keeps platform routes closed to a Super Admin without a second factor. */
  @IsIn(['required', 'optional'])
  SUPER_ADMIN_MFA: 'required' | 'optional' = 'required';

  // Encryption (docs/ENCRYPTION-ARCHITECTURE.md). No default: the choice must be deliberate.
  @IsIn(['aws', 'local'])
  KMS_PROVIDER!: 'aws' | 'local';

  @ValidateIf((e: Env) => e.KMS_PROVIDER === 'aws') @IsString() @MinLength(1)
  KMS_KEY_ID?: string;

  @ValidateIf((e: Env) => e.KMS_PROVIDER === 'aws') @IsString() @MinLength(1)
  AWS_REGION?: string;

  /** Only for a KMS emulator or a VPC endpoint. */
  @IfSet() @IsUrl({ require_tld: false, require_protocol: true })
  KMS_ENDPOINT?: string;

  @ValidateIf((e: Env) => e.KMS_PROVIDER === 'local') @Matches(/^[^:,]+:[0-9a-f]{64}(,[^:,]+:[0-9a-f]{64})*$/i)
  ENCRYPTION_LOCAL_KEYS?: string;

  /** A production process refuses the local master key unless this is 'true'. */
  @IsIn(['true', 'false'])
  ALLOW_LOCAL_KMS: 'true' | 'false' = 'false';

  // E-mail. With 'none', one-time links are shown to the admin instead.
  @IsIn(['none', 'smtp'])
  MAIL_PROVIDER: 'none' | 'smtp' = 'none';

  @ValidateIf((e: Env) => e.MAIL_PROVIDER === 'smtp') @IsString() @MinLength(1)
  MAIL_FROM?: string;

  @ValidateIf((e: Env) => e.MAIL_PROVIDER === 'smtp') @IsString() @MinLength(1)
  SMTP_HOST?: string;

  @Type(() => Number) @IsInt() @Min(1) @Max(65535)
  SMTP_PORT = 587;

  /** 'none' sends links in clear text: test servers only. */
  @IsIn(['starttls', 'tls', 'none'])
  SMTP_SECURITY: 'starttls' | 'tls' | 'none' = 'starttls';

  @IsOptional() @IsString()
  SMTP_USER?: string;

  @IsOptional() @IsString()
  SMTP_PASSWORD?: string;

  @IfSet() @Matches(/^http:\/\//)
  SMTP_PROXY?: string;

  // Google Calendar OAuth 2.0 & two-way sync (docs/GOOGLE-OAUTH-ARCHITECTURE.md).
  @IsIn(['true', 'false'])
  GOOGLE_INTEGRATION_ENABLED: 'true' | 'false' = 'false';

  @ValidateIf((e: Env) => e.GOOGLE_INTEGRATION_ENABLED === 'true') @IsString() @MinLength(1)
  GOOGLE_CLIENT_ID?: string;

  @ValidateIf((e: Env) => e.GOOGLE_INTEGRATION_ENABLED === 'true') @IsString() @MinLength(1)
  GOOGLE_CLIENT_SECRET?: string;

  @ValidateIf((e: Env) => e.GOOGLE_INTEGRATION_ENABLED === 'true')
  @IsUrl({ require_tld: false, require_protocol: true })
  GOOGLE_REDIRECT_URI?: string;

  /** Public HTTPS origin for push webhooks (e.g. https://clinic.example.com). Optional on local dev. */
  @IfSet() @IsUrl({ require_tld: false, require_protocol: true })
  GOOGLE_WEBHOOK_BASE_URL?: string;

  /** Endpoint overrides for isolated automated tests only; locked to Google hosts in production. */
  @IfSet() @IsUrl({ require_tld: false, require_protocol: true })
  GOOGLE_OAUTH_BASE_URL = 'https://oauth2.googleapis.com';

  @IfSet() @IsUrl({ require_tld: false, require_protocol: true })
  GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';

  @IfSet() @IsUrl({ require_tld: false, require_protocol: true })
  GOOGLE_API_BASE_URL = 'https://www.googleapis.com';

  @Type(() => Number) @IsInt() @Min(30) @Max(86400)
  GOOGLE_SYNC_INTERVAL_SECONDS = 300;

  @Type(() => Number) @IsInt() @Min(5) @Max(1440)
  GOOGLE_STALE_SYNC_MINUTES = 30;

  // WhatsApp provider selection: 'openwa' (current), 'meta' (future), or 'none' (disabled).
  // Only the active provider's required variables are validated.
  @IsIn(['none', 'openwa', 'meta'])
  WHATSAPP_PROVIDER: 'none' | 'openwa' | 'meta' = 'none';

  // OpenWA self-hosted gateway (https://github.com/rmyndharis/OpenWA, v0.42.1).
  @ValidateIf((e: Env) => e.WHATSAPP_PROVIDER === 'openwa')
  @IsUrl({ require_tld: false, require_protocol: true })
  OPENWA_BASE_URL = 'http://openwa-gateway:2785';

  @ValidateIf((e: Env) => e.WHATSAPP_PROVIDER === 'openwa')
  @IsString() @MinLength(16)
  OPENWA_API_KEY?: string;

  /** Optional default OpenWA session ID or name when routing platform fallback webhooks. */
  @IfSet() @IsString() @MinLength(3) @MaxLength(80)
  OPENWA_SESSION_ID?: string;

  /** Base URL OpenWA calls back for webhooks (e.g. http://backend:3000 inside Docker). */
  @IfSet() @IsUrl({ require_tld: false, require_protocol: true })
  OPENWA_WEBHOOK_BASE_URL?: string;

  @IfSet() @Matches(/^\/[a-zA-Z0-9/_-]+$/)
  OPENWA_WEBHOOK_PATH = DEFAULT_OPENWA_WEBHOOK_PATH;

  /** HMAC-SHA256 secret used to verify OpenWA `X-OpenWA-Signature` webhook headers. */
  @ValidateIf((e: Env) => e.WHATSAPP_PROVIDER === 'openwa')
  @IsString() @MinLength(16)
  OPENWA_WEBHOOK_SECRET?: string;

  /** Optional clinic UUID receiving OpenWA webhooks when no clinic session row matches. */
  @IfSet() @Matches(/^[0-9a-f-]{36}$/i)
  OPENWA_DEFAULT_CLINIC_ID?: string;

  /**
   * Controls native interactive message dispatch against OpenWA:
   * - 'fallback' (default): safe numbered plain-text fallback for stock OpenWA v0.42.1.
   * - 'auto': probes custom fork `/api/capabilities`, sends native when enabled, explicitly falls back on 501.
   * - 'native': requires custom fork native capability; fails loudly on 501 instead of falling back.
   */
  @IfSet() @IsIn(['fallback', 'auto', 'native'])
  OPENWA_INTERACTIVE_MODE: 'fallback' | 'auto' | 'native' = 'fallback';

  // Meta WhatsApp Business Cloud API (future provider; inactive when WHATSAPP_PROVIDER != 'meta').
  // Per-clinic encrypted credentials in `whatsapp_accounts` take precedence when active.
  @ValidateIf((e: Env) => e.WHATSAPP_PROVIDER === 'meta') @IsString() @MinLength(1)
  WHATSAPP_ACCESS_TOKEN?: string;

  @ValidateIf((e: Env) => e.WHATSAPP_PROVIDER === 'meta') @IsString() @MinLength(1)
  WHATSAPP_PHONE_NUMBER_ID?: string;

  @ValidateIf((e: Env) => e.WHATSAPP_PROVIDER === 'meta') @IsString() @MinLength(1)
  WHATSAPP_BUSINESS_ACCOUNT_ID?: string;

  @IfSet() @Matches(/^v\d{1,2}\.\d{1,2}$/)
  WHATSAPP_API_VERSION = 'v25.0';

  @ValidateIf((e: Env) => e.WHATSAPP_PROVIDER === 'meta') @IsString() @MinLength(1)
  WHATSAPP_WEBHOOK_VERIFY_TOKEN?: string;

  @ValidateIf((e: Env) => e.WHATSAPP_PROVIDER === 'meta') @IsString() @MinLength(1)
  WHATSAPP_APP_SECRET?: string;

  /** Optional clinic UUID when routing platform .env WhatsApp webhooks without a clinic row. */
  @IfSet() @Matches(/^[0-9a-f-]{36}$/i)
  WHATSAPP_DEFAULT_CLINIC_ID?: string;

  /** Public base URL (origin only) for Meta WhatsApp webhooks. Defaults to APP_PUBLIC_URL. */
  @IfSet() @IsUrl({ require_tld: false, require_protocol: true })
  WHATSAPP_WEBHOOK_BASE_URL?: string;

  /** Stable registered backend webhook route path for Meta WhatsApp webhooks. */
  @IfSet() @Matches(/^\/[a-zA-Z0-9/_-]+$/)
  WHATSAPP_WEBHOOK_PATH = DEFAULT_WHATSAPP_WEBHOOK_PATH;

  // Override only for isolated tests.
  @IfSet() @IsUrl({ require_tld: false, require_protocol: true })
  WHATSAPP_GRAPH_BASE_URL = 'https://graph.facebook.com';

  // Phase 6: Notifications, Reminders & SMS Gateway (optional platform defaults).
  @Type(() => Number) @IsInt() @Min(5) @Max(3600)
  NOTIFICATION_WORKER_INTERVAL_SECONDS = 30;

  @IsIn(['none', 'http'])
  SMS_PROVIDER: 'none' | 'http' = 'none';

  @IfSet() @IsUrl({ require_tld: false, require_protocol: true })
  SMS_API_URL?: string;

  @IsOptional() @IsString()
  SMS_API_KEY?: string;

  @IsOptional() @IsString()
  SMS_SENDER_ID?: string;

  @IsOptional() @IsString()
  SMS_DLT_ENTITY_ID?: string;

  // Phase 7: Annual Contract, Manual & Razorpay Online Payments (NO recurring auto-debit).
  @IfSet() @IsIn(['test', 'live'])
  RAZORPAY_MODE: 'test' | 'live' = 'test';

  @IsOptional() @IsString()
  RAZORPAY_KEY_ID?: string;

  @IsOptional() @IsString()
  RAZORPAY_KEY_SECRET?: string;

  @IsOptional() @IsString()
  RAZORPAY_WEBHOOK_SECRET?: string;

  /** Override only for isolated tests; locked to Razorpay API host in production. */
  @IfSet() @IsUrl({ require_tld: false, require_protocol: true })
  RAZORPAY_API_BASE_URL = 'https://api.razorpay.com';

  @Type(() => Number) @IsInt() @Min(30) @Max(86400)
  CONTRACT_WORKER_INTERVAL_SECONDS = 3600;
}

export function validateEnv(raw: Record<string, unknown>): Env {
  const env = plainToInstance(Env, raw, { exposeDefaultValues: true });
  const errors = validateSync(env, { skipMissingProperties: false });
  if (errors.length > 0) {
    // Names and rules only: never echo the values, they may be secrets.
    const summary = errors
      .map((e) => `${e.property}: ${Object.values(e.constraints ?? {}).join(', ')}`)
      .join('\n  ');
    throw new Error(`Invalid environment configuration:\n  ${summary}`);
  }
  if (env.NODE_ENV === 'production' && env.KMS_PROVIDER === 'local' && env.ALLOW_LOCAL_KMS !== 'true') {
    throw new Error('Invalid environment configuration:\n  KMS_PROVIDER: use aws in production, or set ALLOW_LOCAL_KMS=true to accept a master key in the environment');
  }
  if (env.NODE_ENV === 'production') {
    if (env.GOOGLE_OAUTH_BASE_URL !== 'https://oauth2.googleapis.com') {
      throw new Error('Invalid environment configuration:\n  GOOGLE_OAUTH_BASE_URL: override is not allowed in production');
    }
    if (env.GOOGLE_AUTH_URL !== 'https://accounts.google.com/o/oauth2/v2/auth') {
      throw new Error('Invalid environment configuration:\n  GOOGLE_AUTH_URL: override is not allowed in production');
    }
    if (env.GOOGLE_API_BASE_URL !== 'https://www.googleapis.com') {
      throw new Error('Invalid environment configuration:\n  GOOGLE_API_BASE_URL: override is not allowed in production');
    }
    if (env.GOOGLE_INTEGRATION_ENABLED === 'true' && env.GOOGLE_REDIRECT_URI && !isHttpsOrLoopbackHttp(env.GOOGLE_REDIRECT_URI)) {
      throw new Error('Invalid environment configuration:\n  GOOGLE_REDIRECT_URI: must use https:// in production (or http://localhost / 127.0.0.1 for local dev)');
    }
    if (env.GOOGLE_WEBHOOK_BASE_URL && !env.GOOGLE_WEBHOOK_BASE_URL.startsWith('https://')) {
      throw new Error('Invalid environment configuration:\n  GOOGLE_WEBHOOK_BASE_URL: must use https:// in production');
    }
    if (env.WHATSAPP_GRAPH_BASE_URL !== 'https://graph.facebook.com') {
      throw new Error('Invalid environment configuration:\n  WHATSAPP_GRAPH_BASE_URL: override is not allowed in production');
    }
    if (env.WHATSAPP_WEBHOOK_BASE_URL && !isHttpsOrLoopbackHttp(env.WHATSAPP_WEBHOOK_BASE_URL)) {
      throw new Error('Invalid environment configuration:\n  WHATSAPP_WEBHOOK_BASE_URL: must use https:// in production (or http://localhost / 127.0.0.1 for local dev)');
    }
    if (env.SMS_API_URL && !env.SMS_API_URL.startsWith('https://')) {
      throw new Error('Invalid environment configuration:\n  SMS_API_URL: must use https:// in production');
    }
    if (env.RAZORPAY_API_BASE_URL !== 'https://api.razorpay.com') {
      throw new Error('Invalid environment configuration:\n  RAZORPAY_API_BASE_URL: override is not allowed in production');
    }
  }
  return env;
}

/** RFC 8252 loopback exception: Google OAuth and local dev permit http://localhost and 127.0.0.1. */
function isHttpsOrLoopbackHttp(rawUrl: string): boolean {
  try {
    return new URL(rawUrl).protocol === 'https:' || isLoopbackHttpUrl(rawUrl);
  } catch {
    return false;
  }
}
