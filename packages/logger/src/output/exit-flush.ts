const sinks = new Set<{ flushSync(exiting?: boolean): void }>();
let installed = false;

/**
 * Flushes `sink` synchronously when the process exits (process.exit() included, where no
 * async work runs any more). One 'exit' listener for every sink. Returns the unregister.
 */
export function flushOnExit(sink: { flushSync(exiting?: boolean): void }): () => void {
  sinks.add(sink);

  if (!installed) {
    installed = true;
    process.on('exit', () => {
      for (const s of sinks) {
        try {
          s.flushSync(true);
        } catch {}
      }
    });
  }

  return () => sinks.delete(sink);
}
