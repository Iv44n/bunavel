import type { SpanData } from '../interfaces/span-data.interface';
import type { SpanExporter } from '../interfaces/span-exporter.interface';
import type { BatchOptions } from '../interfaces/telemetry-module-options.interface';
import { withRetry } from './export-retry';

/** How long a flush out of time waits for its aborted export to settle. */
const ABORT_GRACE_MS = 20;

/** What the processor counts, for health and metrics. */
export interface BatchStats {
  /** Spans handed to the exporter successfully. */
  exported: number;
  /**
   * Spans dropped: the queue was full, or (counted by Telemetry at shutdown) a span's
   * `onResponse` capture hook hadn't finished.
   */
  dropped: number;
  /** Spans whose export failed after its retries (or a non-retryable error). */
  failed: number;
}

/**
 * Collects ended spans and exports them in batches: when `maxExportBatchSize` are queued, or
 * `scheduledDelayMillis` after the first, one export at a time. The queue holds at most
 * `maxQueueSize` spans; past that new spans are dropped and counted, so a slow or down
 * collector never grows memory. Each export retries with backoff within `exportTimeoutMillis`.
 * The timer is unref'd: it never keeps the process alive.
 */
export class BatchSpanProcessor {
  private queue: SpanData[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> | undefined;
  /** Set by forceFlush(): the drain in progress keeps to it (a Bun.nanoseconds() value). */
  private deadline: number | undefined;
  /** Aborted when a flush runs out of time: the export in flight stops. */
  private stop = new AbortController();
  private closed = false;
  private closing: Promise<void> | undefined;
  readonly stats: BatchStats = { exported: 0, dropped: 0, failed: 0 };
  /**
   * Called once, the moment the processor stops taking spans (before the exporter shuts
   * down): spans that end later are lost, so whoever defers ends counts them here.
   */
  onClose: (() => void) | undefined;

  constructor(
    private readonly exporter: SpanExporter,
    private readonly options: BatchOptions,
    /** Told once per failed batch (the exporter's error). */
    private readonly onError: (error: unknown, spans: number) => void = () => {},
  ) {}

  /** Spans the queue can still take before it drops (the collapse stage keeps within it). */
  get room(): number {
    return this.closed ? 0 : this.options.maxQueueSize - this.queue.length;
  }

  onEnd(span: SpanData): void {
    if (this.closed) return;

    if (this.queue.length >= this.options.maxQueueSize) {
      this.stats.dropped++;

      // A crash span is kept during an outage: the oldest other span goes instead (the
      // oldest crash span only when every queued span is one).
      if (!span.priority) return;

      const other = this.queue.findIndex((s) => !s.priority);

      this.queue.splice(other < 0 ? 0 : other, 1);
    }

    // A crash span goes ahead of the others (after earlier crash spans), so it's in the first
    // batch out: the process may be ending.
    if (span.priority) {
      const others = this.queue.findIndex((s) => !s.priority);

      this.queue.splice(others < 0 ? this.queue.length : others, 0, span);
    } else this.queue.push(span);

    if (this.queue.length >= this.options.maxExportBatchSize) void this.drain();
    else if (this.timer === undefined && this.running === undefined) {
      this.timer = setTimeout(() => {
        this.timer = undefined;
        void this.drain();
      }, this.options.scheduledDelayMillis);
      this.timer.unref?.();
    }
  }

  /**
   * Starts exporting what is queued now, without waiting for the batch delay and without a
   * flush's deadline (one export at a time, as ever: one already running carries on with
   * the queue). The export request is made before this returns.
   */
  exportNow(): Promise<void> {
    if (this.closed || (!this.running && this.queue.length === 0)) return Promise.resolve();

    return this.drain();
  }

  /** Exports what is queued, batch by batch; resolves when the queue is empty. */
  private drain(): Promise<void> {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }

    return (this.running ??= (async () => {
      try {
        while (this.queue.length > 0) {
          const batch = this.queue.splice(0, this.options.maxExportBatchSize);

          await this.exportBatch(batch);
        }
      } finally {
        this.running = undefined;
        this.deadline = undefined;
      }
    })());
  }

  private async exportBatch(batch: SpanData[]): Promise<void> {
    const own = Bun.nanoseconds() + this.options.exportTimeoutMillis * 1e6;
    let result;

    try {
      result = await withRetry(
        (signal) => this.exporter.export(batch, signal),
        Math.min(own, this.deadline ?? own),
        undefined,
        this.stop.signal,
        // Flushing or shutting down: one attempt each, no backoff to wait out.
        this.deadline === undefined ? undefined : 1,
      );
    } catch (error) {
      result = { ok: false as const, retryable: false, error };
    }

    if (result.ok) this.stats.exported += batch.length;
    else {
      this.stats.failed += batch.length;

      try {
        this.onError(result.error, batch.length);
      } catch {}
    }
  }

  /**
   * Exports everything queued now, the export in flight included, within `timeoutMs`. Out of
   * time, the export in flight is aborted and what is still queued counts as failed (and is
   * reported): it resolves by the deadline (and a 20 ms grace) even when the collector hangs.
   */
  async forceFlush(timeoutMs = this.options.exportTimeoutMillis): Promise<void> {
    if (!this.running && this.queue.length === 0) return;

    const deadline = Bun.nanoseconds() + timeoutMs * 1e6;

    this.deadline = Math.min(this.deadline ?? deadline, deadline);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => resolve('late'), Math.max(0, timeoutMs));
    });

    try {
      if ((await Promise.race([this.drain(), late])) !== 'late') return;
    } finally {
      clearTimeout(timer);
    }

    this.stop.abort(new Error('flush timed out'));
    this.stop = new AbortController();
    // A moment for the aborted export to settle, so its spans are counted as failed now.
    const running = this.running;

    if (running) await Promise.race([running, Bun.sleep(ABORT_GRACE_MS)]);

    const left = this.queue.splice(0);

    if (left.length === 0) return;

    this.stats.failed += left.length;

    try {
      this.onError(new Error(`flush timed out after ${timeoutMs}ms`), left.length);
    } catch {}
  }

  /**
   * Flushes (spans ending meanwhile are exported with the rest), then stops taking spans and
   * shuts the exporter down. A later call waits for the first one within its own `timeoutMs`,
   * past which the export in flight is aborted.
   */
  async shutdown(timeoutMs = this.options.exportTimeoutMillis): Promise<void> {
    if (this.closing) return this.waitClosing(this.closing, timeoutMs);

    this.closing = (async () => {
      try {
        await this.forceFlush(timeoutMs);
      } finally {
        this.closed = true;

        try {
          this.onClose?.();
        } catch {}
      }

      await this.exporter.shutdown?.().catch(() => {});
    })();

    return this.closing;
  }

  /** A later shutdown(): the first one's flush, kept to this call's own deadline. */
  private async waitClosing(closing: Promise<void>, timeoutMs: number): Promise<void> {
    // A flush with this deadline shortens the one in progress, and aborts it past it.
    await this.forceFlush(timeoutMs);
    await Promise.race([closing, Bun.sleep(ABORT_GRACE_MS)]);
  }
}
