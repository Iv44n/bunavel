/** True for a missing-key rejection from any disk: Bun's S3 error or a NoSuchKeyError. */
export function isNoSuchKey(error: unknown): error is Error & { code: 'NoSuchKey' } {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'NoSuchKey'
  );
}
