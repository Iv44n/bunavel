/**
 * Where the engine reads the time: timers, leases, schedules and `ctx.now()`. The default is
 * the system clock; tests use `ManualWorkflowClock`. Workers on several hosts compare times,
 * so keep their clocks in sync (NTP); a skew well under the lease duration is harmless.
 */
export interface WorkflowClock {
  now(): number;
  /** Called with a listener the worker wakes on when time jumps (a manual clock's advance). */
  onAdvance?(listener: () => void): () => void;
}
