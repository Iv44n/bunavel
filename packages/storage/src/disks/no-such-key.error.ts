export class NoSuchKeyError extends Error {
  readonly code = 'NoSuchKey';
  constructor(readonly path: string) {
    super('The specified key does not exist.');
    this.name = 'S3Error';
  }
}
