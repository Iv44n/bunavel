/** A sign-in method connected to a user. */
export interface ConnectedAccount {
  provider: string;
  accountId: string;
  connectedAt: Date;
}
