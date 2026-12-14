import { template, type MailMessage } from 'bunavel/mail';
import type { User } from '../users/interfaces/user.interface';
import { Digest, type DigestProps } from './digest';
import { Welcome } from './welcome';

/** Headers mail clients show as an "Unsubscribe" button. */
const unsubscribeHeaders = (url: string) => ({
  'List-Unsubscribe': `<${url}>`,
  // One-click unsubscribe (RFC 8058): the client POSTs to the link.
  'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
});

export function welcomeEmail(user: User, appUrl: string, unsubscribeUrl: string): MailMessage {
  return {
    // An address object: a name can't change the recipients.
    to: { name: user.name, address: user.email },
    subject: `Welcome to Acme, ${user.name}`,
    react: template(Welcome, { name: user.name, appUrl, unsubscribeUrl }),
    headers: unsubscribeHeaders(unsubscribeUrl),
    tags: { kind: 'welcome' },
  };
}

export type DigestSummary = Omit<DigestProps, 'name' | 'unsubscribeUrl'>;

export function digestEmail(
  user: User,
  summary: DigestSummary,
  unsubscribeUrl: string,
): MailMessage {
  return {
    to: { name: user.name, address: user.email },
    subject: `Your Acme digest for ${summary.day}`,
    react: template(Digest, { ...summary, name: user.name, unsubscribeUrl }),
    headers: unsubscribeHeaders(unsubscribeUrl),
    tags: { kind: 'digest' },
  };
}
