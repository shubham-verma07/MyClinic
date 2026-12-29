import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { MetaCloudApiProvider } from '../meta/meta-cloud-api.provider.js';
import { OpenWaApiError, OpenWaClient } from './openwa.client.js';
import {
  fromOpenWaChatId,
  mapOpenWaAckStatus,
  mapOpenWaSessionStatus,
  parseOpenWaWebhook,
  sanitizeOpenWaSessionName,
  toOpenWaChatId,
  verifyOpenWaSignature,
} from './openwa.mapper.js';
import { renderOpenWaFallbackText } from './openwa.provider.js';

describe('OpenWA mapper and security helpers', () => {
  it('converts phone numbers to and from OpenWA chat IDs safely', () => {
    expect(toOpenWaChatId('9876543210')).toBe('919876543210@c.us');
    expect(toOpenWaChatId('+91 98765 43210')).toBe('919876543210@c.us');
    expect(toOpenWaChatId('12')).toBeNull();

    expect(fromOpenWaChatId('919876543210@c.us')).toBe('+919876543210');
    expect(fromOpenWaChatId('919876543210:12@s.whatsapp.net')).toBe('+919876543210');
    expect(fromOpenWaChatId('120363000@g.us')).toBeNull();
    expect(fromOpenWaChatId('status@broadcast')).toBeNull();
    expect(fromOpenWaChatId('123456@newsletter')).toBeNull();
    expect(fromOpenWaChatId('999888777@lid')).toBeNull();
  });

  it('sanitizes session names to OpenWA alphanumeric-hyphen constraints', () => {
    expect(sanitizeOpenWaSessionName('Sunrise Family Clinic!')).toBe('sunrise-family-clinic');
    expect(sanitizeOpenWaSessionName('a')).toBe('docdin-a');
    expect(sanitizeOpenWaSessionName('x'.repeat(80))).toHaveLength(50);
  });

  it('maps OpenWA session statuses and delivery acks accurately', () => {
    expect(mapOpenWaSessionStatus('ready')).toBe('CONNECTED');
    expect(mapOpenWaSessionStatus('qr_ready')).toBe('QR_READY');
    expect(mapOpenWaSessionStatus('authenticating')).toBe('AUTHENTICATING');
    expect(mapOpenWaSessionStatus('created')).toBe('INITIALIZING');
    expect(mapOpenWaSessionStatus('action_required')).toBe('ACTION_REQUIRED');
    expect(mapOpenWaSessionStatus('failed')).toBe('FAILED');
    expect(mapOpenWaSessionStatus('disconnected')).toBe('DISCONNECTED');

    expect(mapOpenWaAckStatus('sent')).toBe('SENT');
    expect(mapOpenWaAckStatus('delivered')).toBe('DELIVERED');
    expect(mapOpenWaAckStatus('read')).toBe('READ');
    expect(mapOpenWaAckStatus('failed')).toBe('FAILED');
    expect(mapOpenWaAckStatus('pending')).toBeNull();
    expect(mapOpenWaAckStatus(1)).toBe('SENT');
    expect(mapOpenWaAckStatus(2)).toBe('DELIVERED');
    expect(mapOpenWaAckStatus(3)).toBe('READ');
    expect(mapOpenWaAckStatus(-1)).toBe('FAILED');
  });

  it('verifies X-OpenWA-Signature HMAC-SHA256 digests in constant time', () => {
    const raw = Buffer.from('{"event":"message.received","sessionId":"s1","data":{}}');
    const secret = 'openwa-webhook-secret-123456';
    const digest = createHmac('sha256', secret).update(raw).digest('hex');

    expect(verifyOpenWaSignature(raw, `sha256=${digest}`, secret)).toBe(true);
    expect(verifyOpenWaSignature(raw, `sha256=${digest}`, 'wrong-secret')).toBe(false);
    expect(verifyOpenWaSignature(Buffer.from('{"tampered":true}'), `sha256=${digest}`, secret)).toBe(false);
    expect(verifyOpenWaSignature(raw, 'sha1=abc', secret)).toBe(false);
    expect(verifyOpenWaSignature(undefined, `sha256=${digest}`, secret)).toBe(false);
    expect(verifyOpenWaSignature(raw, undefined, secret)).toBe(false);
  });

  it('parses OpenWA message, ack, failed, and session webhook envelopes', () => {
    const inbound = parseOpenWaWebhook({
      event: 'message.received',
      sessionId: 'sess-1',
      deliveryId: 'dlv-1',
      idempotencyKey: 'key-1',
      data: {
        id: 'msg-1',
        from: '919876543210@c.us',
        body: 'Hi',
        type: 'text',
        fromMe: false,
        isGroup: false,
        timestamp: 1735400000,
      },
    });
    expect(inbound.deliveryId).toBe('dlv-1');
    expect(inbound.messages).toEqual([
      {
        provider: 'openwa',
        routingKey: 'sess-1',
        providerMessageId: 'msg-1',
        from: '+919876543210',
        timestamp: '1735400000',
        type: 'text',
        text: 'Hi',
      },
    ]);

    expect(parseOpenWaWebhook({
      event: 'message.received',
      sessionId: 'sess-1',
      data: { id: 'msg-echo', from: '919876543210@c.us', body: 'hi', fromMe: true },
    }).messages).toHaveLength(0);

    expect(parseOpenWaWebhook({
      event: 'message.received',
      sessionId: 'sess-1',
      data: { id: 'msg-grp', from: '120363@g.us', body: 'hi', isGroup: true },
    }).messages).toHaveLength(0);

    const ack = parseOpenWaWebhook({
      event: 'message.ack',
      sessionId: 'sess-1',
      data: { id: 'msg-out-1', messageId: 'msg-out-1', status: 'delivered', ack: 2 },
    });
    expect(ack.statuses).toEqual([
      {
        provider: 'openwa',
        routingKey: 'sess-1',
        providerMessageId: 'msg-out-1',
        status: 'DELIVERED',
        errorCode: null,
        errorMessage: null,
      },
    ]);

    const failed = parseOpenWaWebhook({
      event: 'message.failed',
      sessionId: 'sess-1',
      data: { id: 'msg-out-2', status: 'failed' },
    });
    expect(failed.statuses[0]).toMatchObject({ providerMessageId: 'msg-out-2', status: 'FAILED', errorCode: 'DELIVERY_FAILED' });

    const auth = parseOpenWaWebhook({
      event: 'session.authenticated',
      sessionId: 'sess-1',
      data: { sessionId: 'sess-1', phone: '919876543210' },
    });
    expect(auth.sessions[0]).toMatchObject({ event: 'session.authenticated', status: 'CONNECTED', phone: '+919876543210' });

    expect(renderOpenWaFallbackText('appointment.confirmed', { a: 'Dr. Rao', b: '10:30 AM' }))
      .toBe('appointment confirmed: Dr. Rao — 10:30 AM');
  });

  it('sends X-API-Key on OpenWA requests and sanitizes auth/network errors', async () => {
    const mockConfig = {
      get: (key: string) => key === 'OPENWA_BASE_URL' ? 'http://openwa.test:2785' : key === 'OPENWA_API_KEY' ? 'owa-secret-key-999' : undefined,
    } as never;
    const client = new OpenWaClient(mockConfig);
    const origFetch = globalThis.fetch;
    const capturedHeaders: Record<string, string>[] = [];

    try {
      globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
        capturedHeaders.push(Object.fromEntries(new Headers(init?.headers).entries()));
        return new Response(JSON.stringify({ messageId: 'owa-msg-1', timestamp: 1735400000 }), { status: 201 });
      }) as typeof fetch;

      const sent = await client.sendText('sess-1', '919876543210@c.us', 'Hello');
      expect(sent.messageId).toBe('owa-msg-1');
      expect(capturedHeaders[0]['x-api-key']).toBe('owa-secret-key-999');

      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ message: 'Unauthorized Bearer secret123 for +919876543210' }), { status: 401 })
      ) as typeof fetch;
      await expect(client.getSession('sess-1')).rejects.toSatisfy(
        (err: unknown) => err instanceof OpenWaApiError && err.statusCode === 401 && !err.message.includes('secret123') && !err.message.includes('9876543210'),
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('keeps MetaCloudApiProvider strictly inactive when WHATSAPP_PROVIDER is openwa', async () => {
    const config = {
      get: (key: string) => key === 'WHATSAPP_PROVIDER' ? 'openwa' : undefined,
    } as never;
    const meta = new MetaCloudApiProvider(config);
    const origFetch = globalThis.fetch;
    let fetchCalled = false;
    globalThis.fetch = (async () => { fetchCalled = true; throw new Error('must not call Meta'); }) as typeof fetch;
    try {
      const status = await meta.getSessionStatus('tenant-1');
      expect(status).toMatchObject({ provider: 'meta', configured: false, status: 'DISCONNECTED' });
      await expect(meta.sendTextMessage({ tenantId: 't1', to: '+919876543210', body: 'hi' })).rejects.toMatchObject({ code: 'META_PROVIDER_INACTIVE' });
      await expect(meta.initialize('t1')).rejects.toMatchObject({ code: 'META_PROVIDER_INACTIVE' });
      expect(fetchCalled).toBe(false);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
