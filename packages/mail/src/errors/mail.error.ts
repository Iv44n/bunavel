/** Base class of every error `@bunavel/mail` throws. */
export class MailError extends Error {
  override name = 'MailError';
}
