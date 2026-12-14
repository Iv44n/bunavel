import { Injectable } from 'bunavel';
import type { Notification } from './interfaces/notification.interface';

type Listener = (notification: Notification) => void;

/** In-memory fan-out: every subscriber gets every published notification. */
@Injectable()
export class NotificationsHub {
  private readonly listeners = new Set<Listener>();
  private lastId = 0;

  get subscriberCount(): number {
    return this.listeners.size;
  }

  publish(topic: string, message: string): Notification {
    const notification = { id: ++this.lastId, topic, message, at: new Date().toISOString() };

    for (const listener of this.listeners) listener(notification);

    return notification;
  }

  /** Yields notifications until `signal` aborts; the `finally` unsubscribes on any exit. */
  async *subscribe(signal: AbortSignal): AsyncGenerator<Notification> {
    const queue: Notification[] = [];
    let wake: (() => void) | undefined;
    const onAbort = () => wake?.();

    const listener: Listener = (notification) => {
      queue.push(notification);
      wake?.();
    };

    this.listeners.add(listener);
    signal.addEventListener('abort', onAbort);

    try {
      while (!signal.aborted) {
        const next = queue.shift();

        if (next) {
          yield next;
          continue;
        }

        await new Promise<void>((resolve) => (wake = resolve));
        wake = undefined;
      }
    } finally {
      this.listeners.delete(listener);
      signal.removeEventListener('abort', onAbort);
    }
  }
}
