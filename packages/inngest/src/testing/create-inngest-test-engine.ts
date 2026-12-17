import type { Context } from 'inngest';
import { InngestRegistry } from '../inngest.registry';
import { FAILED, unwrap, type Failed } from './failed-step';
import type { InngestStepCall } from './interfaces/inngest-step-call.interface';
import type { InngestTestApp } from './interfaces/inngest-test-app.interface';
import type { InngestTestOptions } from './interfaces/inngest-test-options.interface';
import { recorders, type Recorder } from './recorder';
import { standIn, type StepTools } from './stand-in';
import { fetchStepId, stepId, stepIndexer } from './step-ids';
import { InngestTestEngine, mockCtx } from './utils/peers';

/**
 * An `@inngest/test` engine for a function the app serves, by id: the real handler bound to
 * its provider instance, so injected services (or the fakes a testing module put in their
 * place) are what it calls. The app doesn't need to be bootstrapped, and nothing reaches
 * Inngest.
 *
 * Unlike a bare engine, step tools that would suspend the run don't hang: an unmocked
 * `step.sleep`/`sleepUntil` returns at once, an unmocked `step.sendEvent`/`sendSignal` sends
 * nothing, and an unmocked `step.waitForEvent`, `step.waitForSignal`, `step.invoke`,
 * `step.fetch` or `step.ai.infer` fails the run with an error naming the step to mock.
 * `executeStep(id)` is for steps that run; a mocked step never "runs".
 */
export function createInngestTestEngine(
  app: InngestTestApp,
  id: string,
  options: InngestTestOptions = {},
): InngestTestEngine {
  const registry = app.get(InngestRegistry);

  registry.collect();
  const fn = registry.get(id);

  if (!fn)
    throw new Error(
      `No Inngest function "${id}" (registered: ${
        registry
          .list()
          .map((f) => f.opts.id)
          .join(', ') || 'none'
      })`,
    );

  const { events, steps = {}, attempt } = options;

  if (attempt !== undefined && (!Number.isInteger(attempt) || attempt < 0))
    throw new TypeError(`attempt must be an integer >= 0, got ${String(attempt)}`);

  const recorder: Recorder = { byCtx: new WeakMap(), last: [] };
  const engine = new InngestTestEngine({
    function: fn,
    events,
    steps: Object.entries(steps).map(([key, handler]) => ({
      id: key,
      // @inngest/test 1.0.0 hands a throwing mock's error to SDK v4 in a way the SDK reads as
      // `undefined` data, so the step would quietly succeed. Carry the error as a value and
      // rethrow it from the step below, as the StepError a step that ran out of retries throws.
      handler: async () => {
        try {
          return await handler();
        } catch (error) {
          return { [FAILED]: error } satisfies Failed;
        }
      },
    })),
    transformCtx: (raw: Context.Any) => {
      const calls: InngestStepCall[] = [];
      const indexed = stepIndexer();
      const tools = raw.step as unknown as StepTools;

      const wrap =
        (tool: string, original: (...args: unknown[]) => unknown, self: unknown) =>
        (...args: unknown[]) => {
          // step.fetch(url, init) is a step named after the URL's host.
          const base = tool === 'fetch' ? fetchStepId(args[0]) : stepId(args[0]);

          if (base === undefined) return original.apply(self, args);

          const sid = indexed(base);

          calls.push({ tool, id: sid, args: tool === 'fetch' ? args : args.slice(1) });
          const result =
            standIn(tool, sid, tool === 'fetch' ? [base, ...args] : args, tools) ??
            original.apply(self, args);

          // A mock that threw comes back as a value: rethrow it, whatever the step's id.
          return Promise.resolve(result).then((v) => unwrap(sid, v));
        };

      const step: Record<string, unknown> = { ...tools };

      for (const [tool, value] of Object.entries(tools)) {
        // `~inbox*` and the like are the SDK's internals, not step tools.
        if (typeof value === 'function' && !tool.startsWith('~'))
          step[tool] = wrap(tool, value as (...args: unknown[]) => unknown, tools);
      }

      const ai = tools.ai as Record<string, unknown> | undefined;

      if (ai && typeof ai === 'object') {
        const wrapped: Record<string, unknown> = { ...ai };

        for (const name of ['infer', 'wrap']) {
          if (typeof ai[name] === 'function')
            wrapped[name] = wrap(`ai.${name}`, ai[name] as (...args: unknown[]) => unknown, ai);
        }

        step.ai = wrapped;
      }

      const ctx = mockCtx({
        ...raw,
        ...(attempt === undefined ? {} : { attempt }),
        step: step as unknown as Context.Any['step'],
      });

      recorder.byCtx.set(ctx, calls);
      recorder.last = calls;

      return ctx;
    },
  });

  recorders.set(engine, recorder);

  return engine;
}
