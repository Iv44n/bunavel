/** User ids: letters, digits, `_` and `-`. Nothing else, so an id is safe to log and to show. */
export const USER_ID = /^[\w-]{1,64}$/;

/** The longest an API token may live. Tokens can't be revoked one by one, so keep them short. */
export const MAX_TOKEN_DAYS = 90;
