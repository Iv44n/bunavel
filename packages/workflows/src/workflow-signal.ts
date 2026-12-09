import { checkId } from './utils/identifiers';

/**
 * A typed signal: `new WorkflowSignal<{ approved: boolean }>('approval')`. Pass it to
 * `ctx.waitForSignal()` and `client.signal()` so the payload type flows through; a plain
 * string name works too.
 */
export class WorkflowSignal<T = unknown> {
  declare readonly _payload?: T;

  constructor(readonly name: string) {
    checkId(name, 'WorkflowSignal name');
  }
}

/** A signal's name, from a WorkflowSignal or a string. */
export function signalName(signal: WorkflowSignal<unknown> | string, what: string): string {
  return checkId(signal instanceof WorkflowSignal ? signal.name : signal, what);
}
