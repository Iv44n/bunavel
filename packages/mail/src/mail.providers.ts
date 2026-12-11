import type { MailQueueLink } from './interfaces/mail-queue-link.interface';
import type { MailerOptions } from './interfaces/mailer-options.interface';
import { QUEUE } from './mail.constants';
import { Mailer } from './mailer/mailer';

export function createMailer(options: MailerOptions, link?: MailQueueLink): Mailer {
  const mailer = new Mailer(options);

  mailer[QUEUE] = link;

  return mailer;
}
