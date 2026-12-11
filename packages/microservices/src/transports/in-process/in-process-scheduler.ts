import { DEFAULT_HIGH_WATER_MARK } from '../../microservices.constants';

/**
 * Packets delivered on microtasks before the next one waits for the event loop to turn.
 * Replies are handed over synchronously, so a caller that awaits one request after another
 * would otherwise never leave the microtask queue: no timer, abort or socket would ever run
 * (over TCP each round trip goes through I/O). One budget for the whole process, not per
 * connection, so a ping-pong across two buses can't dodge it.
 */
const TURN_BUDGET = 1024;
/** Payload characters (requests and replies) handed over before the event loop must turn. */
const TURN_BYTES = DEFAULT_HIGH_WATER_MARK;

let sinceTurn = 0;
let bytesSinceTurn = 0;
/** Deliveries waiting for the event loop, in order. */
const deferred: Array<() => void> = [];
/** Resolves once the deliveries waiting now were made. */
let delivered: PromiseWithResolvers<void> | undefined;

function flush(): void {
  sinceTurn = 0;
  bytesSinceTurn = 0;
  const batch = delivered;

  delivered = undefined;

  // Sends made while flushing go on microtasks, which run after this loop: order holds.
  for (const deliver of deferred.splice(0)) {
    try {
      deliver();
    } catch (error) {
      // Still uncaught, but the rest are delivered and their senders released.
      queueMicrotask(() => {
        throw error;
      });
    }
  }

  batch?.resolve();
}

/**
 * Count `size` payload characters against the budget. Large payloads spend it sooner, so a
 * caller that awaits one big reply after another still lets timers and I/O run.
 */
export function charge(size: number): void {
  bytesSinceTurn += size;
}

/**
 * Run `deliver` on a microtask, or after the event loop turns once the budget (packets or
 * payload size) is spent. Returns a promise when the delivery waits for the event loop: it
 * resolves once that delivery was made. A sender that waits on it (emit()) is held back
 * while deliveries pile up, as a TCP sender waits for its socket, instead of queueing
 * without bound while the event loop never gets to turn.
 */
export function schedule(deliver: () => void, size = 0): Promise<void> | undefined {
  bytesSinceTurn += size;

  // Behind anything already deferred, so packets keep their order.
  if (deferred.length > 0 || ++sinceTurn > TURN_BUDGET || bytesSinceTurn > TURN_BYTES) {
    deferred.push(deliver);

    if (deferred.length === 1) setImmediate(flush);

    return (delivered ??= Promise.withResolvers<void>()).promise;
  }

  queueMicrotask(deliver);

  return undefined;
}
