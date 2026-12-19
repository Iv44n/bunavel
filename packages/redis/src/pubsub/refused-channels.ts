/**
 * Bun's own signal that the server refused a channel it subscribed again after a reconnect
 * (Bun 1.5.0): a process warning, `Redis refused to subscribe to "<channel>" again: "<reply>"`.
 * Nothing else names the channel, so RedisPubSub watches for it while it restores.
 */
const REFUSED = /^Redis refused to subscribe to "(.*)" again: "?(.*?)"?$/s;

type Watcher = (channel: string, reason: string) => void;

const watchers = new Set<Watcher>();

function onWarning(warning: Error): void {
  const match = REFUSED.exec(warning.message);

  if (!match) return;

  for (const watch of watchers) watch(match[1]!, match[2]!);
}

/** Calls `watch` for each channel refused on a reconnect, until the returned function is called. */
export function watchRefusals(watch: Watcher): () => void {
  if (watchers.size === 0) process.on('warning', onWarning);

  watchers.add(watch);

  return () => {
    if (watchers.delete(watch) && watchers.size === 0) process.off('warning', onWarning);
  };
}
