import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { DecryptCommand, EncryptCommand, KMSClient } from '@aws-sdk/client-kms';
import { FetchHttpHandler } from '@smithy/fetch-http-handler';

/** Bound to the ciphertext: unwrapping with another context fails. Not secret, visible in CloudTrail. */
export type KeyContext = Record<string, string>;
export interface WrappedKey { wrapped: Uint8Array<ArrayBuffer>; kekId: string }

/** Holds the master key (KEK). Only small secrets pass through it: data keys and TOTP secrets. */
export interface KeyManager {
  wrap(plaintext: Uint8Array, context: KeyContext): Promise<WrappedKey>;
  unwrap(key: WrappedKey, context: KeyContext): Promise<Buffer>;
}
export const KEY_MANAGER = Symbol('KEY_MANAGER');

export interface KeyManagerSettings {
  KMS_PROVIDER: 'aws' | 'local';
  KMS_KEY_ID?: string;
  AWS_REGION?: string;
  KMS_ENDPOINT?: string;
  ENCRYPTION_LOCAL_KEYS?: string;
}

/** The master key never leaves AWS KMS. Credentials come from the standard AWS provider chain. */
export class AwsKeyManager implements KeyManager {
  private readonly client: KMSClient;

  constructor(private readonly keyId: string, region: string, endpoint?: string) {
    this.client = new KMSClient({
      region, endpoint: endpoint || undefined, maxAttempts: 3,
      // fetch honours HTTPS_PROXY (NODE_USE_ENV_PROXY=1); the SDK's default handler does not.
      requestHandler: new FetchHttpHandler({ requestTimeout: 3_000 }),
    });
  }

  async wrap(plaintext: Uint8Array, context: KeyContext): Promise<WrappedKey> {
    const res = await this.client.send(new EncryptCommand({ KeyId: this.keyId, Plaintext: plaintext, EncryptionContext: context }));
    return { wrapped: Uint8Array.from(res.CiphertextBlob!), kekId: res.KeyId! };
  }

  async unwrap({ wrapped, kekId }: WrappedKey, context: KeyContext): Promise<Buffer> {
    const res = await this.client.send(new DecryptCommand({ KeyId: kekId, CiphertextBlob: wrapped, EncryptionContext: context }));
    return Buffer.from(res.Plaintext!);
  }
}

/** Development and tests. The master key sits in the environment, next to the data it protects. */
export class LocalKeyManager implements KeyManager {
  private readonly keys: Map<string, Buffer>;
  private readonly current: string;

  /** `id:64-hex-digits`, comma separated. The first one wraps, all of them unwrap. */
  constructor(spec: string) {
    const entries = spec.split(',').map((e) => e.trim().split(':'));
    if (entries.some(([id, hex]) => !id || !/^[0-9a-f]{64}$/i.test(hex ?? ''))) {
      throw new Error('ENCRYPTION_LOCAL_KEYS must look like id:64-hex-digits[,id:64-hex-digits]');
    }
    this.keys = new Map(entries.map(([id, hex]) => [`local:${id}`, Buffer.from(hex, 'hex')]));
    this.current = `local:${entries[0][0]}`;
  }

  async wrap(plaintext: Uint8Array, context: KeyContext): Promise<WrappedKey> {
    return { wrapped: seal(this.keys.get(this.current)!, plaintext, contextBytes(context)), kekId: this.current };
  }

  async unwrap({ wrapped, kekId }: WrappedKey, context: KeyContext): Promise<Buffer> {
    const key = this.keys.get(kekId);
    if (!key) throw new Error(`Master key ${kekId} is not configured`);
    return unseal(key, wrapped, contextBytes(context));
  }
}

export function createKeyManager(s: KeyManagerSettings): KeyManager {
  return s.KMS_PROVIDER === 'aws'
    ? new AwsKeyManager(s.KMS_KEY_ID!, s.AWS_REGION!, s.KMS_ENDPOINT)
    : new LocalKeyManager(s.ENCRYPTION_LOCAL_KEYS ?? '');
}

const contextBytes = (context: KeyContext) => Buffer.from(JSON.stringify(Object.entries(context).sort()));

const IV = 12;
const TAG = 16;

/** AES-256-GCM: random 96-bit IV, tag, ciphertext. */
export function seal(key: Buffer, plaintext: Uint8Array, aad: Uint8Array): Uint8Array<ArrayBuffer> {
  const iv = randomBytes(IV);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG }).setAAD(aad);
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Uint8Array.from(Buffer.concat([iv, cipher.getAuthTag(), body]));
}

export function unseal(key: Buffer, sealed: Uint8Array, aad: Uint8Array): Buffer {
  const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, IV), { authTagLength: TAG })
    .setAAD(aad).setAuthTag(sealed.subarray(IV, IV + TAG));
  return Buffer.concat([decipher.update(sealed.subarray(IV + TAG)), decipher.final()]);
}
