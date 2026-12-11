/** Runs every `afterCommit()` callback in order, then rethrows the first error, if any. */
export async function runHooks(hooks: Array<() => unknown>): Promise<void> {
  let failure: { error: unknown } | undefined;

  for (const hook of hooks) {
    try {
      await hook();
    } catch (error) {
      failure ??= { error };
    }
  }

  if (failure) throw failure.error;
}
