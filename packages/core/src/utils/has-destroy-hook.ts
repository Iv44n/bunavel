import type { OnRequestDestroy } from '../interfaces/on-request-destroy.interface';

export function hasDestroyHook(instance: unknown): instance is OnRequestDestroy {
  return (
    typeof instance === 'object' &&
    instance !== null &&
    typeof (instance as { onRequestDestroy?: unknown }).onRequestDestroy === 'function'
  );
}
