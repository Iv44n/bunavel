import { Injectable } from 'bunavel';
import type { ProjectEvent, ProjectEventType } from './interfaces/project-event.interface';

/** Events a slow subscriber may fall behind by before the oldest are dropped. */
const MAX_QUEUED = 1000;

type Listener = (event: ProjectEvent) => void;

/**
 * An in-process publish/subscribe per project. Services publish what changed; each open
 * Server-Sent Events stream subscribes to its project.
 */
@Injectable()
export class ProjectEvents {
  private readonly listeners = new Map<number, Set<Listener>>();
  private nextId = 1;

  publish(projectId: number, type: ProjectEventType, data: unknown): ProjectEvent {
    const event = { id: this.nextId++, type, projectId, data };

    for (const listener of this.listeners.get(projectId) ?? []) listener(event);

    return event;
  }

  /** The project's events from now on, until `signal` aborts (the client went away). */
  async *subscribe(projectId: number, signal: AbortSignal): AsyncGenerator<ProjectEvent> {
    const queue: ProjectEvent[] = [];
    let wake: (() => void) | undefined;

    const listener: Listener = (event) => {
      if (queue.push(event) > MAX_QUEUED) queue.shift();

      wake?.();
    };

    const onAbort = () => wake?.();
    const set = this.listeners.get(projectId) ?? new Set();

    set.add(listener);
    this.listeners.set(projectId, set);
    signal.addEventListener('abort', onAbort);

    try {
      while (!signal.aborted) {
        if (queue.length === 0) await new Promise<void>((resolve) => (wake = resolve));

        wake = undefined;

        while (queue.length > 0 && !signal.aborted) yield queue.shift()!;
      }
    } finally {
      signal.removeEventListener('abort', onAbort);
      set.delete(listener);

      if (set.size === 0) this.listeners.delete(projectId);
    }
  }

  subscriberCount(projectId: number): number {
    return this.listeners.get(projectId)?.size ?? 0;
  }
}
