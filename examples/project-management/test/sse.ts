/** One parsed Server-Sent Event. */
export interface SseEvent {
  event: string;
  id: string;
  data: unknown;
}

/**
 * Opens an SSE stream over a real connection (the way a browser's EventSource would) and
 * collects its events. `close()` disconnects.
 */
export async function openStream(url: URL, token: string) {
  const abort = new AbortController();
  const res = await fetch(url, {
    headers: { authorization: `Bearer ${token}`, accept: 'text/event-stream' },
    signal: abort.signal,
  });
  const events: SseEvent[] = [];
  const waiters: Array<() => void> = [];
  let ended: Promise<boolean> = Promise.resolve(false);

  if (res.ok && res.body) {
    // Resolves true when the server ends the stream, false when close() aborted it.
    ended = (async () => {
      const decoder = new TextDecoder();
      let buffer = '';

      try {
        for await (const chunk of res.body!) {
          buffer += decoder.decode(chunk, { stream: true });

          let end: number;

          while ((end = buffer.indexOf('\n\n')) !== -1) {
            const block = buffer.slice(0, end);

            buffer = buffer.slice(end + 2);

            const fields = Object.fromEntries(
              block
                .split('\n')
                .filter((line) => line && !line.startsWith(':'))
                .map((line) => [
                  line.slice(0, line.indexOf(':')),
                  line.slice(line.indexOf(':') + 2),
                ]),
            );

            if (fields.event) {
              events.push({
                event: fields.event,
                id: fields.id ?? '',
                data: JSON.parse(fields.data ?? 'null'),
              });
              waiters.splice(0).forEach((wake) => wake());
            }
          }
        }
      } catch {
        return false; // aborted by close()
      }

      return true;
    })();
  }

  return {
    res,
    events,
    ended,
    /** Resolves with the first event of this type, waiting for it if needed. */
    async next(type: string): Promise<SseEvent> {
      for (;;) {
        const found = events.find((e) => e.event === type);

        if (found) return found;

        await new Promise<void>((resolve) => waiters.push(resolve));
      }
    },
    close: () => abort.abort(),
  };
}
