/** Step tools that suspend the run or go through Inngest: they need a mock, or they would hang. */
const UNMOCKED: Record<string, string> = {
  waitForEvent: 'wait for Inngest',
  waitForSignal: 'wait for Inngest',
  invoke: 'wait for Inngest',
  fetch: "call Inngest's gateway",
  'ai.infer': "call Inngest's AI gateway",
};
const SLEEPING = new Set(['sleep', 'sleepUntil']);

export type StepTools = Record<string, unknown> & {
  run: (id: unknown, fn: () => unknown) => Promise<unknown>;
};

/**
 * Steps that would suspend the run (or reach Inngest) run as a `step.run()` under the same
 * id instead. A mock is memoized under that id, so when there is one it is what the step
 * returns and the fallback never runs. (Mocks can't go through the real tools here:
 * `@inngest/test` 1.0.0 memoizes a promise where SDK v4 reads the value, which breaks
 * `step.waitForEvent`'s check of the returned event, `null` included.)
 */
export function standIn(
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
