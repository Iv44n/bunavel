/**
 * Run `fn`, again while it fails with an error `retryable` accepts: up to `attempts` tries,
 * 20 ms × attempt apart. Throws the last error.
 */
export async function retryStatement(
  fn: () => Promise<unknown>,
  retryable: (error: unknown) => boolean,
  attempts = 5,
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await fn();

      return;
    } catch (error) {
      if (attempt >= attempts || !retryable(error)) throw error;

      await Bun.sleep(20 * attempt);
    }
  }
}
