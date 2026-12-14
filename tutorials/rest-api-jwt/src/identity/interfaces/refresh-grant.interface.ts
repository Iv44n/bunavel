/** What a valid refresh token stands for. */
export interface RefreshGrant {
  /** The refresh session (one per sign-in); the access token carries it as `sid`. */
  sessionId: string;
  userId: string;
  /** When the user last proved who they are: the sign-in, not the latest refresh. */
  authTime: Date;
}
