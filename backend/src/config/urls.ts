/**
 * Centralized URL and webhook path helpers so switching between localhost, ngrok,
 * and a permanent production domain requires only environment variable changes.
 */
export const DEFAULT_WHATSAPP_WEBHOOK_PATH = '/api/v1/webhooks/whatsapp';
export const DEFAULT_OPENWA_WEBHOOK_PATH = '/api/v1/webhooks/openwa';
export const DEFAULT_GOOGLE_WEBHOOK_PATH = '/api/v1/webhooks/google-calendar';
export const DEFAULT_GOOGLE_CALLBACK_PATH = '/api/v1/integrations/google/callback';

/** Joins an origin/base URL and a route path with exactly one separating slash. */
export function joinBaseAndPath(baseUrl: string, routePath: string): string {
  const cleanBase = baseUrl.trim().replace(/\/+$/, '');
  const cleanPath = `/${routePath.trim().replace(/^\/+/, '').replace(/\/+$/, '')}`;
  return cleanPath === '/' ? cleanBase : `${cleanBase}${cleanPath}`;
}

export function buildWhatsappWebhookUrl(env: {
  appPublicUrl: string;
  whatsappWebhookBaseUrl?: string;
  whatsappWebhookPath?: string;
}): string {
  const base = env.whatsappWebhookBaseUrl?.trim() || env.appPublicUrl;
  const path = env.whatsappWebhookPath?.trim() || DEFAULT_WHATSAPP_WEBHOOK_PATH;
  return joinBaseAndPath(base, path);
}

export function buildOpenWaWebhookUrl(env: {
  appPublicUrl: string;
  openwaWebhookBaseUrl?: string;
  openwaWebhookPath?: string;
}): string {
  const base = env.openwaWebhookBaseUrl?.trim() || env.appPublicUrl;
  const path = env.openwaWebhookPath?.trim() || DEFAULT_OPENWA_WEBHOOK_PATH;
  return joinBaseAndPath(base, path);
}

export function buildGoogleWebhookUrl(webhookBaseUrl: string): string {
  return joinBaseAndPath(webhookBaseUrl, DEFAULT_GOOGLE_WEBHOOK_PATH);
}

export function buildGoogleCallbackUrl(env: {
  appPublicUrl: string;
  googleRedirectUri?: string;
}): string {
  return env.googleRedirectUri?.trim() || joinBaseAndPath(env.appPublicUrl, DEFAULT_GOOGLE_CALLBACK_PATH);
}

/** True only for explicit loopback HTTP hosts (RFC 8252 / local dev). */
export function isLoopbackHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
  } catch {
    return false;
  }
}
