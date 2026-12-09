import type { SerializedError } from '../workflows.types';

interface InstanceEvent {
  readonly id: string;
  readonly workflow: string;
}

/**
 * What the engine reports: to `onEvent`, `WorkflowEvents.on()`, and (when EventsModule is
 * registered) `@bunavel/events` as `workflows.<type>`. Metrics and logs hang off these.
 */
export type WorkflowEvent =
  | (InstanceEvent & { readonly type: 'workflow.started'; readonly execution: number })
  | (InstanceEvent & { readonly type: 'workflow.completed'; readonly durationMs: number })
  | (InstanceEvent & { readonly type: 'workflow.failed'; readonly error: SerializedError })
  | (InstanceEvent & { readonly type: 'workflow.cancelled'; readonly reason: string | undefined })
  | (InstanceEvent & {
      readonly type: 'workflow.compensation-failed';
      readonly error: SerializedError;
    })
  | (InstanceEvent & { readonly type: 'workflow.suspended'; readonly wakeAt: number | undefined })
  | (InstanceEvent & {
      readonly type: 'step.completed';
      readonly step: string;
      readonly attempt: number;
      readonly durationMs: number;
    })
  | (InstanceEvent & {
      readonly type: 'step.retry-scheduled';
      readonly step: string;
      readonly attempt: number;
      readonly delayMs: number;
      readonly error: SerializedError;
    })
  | (InstanceEvent & {
      readonly type: 'step.failed';
      readonly step: string;
      readonly attempt: number;
      readonly error: SerializedError;
    })
  | (InstanceEvent & { readonly type: 'custom-status'; readonly value: unknown })
  | (InstanceEvent & { readonly type: 'lease-lost' })
  | (InstanceEvent & { readonly type: 'workflow-retried' })
  | (InstanceEvent & { readonly type: 'workflow-deleted' })
  | {
      readonly type: 'schedule-fired';
      readonly scheduleId: string;
      readonly instanceId: string;
      readonly at: number;
    }
  | {
      readonly type: 'schedule-skipped';
      readonly scheduleId: string;
      readonly at: number;
      readonly reason: 'missed' | 'overlap' | 'buffered';
    };

export type WorkflowEventType = WorkflowEvent['type'];

/**
 * Hooks for tracing: each wraps the work it names and must call `run()` once and return its
 * result. Kept small on purpose; a tracer plugs a span around each.
 */
export interface WorkflowInstrumentation {
  execution?<T>(
    info: { id: string; workflow: string; version: number; execution: number },
    run: () => Promise<T>,
  ): Promise<T>;
  step?<T>(
    info: { id: string; workflow: string; step: string; attempt: number },
    run: () => Promise<T>,
  ): Promise<T>;
}
