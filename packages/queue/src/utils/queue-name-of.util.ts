import type { QueueRef } from '../queue.types';

export function queueNameOf(ref: QueueRef): string {
  return typeof ref === 'string' ? ref : ref.name;
}
