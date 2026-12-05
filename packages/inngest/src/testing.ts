import type { Token } from '@bunavel/core';
import { InngestTestEngine, mockCtx } from '@inngest/test';
import { StepError, serializeError, type Context, type EventPayload } from 'inngest';
import { InngestRegistry } from './inngest.module';

/** Anything that resolves providers: the app from `Bunavel.create()` or `Test...compile()`. */
export interface InngestTestApp {
  get<T>(token: Token<T>): T;
}

/** A step mock: what the step returns (or throws). Async is fine. */
export type InngestStepMock = () => unknown;

export interface InngestTestOptions {
  /**
   * The triggering event(s): `{ name, data }` objects or `eventType().create()` results. More
   * than one is a batch. Default: an `inngest/function.invoked` event with empty data.
   */
  events?: [EventPayload, ...EventPayload[]];
  /**
   * Mocks by step id. A mocked step doesn't run: the function gets the mock's return value
   * (or its error) as if Inngest had memoized it. Works for every step tool: `step.run`,
   * `step.sleep` (return nothing), `step.waitForEvent` (an event, or `null` for a timeout),
   * `step.invoke` (the invoked function's result), `step.sendEvent`, `step.ai.infer`,
   * `step.fetch` (key `'step.fetch: <host>'`, return a `Response`)... A mock that throws
   * fails the step as if it ran out of retries: the handler gets a `StepError`. Mocked
   * values aren't JSON round-tripped or checked against an event's schema.
   *
   * A step id used more than once in a run is numbered by the SDK: the first `'work'` is
   * `'work'`, the next ones `'work:1'`, `'work:2'`... A key mocks exactly one of them, so a
   * loop mocks each pass by its numbered id.
   */
  steps?: Record<string, InngestStepMock>;
  /** `ctx.attempt` the handler sees (0-based). Default 0. Retries themselves aren't run. */
  attempt?: number;
}

/** One step tool call, as the handler made it, in order. */
export interface InngestStepCall {
  /** `run`, `sleep`, `sleepUntil`, `waitForEvent`, `invoke`, `sendEvent`, `ai.infer`, `fetch`... */
  tool: string;
  /**
   * The step id as Inngest memoizes it: numbered when repeated (`'work:1'`), and
   * `'step.fetch: <host>'` for `step.fetch()`. The key to mock it with.
   */
  id: string;
  /** Every argument after the id (all of them for `step.fetch(url, init)`). */
  args: unknown[];
}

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

/** Step tools that suspend the run or go through Inngest: they need a mock, or they would hang. */
const UNMOCKED: Record<string, string> = {
  waitForEvent: 'wait for Inngest',
  waitForSignal: 'wait for Inngest',
  invoke: 'wait for Inngest',
  fetch: "call Inngest's gateway",
  'ai.infer': "call Inngest's AI gateway",
};
const SLEEPING = new Set(['sleep', 'sleepUntil']);

type StepTools = Record<string, unknown> & {
  run: (id: unknown, fn: () => unknown) => Promise<unknown>;
};

function stepId(arg: unknown): string {
  if (typeof arg === 'string') return arg;
  if (typeof arg === 'object' && arg !== null && typeof (arg as { id?: unknown }).id === 'string')
    return (arg as { id: string }).id;
  return String(arg);
}

/** The SDK names a `step.fetch()` step `step.fetch: <host>`. Undefined for a bad URL. */
function fetchStepId(input: unknown): string | undefined {
  try {
    const url = input instanceof Request ? input.url : String(input);
    return `step.fetch: ${new URL(url).hostname}`;
  } catch {
    return undefined;
  }
}

/**
 * The SDK numbers repeated step ids within a run (`work`, `work:1`, `work:2`...; an id
 * already taken is skipped), and memoizes and reports steps under those. Same rules here,
 * per execution, so mocks, `calls` and `state` all use the numbered ids.
 */
