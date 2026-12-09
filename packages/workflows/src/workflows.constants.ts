import { InjectionToken } from '@bunavel/core';
import type { ResolvedWorkflowsOptions } from './interfaces/resolved-options.interface';
import type { WorkflowLogger } from './interfaces/workflow-logger.interface';
import type { WorkflowStatus } from './workflows.types';

export const WORKFLOWS_OPTIONS = new InjectionToken<ResolvedWorkflowsOptions>('WORKFLOWS_OPTIONS');

/** Class metadata key of `@Workflow`. */
export const WORKFLOW_META = Symbol.for('bunavel:workflows:workflow');

/** The statuses an instance never leaves (except through `retry()`). */
export const FINAL_STATUSES: readonly WorkflowStatus[] = [
  'completed',
  'failed',
  'cancelled',
  'compensation_failed',
];

/** setTimeout's limit; longer delays would fire at once. */
export const MAX_TIMER_MS = 2 ** 31 - 1;

/** Longest instance id, workflow name, signal name, key and schedule id the schema stores. */
export const MAX_ID_LENGTH = 191;
/** Longest step, sleep and wait name. */
export const MAX_STEP_NAME_LENGTH = 512;
/** Longest schedule id (an occurrence id appends `@<ISO time>`). */
export const MAX_SCHEDULE_ID_LENGTH = 160;
/** Largest `setStatus()` value, as JSON. */
export const MAX_CUSTOM_STATUS_BYTES = 16 * 1024;
/** Highest priority value (lowest runs first). */
export const MAX_PRIORITY = 2_097_151;

export const defaultLogger: WorkflowLogger = {
  debug: (m) => console.debug(`[bunavel:workflows] ${m}`),
  warn: (m, e) =>
    e === undefined
      ? console.warn(`[bunavel:workflows] ${m}`)
      : console.warn(`[bunavel:workflows] ${m}`, e),
  error: (m, e) => console.error(`[bunavel:workflows] ${m}`, e),
};

export function isFinal(status: WorkflowStatus): boolean {
  return FINAL_STATUSES.includes(status);
}
