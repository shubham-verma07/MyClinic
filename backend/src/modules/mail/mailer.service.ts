import { Inject, Injectable, Logger } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { BRAND } from '../../common/brand.js';
import type { ActionTokenPurpose } from '../../generated/prisma/enums.js';
import type { IssuedLink } from '../identity/identity.service.js';
import { MAIL_TRANSPORT, type MailMessage, type MailTransport } from './mail.transport.js';

export type SecurityEvent = 'password_changed' | 'mfa_enabled' | 'mfa_disabled' | 'recovery_code_used' | 'session_reuse';

const EVENTS: Record<SecurityEvent, string> = {
  password_changed: 'Your password was changed.',
  mfa_enabled: 'Two-step sign-in was turned on for your account.',
  mfa_disabled: 'Two-step sign-in was turned off for your account.',
  recovery_code_used: 'A recovery code was used to sign in to your account.',
  session_reuse: 'We ended one of your sessions because its sign-in data was used twice. Someone may have copied it.',
};

const LINKS: Record<ActionTokenPurpose, (clinic?: string) => { subject: string; intro: string }> = {
  INVITATION: (clinic) => ({
    subject: `Invitation to join ${clinic ?? 'a clinic'} on ${BRAND.name}`,
    intro: `You are invited to join ${clinic ?? 'a clinic'} on ${BRAND.name}. Open this link to accept:`,
  }),
  PASSWORD_RESET: () => ({ subject: `Reset your ${BRAND.name} password`, intro: `Open this link to choose a new password for ${BRAND.name}:` }),
  EMAIL_VERIFICATION: () => ({ subject: `Confirm your email address for ${BRAND.name}`, intro: `Open this link to confirm your email address for ${BRAND.name}:` }),
};

/** What an API response may say about a link. The link itself appears only while e-mail is off. */
export class LinkDelivery {
  @ApiProperty({ required: false, description: 'Only when no e-mail provider is configured. Shown once.' }) url?: string;
  @ApiProperty() expiresAt!: Date;
  @ApiProperty({ required: false, nullable: true, type: String, description: 'Address the link was sent to; null if sending failed' })
  emailedTo?: string | null;
}

@Injectable()
export class Mailer {
  private readonly logger = new Logger(Mailer.name);

  constructor(@Inject(MAIL_TRANSPORT) private readonly transport: MailTransport | null) {}

  get enabled(): boolean {
    return this.transport !== null;
  }

  /** Call after the transaction commits: a rolled-back link must not be sent. */
  async deliver(link: IssuedLink, clinicName?: string): Promise<LinkDelivery> {
    const { url, expiresAt, email, purpose } = link;
    if (!this.enabled) return { url, expiresAt };
    const { subject, intro } = LINKS[purpose](clinicName && oneLine(clinicName));
    const sent = await this.send({
      to: email, subject,
      text: `${intro}\n\n${url}\n\nThe link works once, until ${expiresAt.toUTCString()}.\nIf you did not expect this message, ignore it.\n`,
    }, purpose);
    return { expiresAt, emailedTo: sent ? email : null };
  }

  /** Does not wait and never fails the action it reports on. */
  notify(email: string, event: SecurityEvent): void {
    if (!this.enabled) return;
    void this.send({
      to: email, subject: `Security notice for your ${BRAND.name} account`,
      text: `${EVENTS[event]}\n\nTime: ${new Date().toUTCString()}\n\nIf this was not you, change your password and contact your clinic admin.\n`,
    }, event);
  }

  private async send(message: MailMessage, kind: string): Promise<boolean> {
    try {
      await this.transport!.send({ ...message, text: `${message.text}\n${BRAND.name}\n${BRAND.tagline}\n` });
      return true;
    } catch (err) {
      // Codes only: the message holds a link, and server replies often repeat the address.
      const { code, responseCode } = err as { code?: string; responseCode?: number };
      this.logger.error(`Could not send a ${kind} message: ${code ?? 'unknown'} ${responseCode ?? ''}`.trim());
      return false;
    }
  }
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ');