function stepIndexer(): (base: string) => string {
  const taken = new Set<string>();
  const nextIndex = new Map<string, number>();
  return (base) => {
    if (!taken.has(base) && !nextIndex.has(base)) {
      taken.add(base);
      nextIndex.set(base, 1);
      return base;
    }
    let i = nextIndex.get(base) ?? 1;
    while (taken.has(`${base}:${i}`)) i++;
    nextIndex.set(base, i + 1);
    const id = `${base}:${i}`;
    taken.add(id);
    return id;
  };
}

type ClientLike = { options?: { logger?: unknown }; logger?: Record<string, unknown> };
const quieted = new WeakMap<object, { depth: number; error: unknown }>();

/**
 * The SDK logs every failed step ("Inngest step error", with a stack) through the client's
 * logger. In tests most failures are on purpose (an unmocked wait, a mock that throws), so
 * while `run` runs, drop that line from the SDK's default console logger. A logger the app
 * gave the client is left alone. Returns the restore function.
 */
function quietStepErrors(fn: unknown): () => void {
  const client = (fn as { client?: ClientLike }).client;
  const base = client?.logger;
  if (!client || client.options?.logger || !base || typeof base.error !== 'function')
    return () => {};
  let state = quieted.get(base);
  if (!state) {
    const hadOwn = Object.hasOwn(base, 'error');
    const error = base.error as (...args: unknown[]) => void;
    state = { depth: 0, error: hadOwn ? error : undefined };
    quieted.set(base, state);
    base.error = (...args: unknown[]) => {
      if (args[1] === 'Inngest step error') return;
      error.apply(base, args);
    };
  }
  state.depth++;
  const current = state;
  return () => {
    if (--current.depth > 0) return;
    quieted.delete(base);
    if (current.error === undefined) delete base.error;
    else base.error = current.error;
  };
}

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

interface Recorder {
  byCtx: WeakMap<object, InngestStepCall[]>;
  last: InngestStepCall[];
}
const recorders = new WeakMap<InngestTestEngine, Recorder>();

/**
 * Steps that would suspend the run (or reach Inngest) run as a `step.run()` under the same
 * id instead. A mock is memoized under that id, so when there is one it is what the step
 * returns and the fallback never runs. (Mocks can't go through the real tools here:
 * `@inngest/test` 1.0.0 memoizes a promise where SDK v4 reads the value, which breaks
 * `step.waitForEvent`'s check of the returned event, `null` included.)
 */
function standIn(
  tool: string,
  sid: string,
  args: unknown[],
  tools: StepTools,
): Promise<unknown> | undefined {
  if (SLEEPING.has(tool)) return tools.run(args[0], () => null);
  const why = UNMOCKED[tool];
  if (why)
    return tools.run(args[0], () => {
      throw new Error(
        `step.${tool}('${sid}') would ${why}: mock it with steps: { '${sid}': () => ... }`,
      );
    });
  if (tool === 'sendEvent') {
    const count = Array.isArray(args[1]) ? args[1].length : 1;
    return tools.run(args[0], () => ({
      ids: Array.from({ length: count }, (_, i) => `test-event-${sid}-${i}`),
    }));
  }
  if (tool === 'sendSignal') return tools.run(args[0], () => ({}));
  return undefined;
}

const FAILED = Symbol('bunavel:inngest-test-failed');
interface Failed {
  [FAILED]: unknown;
}
function isFailed(value: unknown): value is Failed {
  return typeof value === 'object' && value !== null && FAILED in value;
}
function unwrap(sid: string, value: unknown): unknown {
  if (isFailed(value)) throw new StepError(sid, serializeError(value[FAILED]));
  return value;
}

/** Step state is keyed by the SHA-1 of the step id (the SDK's `hashId`): key it by id. */
function stateById(
  state: InngestTestEngine.MockState,
  calls: InngestStepCall[],
): InngestTestEngine.MockState {
  const byHash = new Map<string, string>();
  for (const { id } of calls) byHash.set(new Bun.CryptoHasher('sha1').update(id).digest('hex'), id);
  const out: InngestTestEngine.MockState = {};
  for (const [hash, promise] of Object.entries(state)) {
    const id = byHash.get(hash) ?? hash;
    out[id] = promise.then((v) => unwrap(id, v));
    out[id].catch(() => {}); // only rejects for whoever awaits it
  }
  return out;
}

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
