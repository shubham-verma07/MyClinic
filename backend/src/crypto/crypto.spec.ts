import { randomBytes } from 'node:crypto';
import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { LocalKeyManager } from './key-manager.js';
import { TenantCipher } from './tenant-cipher.js';

const PHONE = 'patients.phone_encrypted';
const [k1, k2, lookup] = [randomBytes(32), randomBytes(32), randomBytes(32)];
const cipher = new TenantCipher('clinic-a', new Map([[1, k1]]), 1, lookup);

describe('TenantCipher', () => {
  it('returns what was encrypted and never repeats a ciphertext', () => {
    const [x, y] = [cipher.encrypt(PHONE, 'row', 'नमस्ते'), cipher.encrypt(PHONE, 'row', 'नमस्ते')];
    expect(cipher.decrypt(PHONE, 'row', x)).toBe('नमस्ते');
    expect(Buffer.from(x).equals(y)).toBe(false);
  });
  it('refuses a value moved to another row, column or clinic', () => {
    const value = cipher.encrypt(PHONE, 'row', 'x');
    expect(() => cipher.decrypt(PHONE, 'other', value)).toThrow();
    expect(() => cipher.decrypt('integration_secrets.value_encrypted', 'row', value)).toThrow();
    expect(() => new TenantCipher('clinic-b', new Map([[1, k1]]), 1, lookup).decrypt(PHONE, 'row', value)).toThrow();
  });
  it('refuses a changed byte anywhere, the header included', () => {
    const value = cipher.encrypt(PHONE, 'row', 'secret');
    for (let i = 0; i < value.length; i++) {
      const bad = Uint8Array.from(value);
      bad[i] ^= 1;
      expect(() => cipher.decrypt(PHONE, 'row', bad), `byte ${i}`).toThrow();
    }
  });
  it('reads old versions after a rotation and writes the new one', () => {
    const old = cipher.encrypt(PHONE, 'row', 'x');
    const rotated = new TenantCipher('clinic-a', new Map([[1, k1], [2, k2]]), 2, lookup);
    expect(rotated.decrypt(PHONE, 'row', old)).toBe('x');
    expect(TenantCipher.versionOf(rotated.encrypt(PHONE, 'row', 'x'))).toBe(2);
  });
  it('does not show keys when it is logged', () => {
    const shown = inspect(cipher, { depth: 9, showHidden: true }) + JSON.stringify(cipher);
    expect(shown).not.toContain(k1.toString('hex').match(/../g)!.slice(0, 6).join(' '));
    expect(shown).not.toContain('Buffer');
  });
});

describe('LocalKeyManager', () => {
  const [a, b] = [randomBytes(32).toString('hex'), randomBytes(32).toString('hex')];
  it('still unwraps with an older key after a change', async () => {
    const wrapped = await new LocalKeyManager(`a:${a}`).wrap(k1, { tenant: '1' });
    const next = new LocalKeyManager(`b:${b},a:${a}`);
    expect((await next.unwrap(wrapped, { tenant: '1' })).equals(k1)).toBe(true);
    expect((await next.wrap(k1, {})).kekId).toBe('local:b');
  });
  it('binds a wrapped key to its context', async () => {
    const keys = new LocalKeyManager(`a:${a}`);
    await expect(keys.unwrap(await keys.wrap(k1, { tenant: '1' }), { tenant: '2' })).rejects.toThrow();
  });
});
