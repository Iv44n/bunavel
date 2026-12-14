/** An open invitation, as admins see it. The token is never shown: only the email carries it. */
export interface Invitation {
  id: string;
  email: string;
  role: 'admin' | 'member';
  expiresAt: Date;
}

/** What the invitation email needs. */
export interface InvitationEmail {
  to: string;
  orgName: string;
  inviterName: string;
  role: 'admin' | 'member';
  token: string;
}
