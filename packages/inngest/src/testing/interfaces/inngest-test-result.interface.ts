import type { InngestTestEngine } from '@inngest/test';
import type { InngestStepCall } from './inngest-step-call.interface';

export interface InngestTestResult<T = unknown> {
  /** What the handler returned; undefined if it failed. */
  result: T | undefined;
  /**
   * Why the run failed: the error the handler threw, or the one a step threw (serialized
   * like Inngest does: `{ name, message, stack }`). Undefined if it succeeded.
   */
  error: unknown;
  /** Every step tool call of the final execution, in order. */
  calls: InngestStepCall[];
  /** The handler's context from the final execution; `ctx.step.*` are spies. */
  ctx: InngestTestEngine.MockContext;
  /** Each step's outcome by id, as promises (`await expect(state['charge']).resolves...`). */
  state: InngestTestEngine.MockState;
}
