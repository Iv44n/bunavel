import { inject, ModuleRef, type Token } from '@bunavel/core';
import type { WorkflowEvent } from './interfaces/events.interface';
import { WORKFLOWS_OPTIONS } from './workflows.constants';

interface EventEmitterLike {
  emit(event: string, payload?: unknown): boolean;
}

/**
 * Where engine events go: `onEvent`, listeners added with `on()`, and `@bunavel/events`'
 * EventEmitter as `workflows.<type>` when EventsModule is registered. A listener's error is
 * logged, never thrown into the engine.
 */
export class WorkflowEvents {
  private readonly options = inject(WORKFLOWS_OPTIONS);
  private readonly moduleRef = inject(ModuleRef);
  private readonly listeners = new Set<(event: WorkflowEvent) => void>();
  private emitter: EventEmitterLike | undefined;

  async onApplicationBootstrap(): Promise<void> {
    let token: Token<EventEmitterLike> | undefined;

    try {
      // @ts-ignore optional peer, may not be installed
      token = (await import('@bunavel/events')).EventEmitter as Token<EventEmitterLike>;
    } catch {
      return;
    }

    for (const mod of this.moduleRef.container.modules)
      if (mod.records.has(token)) {
        this.emitter = mod.get(token, { optional: true });
        break;
      }
  }

  /** Listen to every event; returns the unsubscribe function. */
  on(listener: (event: WorkflowEvent) => void): () => void {
    this.listeners.add(listener);

    return () => this.listeners.delete(listener);
  }

  emit(event: WorkflowEvent): void {
    const call = (fn: () => unknown) => {
      try {
        fn();
      } catch (error) {
        this.options.logger.warn(`a workflow event listener threw on ${event.type}`, error);
      }
    };

    if (this.options.onEvent) call(() => this.options.onEvent!(event));

    for (const listener of this.listeners) call(() => listener(event));

    if (this.emitter) call(() => this.emitter!.emit(`workflows.${event.type}`, event));
  }
}
