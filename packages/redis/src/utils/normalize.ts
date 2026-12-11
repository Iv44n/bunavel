export function normalize(channel: string | readonly string[]): string[] {
  const list = typeof channel === 'string' ? [channel] : [...channel];

  if (list.length === 0) throw new TypeError('RedisPubSub: at least one channel is required');

  for (const c of list) {
    if (typeof c !== 'string' || c === '')
      throw new TypeError(`RedisPubSub: channel must be a non-empty string, got ${String(c)}`);
  }

  return [...new Set(list)];
}
