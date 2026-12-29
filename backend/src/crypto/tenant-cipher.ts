import { createHmac } from 'node:crypto';
import { seal, unseal } from './key-manager.js';

/** Every encrypted column. Key rotation walks this list, so a new column must be added here. */
export const ENCRYPTED_COLUMNS = [
  'patients.phone_encrypted',
  'whatsapp_accounts.access_token_encrypted',
  'whatsapp_accounts.app_secret_encrypted',
  'whatsapp_accounts.webhook_secret_encrypted',
  'whatsapp_conversations.phone_encrypted',
  'whatsapp_messages.body_encrypted',
  'google_calendar_accounts.refresh_token_encrypted',
  'google_calendar_accounts.access_token_encrypted',
  'notification_provider_accounts.credentials_encrypted',
  'integration_secrets.value_encrypted',
] as const;
export type EncryptedColumn = (typeof ENCRYPTED_COLUMNS)[number];

const FORMAT = 1;
const HEADER = 3;

/**
 * Encrypts the values of one clinic. Clinic, column and row are authenticated with the
 * value: a ciphertext copied to another row or clinic does not decrypt.
 * Layout: format (1 byte), data key version (2 bytes), IV, tag, ciphertext.
 */
export class TenantCipher {
  // Private fields: keys do not show up when an object is logged or serialized.
  readonly #tenantId: string;
  readonly #keys: Map<number, Buffer>;
  readonly #active: number;
  readonly #lookupKey: Buffer;

  constructor(tenantId: string, keys: Map<number, Buffer>, active: number, lookupKey: Buffer) {
    this.#tenantId = tenantId;
    this.#keys = keys;
    this.#active = active;
    this.#lookupKey = lookupKey;
  }

  get activeVersion(): number {
    return this.#active;
  }

  static versionOf(value: Uint8Array): number {
    if (value[0] !== FORMAT) throw new Error('Unknown ciphertext format');
    return Buffer.from(value).readUInt16BE(1);
  }

  encrypt(column: EncryptedColumn, rowId: string, plaintext: string): Uint8Array<ArrayBuffer> {
    const header = Buffer.from([FORMAT, 0, 0]);
    header.writeUInt16BE(this.#active, 1);
    const sealed = seal(this.#keys.get(this.#active)!, Buffer.from(plaintext), this.aad(header, column, rowId));
    return Uint8Array.from(Buffer.concat([header, sealed]));
  }

  decrypt(column: EncryptedColumn, rowId: string, value: Uint8Array): string {
    const version = TenantCipher.versionOf(value);
    const key = this.#keys.get(version);
    if (!key) throw new Error(`Data key version ${version} is not available`);
    const header = value.subarray(0, HEADER);
    return unseal(key, value.subarray(HEADER), this.aad(header, column, rowId)).toString();
  }

  /** Keyed hash for exact lookups. Equal values are recognizable inside one clinic only. */
  lookup(column: EncryptedColumn, value: string): string {
    return createHmac('sha256', this.#lookupKey).update(`${column}|${value}`).digest('hex');
  }

  private aad(header: Uint8Array, column: string, rowId: string): Buffer {
    return Buffer.concat([header, Buffer.from(`${this.#tenantId}|${column}|${rowId}`)]);
  }
}
