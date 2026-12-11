import type { InngestTestEngine } from '@inngest/test';
import { InngestRegistry } from '../inngest.registry';
import { createInngestTestEngine } from './create-inngest-test-engine';
import type { InngestTestApp } from './interfaces/inngest-test-app.interface';
import type { InngestTestOptions } from './interfaces/inngest-test-options.interface';
import type { InngestTestResult } from './interfaces/inngest-test-result.interface';
import { quietStepErrors } from './quiet-step-errors';
import { recorders } from './recorder';
import { stateById } from './state-by-id';

/**
 * Run a function the app serves to completion without Inngest: steps run in-process
 * (memoized across the re-executions like Inngest does), mocks replace the steps you name,
 * and you get the result or error plus every step call.
 *
 * ```ts
 * const app = await Test.createTestingModule(AppModule)
 *   .overrideProvider(Payments).useValue(fakePayments)
 *   .compile();
 * const run = await testInngestFunction(app, 'process-order', {
 *   events: [orderPlaced.create({ orderId: 'o_1' })],
 *   steps: { 'wait-for-approval': () => ({ name: 'shop/order.approved', data: { by: 'ada' } }) },
 * });
 * expect(run.result).toEqual({ charged: true });
 * expect(run.calls.map((c) => c.id)).toEqual(['charge', 'wait-a-day', 'wait-for-approval']);
 * ```
 *
 * Retries aren't run: a step or handler that throws ends the run with `error` (Inngest
 * would retry it). Use `attempt` to test code that depends on the attempt number.
 */
export async function testInngestFunction<T = unknown>(
  app: InngestTestApp,
  id: string,
  options: InngestTestOptions = {},
): Promise<InngestTestResult<T>> {
  const engine = createInngestTestEngine(app, id, options);
  const restore = quietStepErrors(app.get(InngestRegistry).get(id));
  let out: Awaited<ReturnType<InngestTestEngine['execute']>>;

  try {
    out = await engine.execute();
  } finally {
    restore();
  }

  const recorder = recorders.get(engine)!;
  const calls = recorder.byCtx.get(out.ctx) ?? recorder.last;

  return {
    result: out.result as T | undefined,
    error: out.error,
    calls,
    ctx: out.ctx,
    state: stateById(out.state, calls),
  };
}
