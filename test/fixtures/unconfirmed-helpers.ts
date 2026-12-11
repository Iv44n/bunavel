import { tcpProxy } from './tcp-proxy';

export const FLOOD = 200_000;
export const KIB = 'x'.repeat(1024);

/**
 * A proxy to `url`'s host and port, stopped by `opened`'s cleanup. Its `url()` keeps `url`'s
 * credentials, path and query, so a broker that needs a login still accepts the proxied connection.
 */
export async function proxyTo(url: string, opened: Array<{ close(): Promise<void> }>) {
  const target = new URL(url);
  const proxy = await tcpProxy(target.hostname, Number(target.port));

  opened.push({ close: async () => proxy.stop() });

  return Object.assign(proxy, {
    url(scheme: string) {
      const via = new URL(url);

      via.hostname = '127.0.0.1';
      via.port = String(proxy.port);

      return `${scheme}:${via.href.slice(via.protocol.length)}`;
    },
  });
}

/** Whether `p` settled by the time the event loop has run `ms` more. */
export async function settledWithin(p: Promise<unknown>, ms: number): Promise<boolean> {
  let done = false;

  p.then(
    () => (done = true),
    () => (done = true),
  );
  await Bun.sleep(ms);

  return done;
}

/** Peak RSS growth (MiB) while `run` goes, sampled every 20ms and at the end. */
export async function rssGrowth(run: () => Promise<void>): Promise<number> {
  Bun.gc(true);
  const base = process.memoryUsage.rss();
  let peak = base;
  const timer = setInterval(() => (peak = Math.max(peak, process.memoryUsage.rss())), 20);

  try {
    await run();
  } finally {
    clearInterval(timer);
  }

  peak = Math.max(peak, process.memoryUsage.rss());

  return (peak - base) / 2 ** 20;
}
