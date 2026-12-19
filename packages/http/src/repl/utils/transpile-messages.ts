/** The messages of a transpile error: a BuildMessage, or an AggregateError of several. */
export function transpileMessages(error: unknown): string[] {
  if (!(error instanceof Object)) return [String(error)];

  const own = 'message' in error && typeof error.message === 'string' ? [error.message] : [];
  const nested =
    'errors' in error && Array.isArray(error.errors)
      ? error.errors.flatMap((e: unknown) => transpileMessages(e))
      : [];

  return [...own, ...nested];
}
