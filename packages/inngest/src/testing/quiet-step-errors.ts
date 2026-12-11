type ClientLike = { options?: { logger?: unknown }; logger?: Record<string, unknown> };
const quieted = new WeakMap<object, { depth: number; error: unknown }>();

/**
 * The SDK logs every failed step ("Inngest step error", with a stack) through the client's
 * logger. In tests most failures are on purpose (an unmocked wait, a mock that throws), so
 * while `run` runs, drop that line from the SDK's default console logger. A logger the app
 * gave the client is left alone. Returns the restore function.
 */
export function quietStepErrors(fn: unknown): () => void {
  const client = (fn as { client?: ClientLike }).client;
  const base = client?.logger;

  if (!client || client.options?.logger || !base || typeof base.error !== 'function')
    return () => {};

  let state = quieted.get(base);

  if (!state) {
    const hadOwn = Object.hasOwn(base, 'error');
    const error = base.error as (...args: unknown[]) => void;

    state = { depth: 0, error: hadOwn ? error : undefined };
    quieted.set(base, state);

    base.error = (...args: unknown[]) => {
      if (args[1] === 'Inngest step error') return;

      error.apply(base, args);
    };
  }

  state.depth++;
  const current = state;

  return () => {
    if (--current.depth > 0) return;

    quieted.delete(base);

    if (current.error === undefined) delete base.error;
    else base.error = current.error;
  };
}
