import type { Args } from '../queue.types';

/** Wraps a processor so its calls in progress are in `inflight`. */
export function track(
  inflight: Set<Promise<unknown>>,
  fn: (...args: Args) => Promise<unknown>,
): (...args: Args) => Promise<unknown> {
  // Three declared parameters: BullMQ only creates and passes the abort signal to a processor
  // whose length is at least 3. worker.cancelJob() and cancelAllJobs() abort it (close() doesn't).
  return (job, token, signal) => {
    const call = fn(job, token, signal);

    inflight.add(call);
    const done = () => inflight.delete(call);

    call.then(done, done);

    return call;
  };
}
