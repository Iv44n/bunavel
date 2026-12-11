import type { NewInstance } from '../interfaces/records.interface';
import type { WorkflowRef } from '../interfaces/workflow-context.interface';
import { checkPriority } from '../schedule/schedule-spec';
import { checkId, checkKey } from '../utils/identifiers';
import { hashText, toJson } from '../utils/json';
import { toCount, toMs } from '../utils/to-ms';
import type { WorkflowRegistry } from '../workflow.registry';
import type { Duration, ParentClosePolicy } from '../workflows.types';

/** @internal Everything a new instance can be given (start options, child options, schedules). */
export interface BuildOptions {
  id?: string;
  priority?: number;
  concurrencyKey?: string;
  rateLimitKey?: string;
  timeout?: Duration | false;
  version?: number;
  parentId?: string;
  parentClose?: ParentClosePolicy;
  scheduleId?: string;
  occurrenceAt?: number;
}

const POLICIES: ParentClosePolicy[] = ['cancel', 'terminate', 'abandon'];

/**
 * @internal The row of a new instance. A workflow given by name need not be registered in this
 * process (an API-only one): then its version is `version` (default 1) and its keys come only
 * from the options.
 */
export function buildInstance(
  registry: WorkflowRegistry,
  ref: WorkflowRef,
  input: unknown,
  o: BuildOptions,
  now: number,
): NewInstance {
  const version = o.version === undefined ? undefined : toCount(o.version, 'version', 1);
  const { name, def } = registry.resolve(ref, version);
  const json = toJson(input, `workflow "${name}" input`);

  const key = (
    option: string | undefined,
    fn: ((input: any) => string) | undefined,
    what: string,
  ) => {
    if (option !== undefined) return checkKey(option, what);

    return fn ? checkKey(fn(input), `${what} (from the workflow's key function)`) : null;
  };

  let timeoutMs: number | null;

  if (o.timeout === false) timeoutMs = null;
  else if (o.timeout !== undefined) timeoutMs = toMs(o.timeout, 'timeout');
  else timeoutMs = def?.timeoutMs ?? null;

  if (o.parentClose !== undefined && !POLICIES.includes(o.parentClose))
    throw new TypeError(
      `parentClose must be cancel, terminate or abandon, got ${String(o.parentClose)}`,
    );

  return {
    id: o.id === undefined ? Bun.randomUUIDv7() : checkId(o.id, 'workflow instance id'),
    name,
    version: def?.version ?? version ?? 1,
    input: json,
    inputHash: hashText(json),
    parentId: o.parentId ?? null,
    parentClose: o.parentId === undefined ? null : (o.parentClose ?? 'cancel'),
    priority: checkPriority(o.priority, 'priority') ?? def?.priority ?? null,
    concurrencyKey: key(o.concurrencyKey, def?.concurrency?.key, 'concurrencyKey'),
    rateLimitKey: key(o.rateLimitKey, def?.rateLimit?.key, 'rateLimitKey'),
    scheduleId: o.scheduleId ?? null,
    occurrenceAt: o.occurrenceAt ?? null,
    timeoutMs,
    deadlineAt: timeoutMs === null ? null : now + timeoutMs,
    availableAt: now,
    createdAt: now,
  };
}
