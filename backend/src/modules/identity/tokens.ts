import { createHash, randomBytes } from 'node:crypto';

/** 256 bits of entropy, so a fast hash is enough for storage. */
export const newToken = (): string => randomBytes(32).toString('base64url');
export const hashToken = (raw: string): string => createHash('sha256').update(raw).digest('hex');
