/** Who a bearer token belongs to. */
export interface UserToken {
  /** What the token is for, so a kind of token added later can't pass as a user's. */
  typ: 'user';
  /** The user id. */
  sub: string;
  /** Expiry, in seconds since the epoch. */
  exp: number;
}

/** Every kind of token the app signs. */
export type TokenPayload = UserToken;
