import { Injectable, inject } from 'bunavel';
import { Mailer } from 'bunavel/mail';
import { appConfig } from '../config/app.config';
import type { InvitationEmail } from './interfaces/invitation.interface';

@Injectable()
export class InvitationMailer {
  private readonly mailer = inject(Mailer);
  private readonly appUrl = appConfig().appUrl;

  /** The link opens the web app, which posts the token to POST /invitations/accept. */
  async send(invite: InvitationEmail): Promise<void> {
    const url = new URL('/invitations/accept', this.appUrl);

    url.searchParams.set('token', invite.token);

    // Names come from users: escaped for the HTML part.
    const org = Bun.escapeHTML(invite.orgName);
    const inviter = Bun.escapeHTML(invite.inviterName);

    await this.mailer.send({
      to: invite.to,
      subject: `${invite.inviterName} invited you to ${invite.orgName}`,
      text:
        `${invite.inviterName} invited you to join ${invite.orgName} as ${invite.role}.\n\n` +
        `Accept the invitation: ${url.href}\n\nThe link works once and expires in 7 days.`,
      html:
        `<p>${inviter} invited you to join <strong>${org}</strong> as ${invite.role}.</p>` +
        `<p><a href="${Bun.escapeHTML(url.href)}">Accept the invitation</a></p>` +
        `<p>The link works once and expires in 7 days.</p>`,
    });
  }
}
