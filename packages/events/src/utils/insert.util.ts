import type { Entry } from '../interfaces/listener-entry.interface';

export function insert(list: readonly Entry[], entry: Entry): readonly Entry[] {
  // Appended entries have the highest order, prepended ones the lowest.
  return entry.order < 0 ? [entry, ...list] : [...list, entry];
}
