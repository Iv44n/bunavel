/**
 * @internal What an interceptor threw, boxed on its way out of an attempt: the request fails
 * with it as it is, never retries on it, and doesn't count it as its own (an HttpClientError
 * from a nested request keeps its own `attempts`).
 */
export class InterceptorFailure {
  constructor(readonly error: unknown) {}
}

/** @internal Runs an interceptor hook, boxing what it throws. */
export async function runHook<T>(fn: () => T | Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    throw new InterceptorFailure(error);
  }
}
