import { createTransport } from 'nodemailer';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export interface MailSendResult {
  messageId?: string;
}

/** Adapter boundary: another provider needs one more class and one more case in the module. */
export interface MailTransport {
  send(message: MailMessage): Promise<void>;
  sendWithResult?(message: MailMessage): Promise<MailSendResult>;
}
export const MAIL_TRANSPORT = Symbol('MAIL_TRANSPORT');

export interface SmtpSettings {
  host: string; port: number; secure: boolean; requireTls: boolean; user?: string; password?: string; from: string; proxy?: string;
}

/** Works with every provider that offers SMTP, Amazon SES included. */
export class SmtpTransport implements MailTransport {
  private readonly smtp;

  constructor(private readonly settings: SmtpSettings) {
    const { host, port, secure, requireTls, user, password, proxy } = settings;
    this.smtp = createTransport({
      host, port, secure, requireTLS: requireTls && !secure, proxy: proxy || undefined,
      auth: user ? { user, pass: password } : undefined,
      connectionTimeout: 5_000, greetingTimeout: 5_000, socketTimeout: 10_000,
      // Message bodies hold one-time links: never let the library log them.
      logger: false, debug: false,
      disableFileAccess: true, disableUrlAccess: true,
    });
  }

  async send(message: MailMessage): Promise<void> {
    await this.sendWithResult(message);
  }

  async sendWithResult(message: MailMessage): Promise<MailSendResult> {
    const info = await this.smtp.sendMail({ ...message, from: this.settings.from });
    return { messageId: typeof info.messageId === 'string' ? info.messageId : undefined };
  }
}
