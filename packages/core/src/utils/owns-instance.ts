import type { Provider } from '../interfaces/provider.interface';

/** Aliases and values are owned (and cleaned up) by whoever made them, not this record. */
export function ownsInstance(p: Provider): boolean {
  return typeof p === 'function' || !('useExisting' in p || 'useValue' in p);
}
