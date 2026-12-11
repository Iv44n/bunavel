import type { Key } from '../events.types';

export function normalize(event: Key | readonly Key[]): Key[] {
  const list = typeof event === 'string' || typeof event === 'symbol' ? [event] : [...event];

  if (list.length === 0) throw new TypeError('EventEmitter: at least one event name is required');

  for (const e of list) {
    if (typeof e === 'symbol') continue;

    if (typeof e !== 'string' || e === '')
      throw new TypeError(
        `EventEmitter: event name must be a non-empty string or a symbol, got ${String(e)}`,
      );
  }

  return [...new Set(list)];
}
