import { Injectable } from 'bunavel';

/**
 * Lets long-lived work (an open event stream) end when the session that started it is signed
 * out. Kept in this process: with several instances, a sign-out ends the streams on the
 * instance that handled it, and the others' end at their next reconnect.
 */
@Injectable()
export class SessionSignals {
  private readonly bySession = new Map<string, Set<AbortController>>();

  /** A signal that aborts when `signal` does, or when the session is signed out. */
  watch(sessionHash: string, signal: AbortSignal): AbortSignal {
    const controller = new AbortController();
    const controllers = this.bySession.get(sessionHash) ?? new Set();

    const forget = () => {
      controllers.delete(controller);

      if (controllers.size === 0) this.bySession.delete(sessionHash);
    };

    controllers.add(controller);
    this.bySession.set(sessionHash, controllers);
    signal.addEventListener('abort', () => controller.abort(), { once: true });
    controller.signal.addEventListener('abort', forget, { once: true });

    if (signal.aborted) controller.abort();

    return controller.signal;
  }

  revoke(sessionHash: string): void {
    for (const controller of this.bySession.get(sessionHash) ?? []) controller.abort();
  }
}
