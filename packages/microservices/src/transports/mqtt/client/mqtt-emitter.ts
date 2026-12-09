import { EventEmitter } from 'node:events';
import type { IncomingPacket } from './mqtt-packets';

/**
 * Runs a user callback (or listener) so that its error doesn't break the client: thrown
 * again in a microtask, surfaced as uncaught, while the client goes on with what it was
 * doing (the rest of a chunk read, a close, a reconnect).
 */
export function callSafely(fn: () => void): void {
  try {
    fn();
  } catch (error) {
    queueMicrotask(() => {
      throw error;
    });
  }
}

/**
 * The client's EventEmitter: `error` goes to its listeners only, and a `message` listener's
 * error doesn't stop the reads.
 */
export class MqttEmitter extends EventEmitter {
  override off(event: string | symbol, listener: (...args: never[]) => void): this {
    return super.off(event, listener as (...args: unknown[]) => void);
  }

  protected deliver(packet: Extract<IncomingPacket, { cmd: 'publish' }>): void {
    // A listener's error is not the protocol's: surfaced, without stopping the reads.
    this.emitSafely('message', packet.topic, packet.payload, packet);
  }

  /** emit(), its listeners' errors surfaced apart (see callSafely). */
  protected emitSafely(event: string, ...args: unknown[]): void {
    callSafely(() => void this.emit(event, ...args));
  }

  /** `error` to its listeners; none is fine (unlike a plain EventEmitter, it doesn't throw). */
  protected emitError(error: Error): void {
    if (this.listenerCount('error') > 0) this.emitSafely('error', error);
  }
}
