import { Injectable } from '@nestjs/common';
import argon2 from 'argon2';

// OWASP Password Storage baseline for Argon2id.
const OPTIONS = { type: argon2.argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

@Injectable()
export class PasswordService {
  private readonly decoy = this.hash('decoy-password-for-constant-work');

  hash(password: string): Promise<string> {
    return argon2.hash(password, OPTIONS);
  }

  /** With no stored hash it does the same work and fails, so timing does not reveal accounts. */
  async verify(storedHash: string | null | undefined, password: string): Promise<boolean> {
    const matches = await argon2.verify(storedHash ?? (await this.decoy), password);
    return Boolean(storedHash) && matches;
  }
}
