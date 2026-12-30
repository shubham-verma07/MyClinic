import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { MetaCloudApiProvider } from '../meta/meta-cloud-api.provider.js';
import { formatInteractiveFallbackText } from '../whatsapp-provider.interface.js';
import { OpenWaApiError, OpenWaClient } from './openwa.client.js';
import { OpenWaProvider, renderOpenWaFallbackText } from './openwa.provider.js';
import {
  fromOpenWaChatId,
  mapOpenWaAckStatus,
  mapOpenWaSessionStatus,
  parseOpenWaWebhook,
  sanitizeOpenWaSessionName,
  toOpenWaChatId,
  verifyOpenWaSignature,
} from './openwa.mapper.js';
import { WhatsappClient } from '../../whatsapp.client.js';
import { parseWhatsappWebhook } from '../../whatsapp.security.js';
import { paginateOptions } from '../../whatsapp-copy.js';
import { classifyRescheduleEvent } from '../../../appointments/appointments-lifecycle.service.js';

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
      expect(meta.capabilities).toEqual({ interactiveButtons: true, interactiveList: true, polls: false });
      await expect(meta.sendTextMessage({ tenantId: 't1', to: '+919876543210', body: 'hi' })).rejects.toMatchObject({ code: 'META_PROVIDER_INACTIVE' });
      await expect(meta.sendInteractiveButtons({
        tenantId: 't1', to: '+919876543210', body: 'Choose', buttons: [{ id: 'lang:en', title: 'English' }],
      })).rejects.toMatchObject({ code: 'META_PROVIDER_INACTIVE' });
      await expect(meta.sendInteractiveList({
        tenantId: 't1', to: '+919876543210', body: 'Choose', options: [{ id: 'menu:book', title: 'Book' }],
      })).rejects.toMatchObject({ code: 'META_PROVIDER_INACTIVE' });
      await expect(meta.sendPollMessage({
        tenantId: 't1', to: '+919876543210', name: 'Q?', options: ['A', 'B'],
      })).rejects.toMatchObject({ code: 'META_PROVIDER_INACTIVE' });
      await expect(meta.initialize('t1')).rejects.toMatchObject({ code: 'META_PROVIDER_INACTIVE' });
      expect(fetchCalled).toBe(false);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('sends numbered text fallback (never polls) on OpenWaProvider interactive calls', async () => {
    const mockConfig = {
      get: (key: string) => key === 'OPENWA_BASE_URL' ? 'http://openwa.test:2785' : key === 'OPENWA_API_KEY' ? 'owa-secret-key-999' : undefined,
    } as never;
    const client = new OpenWaClient(mockConfig);
    const sessions = { resolveSessionForSend: async () => ({ accountId: 'a1', sessionId: 'sess-1' }) } as never;
    const provider = new OpenWaProvider(client, sessions);
    expect(provider.capabilities).toEqual({ interactiveButtons: false, interactiveList: false, polls: true });

    const origFetch = globalThis.fetch;
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    try {
      globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) });
        return new Response(JSON.stringify({ messageId: `m-${calls.length}`, timestamp: 1735400000 }), { status: 201 });
      }) as typeof fetch;

      const btnRes = await provider.sendInteractiveButtons({
        tenantId: 't1',
        to: '+919876543210',
        body: 'Welcome!\n\nPlease select your preferred language.',
        buttons: [{ id: 'lang:en', title: 'English' }, { id: 'lang:hi', title: 'हिंदी' }],
      });
      expect(btnRes.deliveredAs).toBe('text');
      expect(btnRes.usedFallback).toBe('text');
      expect(calls[0].url).toContain('/messages/send-text');
      expect(calls[0].url).not.toContain('send-poll');
      expect(String(calls[0].body.text)).toContain('1. English');
      expect(String(calls[0].body.text)).toContain('2. हिंदी');
      expect(String(calls[0].body.text).toLowerCase()).not.toContain('view votes');

      const listRes = await provider.sendInteractiveList({
        tenantId: 't1',
        to: '+919876543210',
        body: 'Select branch',
        options: [{ id: 'b1', title: 'Kalyanpur', description: 'Kanpur' }, { id: 'b2', title: 'Rawatpur' }],
      });
      expect(listRes.deliveredAs).toBe('text');
      expect(listRes.usedFallback).toBe('text');
      expect(calls[1].url).toContain('/messages/send-text');
      expect(calls[1].url).not.toContain('send-poll');
      expect(String(calls[1].body.text)).toContain('1. Kalyanpur — Kanpur');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('extracts stable interactive reply IDs from OpenWA and Meta webhook payloads', () => {
    const owa = parseOpenWaWebhook({
      event: 'message.received',
      sessionId: 'sess-1',
      data: {
        id: 'msg-int-1',
        from: '919876543210@c.us',
        type: 'buttons_response',
        selectedButtonId: 'lang:hi',
        body: 'हिंदी',
        fromMe: false,
      },
    });
    expect(owa.messages[0]).toMatchObject({ type: 'interactive', selectedOptionId: 'lang:hi', text: 'हिंदी' });

    const nativeFlow = parseOpenWaWebhook({
      event: 'message.received',
      sessionId: 'sess-1',
      data: {
        id: 'msg-int-2',
        from: '919876543210@c.us',
        type: 'interactive',
        nativeFlowResponseMessage: { paramsJson: JSON.stringify({ id: 'menu:book' }) },
        fromMe: false,
      },
    });
    expect(nativeFlow.messages[0]).toMatchObject({ type: 'interactive', selectedOptionId: 'menu:book' });

    const meta = parseWhatsappWebhook({
      entry: [{
        changes: [{
          value: {
            metadata: { phone_number_id: 'pn-1' },
            messages: [{
              id: 'wamid-1',
              from: '919876543210',
              type: 'interactive',
              interactive: { list_reply: { id: 'branch:abc', title: 'Kalyanpur' } },
            }],
          },
        }],
      }],
    });
    expect(meta.messages[0]).toMatchObject({ type: 'interactive', selectedOptionId: 'branch:abc', text: 'Kalyanpur' });
  });

  it('formats Meta Cloud API interactive button and list payloads accurately', async () => {
    const config = { get: () => 'https://graph.test' } as never;
    const client = new WhatsappClient(config);
    const origFetch = globalThis.fetch;
    const sentBodies: Record<string, unknown>[] = [];
    try {
      globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
        sentBodies.push(JSON.parse(String(init?.body ?? '{}')));
        return new Response(JSON.stringify({ messages: [{ id: `wamid-${sentBodies.length}` }] }), { status: 200 });
      }) as typeof fetch;

      await client.sendInteractiveButtons({
        apiVersion: 'v25.0',
        phoneNumberId: 'pn-1',
        accessToken: 'tok-123',
        to: '+919876543210',
        body: 'Select language',
        buttons: [{ id: 'lang:en', title: 'English' }, { id: 'lang:hi', title: 'हिंदी' }],
      });
      expect(sentBodies[0]).toMatchObject({
        type: 'interactive',
        interactive: {
          type: 'button',
          action: {
            buttons: [
              { type: 'reply', reply: { id: 'lang:en', title: 'English' } },
              { type: 'reply', reply: { id: 'lang:hi', title: 'हिंदी' } },
            ],
          },
        },
      });

      await client.sendInteractiveList({
        apiVersion: 'v25.0',
        phoneNumberId: 'pn-1',
        accessToken: 'tok-123',
        to: '+919876543210',
        body: 'Choose branch',
        buttonLabel: 'Branches',
        options: [{ id: 'branch:1', title: 'Kalyanpur', description: 'Open today' }],
      });
      expect(sentBodies[1]).toMatchObject({
        type: 'interactive',
        interactive: {
          type: 'list',
          action: {
            button: 'Branches',
            sections: [{ rows: [{ id: 'branch:1', title: 'Kalyanpur', description: 'Open today' }] }],
          },
        },
      });
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('paginates long option lists cleanly and formats fallback text without poll artifacts', () => {
    const items = Array.from({ length: 12 }, (_, i) => ({ id: `slot:${i}`, title: `09:${String(i * 5).padStart(2, '0')} AM` }));
    const p0 = paginateOptions(items, 0, 8, 'en');
    expect(p0.page).toBe(0);
    expect(p0.totalPages).toBe(2);
    expect(p0.items.some((i) => i.id === 'page:next')).toBe(true);
    expect(p0.items.some((i) => i.id === 'page:prev')).toBe(false);

    const p1 = paginateOptions(items, 1, 8, 'hi');
    expect(p1.page).toBe(1);
    expect(p1.items.some((i) => i.id === 'page:prev')).toBe(true);
    expect(p1.items.some((i) => i.id === 'page:next')).toBe(false);

    const txt = formatInteractiveFallbackText({ kind: 'buttons', body: 'Hello', options: p0.items.slice(0, 2) });
    expect(txt).toContain('1. 09:00 AM');
    expect(txt).not.toContain('View votes');
  });

  it('classifies appointment reschedule changes into the single most specific event type', () => {
    const base = {
      timezone: 'Asia/Kolkata',
      previousBranchId: 'b1',
      newBranchId: 'b1',
      previousDoctorId: 'd1',
      newDoctorId: 'd1',
      previousStartsAt: new Date('2026-12-30T04:30:00Z'), // 10:00 IST
      newStartsAt: new Date('2026-12-30T04:30:00Z'),
    };
    expect(classifyRescheduleEvent({ ...base, newDoctorId: 'd2' })).toBe('appointment.doctor_changed');
    expect(classifyRescheduleEvent({ ...base, newBranchId: 'b2' })).toBe('appointment.branch_changed');
    expect(classifyRescheduleEvent({ ...base, newStartsAt: new Date('2026-12-31T04:30:00Z') })).toBe('appointment.date_changed');
    expect(classifyRescheduleEvent({ ...base, newStartsAt: new Date('2026-12-30T06:00:00Z') })).toBe('appointment.time_changed');
    expect(classifyRescheduleEvent({
      ...base,
      newBranchId: 'b2',
      newStartsAt: new Date('2026-12-31T06:00:00Z'),
    })).toBe('appointment.rescheduled');
  });

  it('uses custom fork capabilities honestly in auto and native modes (never silently downgrades)', async () => {
    const mockSessions = {
      resolveSessionForSend: async () => ({ sessionId: 'sess-custom' }),
    } as never;

    const makeConfig = (mode: 'fallback' | 'auto' | 'native') =>
      ({ get: (key: string) => (key === 'OPENWA_INTERACTIVE_MODE' ? mode : undefined) }) as never;

    // 1. auto mode dispatches native buttons when gateway advertises replyButtons: true
    const nativeClient = {
      getCapabilities: async () => ({
        provider: 'openwa-custom',
        capabilities: { text: true, media: true, replyButtons: true, interactiveLists: true },
      }),
      sendInteractiveButtons: async () => ({
        messageId: 'msg-btn-1',
        timestamp: 1735560000,
        deliveredAs: 'interactive_buttons' as const,
        verificationStatus: 'experimental_unverified' as const,
      }),
      sendInteractiveList: async () => ({
        messageId: 'msg-list-1',
        timestamp: 1735560001,
        deliveredAs: 'interactive_list' as const,
        verificationStatus: 'experimental_unverified' as const,
      }),
      sendText: async () => ({ messageId: 'msg-txt-1', timestamp: 1735560002 }),
    } as unknown as OpenWaClient;

    const autoProvider = new OpenWaProvider(nativeClient, mockSessions, makeConfig('auto'));
    const btnRes = await autoProvider.sendInteractiveButtons({
      tenantId: 't1',
      to: '+919876543210',
      body: 'Confirm?',
      buttons: [{ id: 'CONFIRM', title: 'Confirm' }],
    });
    expect(btnRes.deliveredAs).toBe('interactive_buttons');
    expect(btnRes.verificationStatus).toBe('experimental_unverified');

    const listRes = await autoProvider.sendInteractiveList({
      tenantId: 't1',
      to: '+919876543210',
      body: 'Pick doctor',
      buttonLabel: 'Choose',
      options: [{ id: 'DOC_1', title: 'Dr. Rao', description: 'General' }],
    });
    expect(listRes.deliveredAs).toBe('interactive_list');

    // 2. auto mode records explicit fallback when custom fork throws 501 UNSUPPORTED_CAPABILITY
    const unsupportedClient = {
      getCapabilities: async () => ({
        provider: 'openwa-custom',
        capabilities: { text: true, media: true, replyButtons: true, interactiveLists: true },
      }),
      sendInteractiveButtons: async () => {
        throw new OpenWaApiError(501, 'UNSUPPORTED_CAPABILITY', 'Not verified');
      },
      sendText: async () => ({ messageId: 'msg-fallback-1', timestamp: 1735560003 }),
    } as unknown as OpenWaClient;

    const fallbackProvider = new OpenWaProvider(unsupportedClient, mockSessions, makeConfig('auto'));
    const fbRes = await fallbackProvider.sendInteractiveButtons({
      tenantId: 't1',
      to: '+919876543210',
      body: 'Confirm?',
      buttons: [{ id: 'CONFIRM', title: 'Confirm' }],
    });
    expect(fbRes.deliveredAs).toBe('text');
    expect(fbRes.usedFallback).toBe('text');
    expect(fbRes.fallbackReason).toBe('UNSUPPORTED_CAPABILITY');

    // 3. native mode rejects loudly instead of silently downgrading
    const strictProvider = new OpenWaProvider(unsupportedClient, mockSessions, makeConfig('native'));
    await expect(
      strictProvider.sendInteractiveButtons({
        tenantId: 't1',
        to: '+919876543210',
        body: 'Confirm?',
        buttons: [{ id: 'CONFIRM', title: 'Confirm' }],
      }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_CAPABILITY' });

    // 4. OpenWA baileys-message-mapper data.button shape parses into DocDin interactive reply
    const parsed = parseOpenWaWebhook({
      event: 'message.received',
      sessionId: 'sess-custom',
      data: {
        id: 'reply-1',
        from: '919876543210@c.us',
        type: 'text',
        body: 'Confirm',
        button: { id: 'CONFIRM_APPOINTMENT', text: 'Confirm' },
      },
    });
    expect(parsed.messages[0]).toMatchObject({
      type: 'interactive',
      selectedOptionId: 'CONFIRM_APPOINTMENT',
    });
  });
});
