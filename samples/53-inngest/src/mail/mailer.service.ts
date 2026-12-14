import { Injectable } from 'bunavel';

export interface SentMail {
  to: string;
  template: 'welcome' | 'tips' | 'nudge';
}

/** A stand-in for a mail provider: it records what it would send. */
@Injectable()
export class MailerService {
  readonly sent: SentMail[] = [];

  async send(to: string, template: SentMail['template']): Promise<SentMail> {
    const mail = { to, template };

    this.sent.push(mail);

    return mail;
  }
}
