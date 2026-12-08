/** What a SagaRunner needs from the EventBus. */
export interface SagaHooks {
  /** Dispatch a command the saga produced (errors are the hook's to report). */
  dispatch(command: object): void;
  /** Report a failure of the saga's stream. */
  failed(error: unknown): void;
  /** The saga is done for good (finished, or stopped after a failure): forget it. */
  ended(): void;
  /** Its queue reached the warning size while it reads. */
  highWater(size: number): void;
  /** It isn't reading and already holds `held` events: an event was dropped (once). */
  dropped(held: number): void;
}
