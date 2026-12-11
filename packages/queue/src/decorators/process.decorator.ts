import type { Job } from 'bullmq';
import type { ProcessDef } from '../interfaces/decorator-metadata.interface';
import { PROCESS } from '../queue.constants';
import { addDef } from '../utils/add-def.util';

// Method syntax makes the parameter bivariant, so a handler can narrow it (`JobOf<...>`).
interface ProcessMethodShape<This> {
  method(this: This, job: Job, token?: string, signal?: AbortSignal): unknown;
}
type ProcessMethod<This> = ProcessMethodShape<This>['method'];

/** Handle jobs with this name in a `@Processor` class. The method gets `(job, token, signal)`. */
export function Process(name: string) {
  if (typeof name !== 'string' || name === '')
    throw new TypeError(`@Process: job name must be a non-empty string, got ${String(name)}`);

  return <This>(_value: ProcessMethod<This>, ctx: ClassMethodDecoratorContext<This>) => {
    addDef<ProcessDef>('@Process', ctx, PROCESS, { key: ctx.name, owner: ctx.metadata, name });
  };
}
