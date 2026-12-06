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
