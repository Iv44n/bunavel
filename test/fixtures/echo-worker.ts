// A worker thread of "the app's own", for test/inngest-connect.test.ts: it must outlive an
// Inngest Connect connection that fails or closes. Replies to every message.
import { parentPort } from 'node:worker_threads';

// oxlint-disable-next-line unicorn/require-post-message-target-origin -- a worker port, not a window
parentPort!.on('message', (message: unknown) => parentPort!.postMessage(`echo ${String(message)}`));
