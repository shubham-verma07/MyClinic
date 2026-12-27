import { describe, expect, it } from 'vitest';
import { base32, matchTotp, totpCode } from './totp.js';

const secret = Buffer.from('12345678901234567890');

describe('TOTP', () => {
  // RFC 6238 appendix B, last six digits
  it.each([[59, '287082'], [1111111109, '081804'], [1234567890, '005924'], [2000000000, '279037']])('matches the RFC at %d s', (time, code) => {
    expect(totpCode(secret, Math.floor(time / 30))).toBe(code);
  });
  it('allows one step of drift and no more', () => {
    const now = 1_234_567_890_000;
    const step = Math.floor(now / 30_000);
    expect(matchTotp(secret, totpCode(secret, step - 1), now)).toBe(step - 1);
    expect(matchTotp(secret, totpCode(secret, step + 1), now)).toBe(step + 1);
    expect(matchTotp(secret, totpCode(secret, step - 2), now)).toBeNull();
    expect(matchTotp(secret, '', now)).toBeNull();
  });
  it('encodes base32 like RFC 4648', () => expect(base32(Buffer.from('foobar'))).toBe('MZXW6YTBOI'));
});
