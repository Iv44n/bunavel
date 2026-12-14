/** Who a bearer token belongs to. */
export interface UserToken {
  typ: 'user';
  /** The user id. */
  sub: string;
  /** Expiry, in seconds since the epoch. */
  exp: number;
}

/** Which file a download link opens. */
export interface LinkToken {
  typ: 'link';
  /** The file id. */
  file: string;
  exp: number;
}

export type TokenPayload = UserToken | LinkToken;
