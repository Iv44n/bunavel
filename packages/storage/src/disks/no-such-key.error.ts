/**
 * What a disk rejects with for a missing key, shaped like Bun's S3 error (`code: 'NoSuchKey'`),
 * so callers check every disk the same way. Throw it from a custom `Disk`.
 */
export class NoSuchKeyError extends Error {
  readonly code = 'NoSuchKey';
  constructor(readonly path: string) {
    super('The specified key does not exist.');
    this.name = 'S3Error';
  }
}
