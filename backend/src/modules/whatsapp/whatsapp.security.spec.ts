import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  buildTemplateComponents,
  classifyInboundCommand,
  hashVerifyToken,
  normalizeWhatsappPhone,
  parseWhatsappWebhook,
  sanitizeWhatsappError,
  verifyMetaSignature,
} from './whatsapp.security.js';

describe('whatsapp security helpers', () => {
  it('verifies valid Meta HMAC-SHA256 signatures and rejects invalid ones', () => {
    const body = Buffer.from('{"object":"whatsapp_business_account","entry":[]}');
    const secret = 'test-app-secret';
    const digest = createHmac('sha256', secret).update(body).digest('hex');

    expect(verifyMetaSignature(body, `sha256=${digest}`, secret)).toBe(true);
    expect(verifyMetaSignature(body, `sha256=${digest}`, 'wrong-secret')).toBe(false);
    expect(verifyMetaSignature(Buffer.from('{"tampered":true}'), `sha256=${digest}`, secret)).toBe(false);
    expect(verifyMetaSignature(body, 'sha1=deadbeef', secret)).toBe(false);
    expect(verifyMetaSignature(undefined, `sha256=${digest}`, secret)).toBe(false);
    expect(verifyMetaSignature(body, undefined, secret)).toBe(false);
  });

  it('hashes verify tokens deterministically as 64-char SHA-256 hex', () => {
    const h = hashVerifyToken('my-verify-token');
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(hashVerifyToken('my-verify-token')).toBe(h);
    expect(hashVerifyToken('other-token')).not.toBe(h);
  });

  it('normalizes phone numbers with India default for 10-digit numbers', () => {
    expect(normalizeWhatsappPhone('9876543210')).toBe('+919876543210');
    expect(normalizeWhatsappPhone('+91 98765 43210')).toBe('+919876543210');
    expect(normalizeWhatsappPhone('919876543210')).toBe('+919876543210');
    expect(normalizeWhatsappPhone('123')).toBeNull();
  });

  it('classifies inbound commands', () => {
    expect(classifyInboundCommand('STOP')).toBe('STOP');
    expect(classifyInboundCommand('unsubscribe please')).toBe('STOP');
    expect(classifyInboundCommand('start')).toBe('START');
    expect(classifyInboundCommand('my appointments')).toBe('STATUS');
    expect(classifyInboundCommand('status')).toBe('STATUS');
    expect(classifyInboundCommand('Book')).toBe('BOOK');
    expect(classifyInboundCommand('cancel')).toBe('CANCEL');
    expect(classifyInboundCommand('Hi')).toBe('HELP');
    expect(classifyInboundCommand('random text')).toBe('UNKNOWN');
  });

  it('parses inbound messages and status updates safely', () => {
    const parsed = parseWhatsappWebhook({
      entry: [{
        changes: [{
          value: {
            metadata: { phone_number_id: '12345' },
            messages: [
              { id: 'wamid.1', from: '919876543210', timestamp: '1700000000', type: 'text', text: { body: 'STATUS' } },
              { id: 'wamid.2', from: '919876543210', type: 'interactive', interactive: { button_reply: { id: 'stop', title: 'STOP' } } },
            ],
            statuses: [
              { id: 'wamid.out1', recipient_id: '919876543210', status: 'delivered' },
              { id: 'wamid.out2', status: 'failed', errors: [{ code: 131026, title: 'Failed for +919876543210' }] },
            ],
          },
        }],
      }],
    });

    expect(parsed.messages).toHaveLength(2);
    expect(parsed.messages[0]).toMatchObject({ phoneNumberId: '12345', from: '+919876543210', type: 'text', text: 'STATUS' });
    expect(parsed.messages[1]).toMatchObject({ type: 'interactive', text: 'STOP' });
    expect(parsed.statuses).toHaveLength(2);
    expect(parsed.statuses[0]).toMatchObject({ status: 'DELIVERED', providerMessageId: 'wamid.out1' });
    expect(parsed.statuses[1].errorMessage).toContain('[redacted-phone]');
  });

  it('redacts bearer tokens and phone numbers from error strings', () => {
    const out = sanitizeWhatsappError('Auth failed Bearer secretToken123.abc for +919876543210');
    expect(out).not.toContain('secretToken123');
    expect(out).not.toContain('9876543210');
    expect(out).toContain('Bearer [redacted]');
    expect(out).toContain('[redacted-phone]');
  });

  it('builds ordered template body parameters', () => {
    expect(buildTemplateComponents({ b: '10:30 AM', a: 'Dr. Rao' })).toEqual([
      { type: 'body', parameters: [{ type: 'text', text: 'Dr. Rao' }, { type: 'text', text: '10:30 AM' }] },
    ]);
    expect(buildTemplateComponents({})).toEqual([]);
  });

  it('throws WhatsappApiError on Meta API authentication failure and timeout', async () => {
    const { WhatsappApiError, WhatsappClient } = await import('./whatsapp.client.js');
    const mockConfig = { get: () => 'https://graph.example.test' } as never;
    const client = new WhatsappClient(mockConfig);
    const origFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async () => new Response(JSON.stringify({
        error: { code: 190, message: 'Invalid OAuth access token.' },
      }), { status: 401, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;

      await expect(client.sendText({
        apiVersion: 'v25.0',
        phoneNumberId: '12345',
        accessToken: 'bad-token',
        to: '+919876543210',
        body: 'Hi',
      })).rejects.toSatisfy((err: unknown) => err instanceof WhatsappApiError && err.statusCode === 401 && err.errorCode === '190');

      globalThis.fetch = (async () => {
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      }) as typeof fetch;

      await expect(client.sendText({
        apiVersion: 'v25.0',
        phoneNumberId: '12345',
        accessToken: 'good-token',
        to: '+919876543210',
        body: 'Hi',
      })).rejects.toMatchObject({ statusCode: 0, errorCode: 'NETWORK_ERROR' });
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
