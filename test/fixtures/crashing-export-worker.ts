// An export worker that loads (reports ready), then dies on its first export: the crash
// after ready that telemetry-worker.test.ts recovers from.
const scope = globalThis as unknown as {
  onmessage: (() => void) | null;
  postMessage(message: unknown): void;
};

scope.onmessage = () => process.exit(1);
// oxlint-disable-next-line unicorn/require-post-message-target-origin -- the worker scope, not a window
scope.postMessage({ type: 'ready' });
