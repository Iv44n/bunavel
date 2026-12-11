/** @internal A queued request: settled by the batch that carries it. */
export interface Batched<R> {
  resolve(result: R): void;
  reject(error: unknown): void;
}

interface Lane<P> {
  queue: P[];
  busy: boolean;
  scheduled: boolean;
}

/**
 * @internal Group commit. Requests of one lane that arrive while its batch is in flight go out
 * together when it returns: one round trip and one commit for all of them. Lanes are
 * independent, so a lane stuck on a lock never holds up another. Nothing waits for a batch to
 * fill: an idle lane sends after the current tick (so requests made together share it). Each
 * request still settles on its own; a batch that fails is retried request by request, so one
 * bad request can't fail the rest.
 */
export abstract class Batcher<P extends Batched<never>> {
  private readonly lanes = new Map<string, Lane<P>>();

  /** The lane of a request: one batch at a time per lane. */
  protected abstract laneOf(p: P): string;

  /** Whether `next` may join `batch` (non-empty, same lane). */
  protected abstract fits(batch: P[], next: P): boolean;

  /** Send `batch` and settle each request. Throwing retries each request alone. */
  protected abstract flush(batch: P[]): Promise<void>;

  protected enqueue(p: P): void {
    const key = this.laneOf(p);
    let lane = this.lanes.get(key);

    if (!lane) this.lanes.set(key, (lane = { queue: [], busy: false, scheduled: false }));

    lane.queue.push(p);
    this.schedule(key, lane);
  }

  private schedule(key: string, lane: Lane<P>): void {
    if (lane.scheduled || lane.busy) return;

    if (lane.queue.length === 0) return void this.lanes.delete(key);

    lane.scheduled = true;
    setImmediate(() => {
      lane.scheduled = false;

      if (lane.busy || lane.queue.length === 0) return this.schedule(key, lane);

      const batch = [lane.queue.shift()!];

      while (lane.queue.length > 0 && this.fits(batch, lane.queue[0]!))
        batch.push(lane.queue.shift()!);

      lane.busy = true;
      void this.run(batch).finally(() => {
        lane.busy = false;
        this.schedule(key, lane);
      });
    });
  }

  private async run(batch: P[]): Promise<void> {
    try {
      await this.flush(batch);
    } catch (error) {
      if (batch.length === 1) batch[0]!.reject(error);
      else for (const p of batch) await this.run([p]);
    }
  }
}
