import type { EventPayload } from 'inngest';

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
