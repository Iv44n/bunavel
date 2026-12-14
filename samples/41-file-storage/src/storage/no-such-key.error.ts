/** Rejected like a missing S3 object, so callers check `code === 'NoSuchKey'` on every disk. */
export class NoSuchKeyError extends Error {
  readonly code = 'NoSuchKey';

  constructor(readonly key: string) {
    super(`The specified key does not exist: ${key}`);
  }
}
