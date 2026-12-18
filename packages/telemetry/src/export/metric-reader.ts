import { runDetached } from '@bunavel/core/internal';
import type { MetricData } from '../interfaces/metric-data.interface';
import type { OtlpExportSettings } from '../interfaces/otlp-settings.interface';
import type { ExportResult } from '../interfaces/span-exporter.interface';
import { withRetry } from './export-retry';
import { encodeOtlp } from './otlp-encode';
import { postOtlp } from './otlp-http';
import type { KeyValue } from './otlp-json';

/** Sends collected metrics somewhere. */
export interface MetricExporter {
  export(metrics: readonly MetricData[], signal: AbortSignal): Promise<ExportResult>;
  /**
   * Called once, at the end: after the last export (of metrics and spans both, for an exporter
   * that does both).
   */
  shutdown?(): Promise<void>;
}

/**
 * OTLP/HTTP metric export over fetch (gzipped when `compression` is `'gzip'`), to
 * `{endpoint}/v1/metrics`.
 */
export class OtlpMetricExporter implements MetricExporter {
  constructor(
    private readonly options: OtlpExportSettings,
    private readonly resource: KeyValue[],
  ) {}

  export(metrics: readonly MetricData[], signal: AbortSignal): Promise<ExportResult> {
    const { body, contentType } = encodeOtlp(
      { signal: 'metrics', items: metrics },
      this.resource,
      this.options.protocol,
    );

    return postOtlp(this.options, body, contentType, signal);
  }
}

/**
 * Collects and exports metrics every `intervalMs` (an unref'd timer: it never keeps the
 * process alive), one export at a time, retried within `timeoutMs`; and once more on
 * shutdown, so the last interval isn't lost.
 */
export class PeriodicMetricReader {
  private timer: ReturnType<typeof setInterval> | undefined;
  private running: Promise<void> | undefined;
  /** Aborted when shutdown runs out of time: the export in flight stops. */
  private readonly stop = new AbortController();
  /** Set by the first shutdown(): what later shutdown() and flush() calls wait for. */
  private closing: Promise<void> | undefined;
  readonly stats = { exports: 0, failed: 0 };

  constructor(
    private readonly collect: () => Promise<MetricData[]>,
    private readonly exporter: MetricExporter,
    private readonly intervalMs: number,
    private readonly timeoutMs: number,
    private readonly onError: (error: unknown) => void = () => {},
  ) {}

  start(): void {
    if (this.closing) return;

    // Detached: a timer keeps the async context it is made in (a span, a request).
    this.timer ??= runDetached(() => setInterval(() => void this.flush(), this.intervalMs));
    this.timer.unref?.();
  }

  /** Stops the export timer without exporting (a boot that failed after start()). */
  stopTimer(): void {
    if (this.timer !== undefined) clearInterval(this.timer);

    this.timer = undefined;
  }

  /**
   * Collects and exports now (or waits for the export in flight). Once shutdown has begun, it
   * waits for shutdown's last export instead.
   */
  flush(): Promise<void> {
    if (this.closing) return this.closing;

    return this.exportNow();
  }

  private exportNow(): Promise<void> {
    return (this.running ??= (async () => {
      try {
        const metrics = await this.collect();

        if (metrics.length === 0) return;

        const deadline = Bun.nanoseconds() + this.timeoutMs * 1e6;
        const result = await withRetry(
          (signal) => this.exporter.export(metrics, signal),
          deadline,
          undefined,
          this.stop.signal,
        );

        if (result.ok) this.stats.exports++;
        else {
          this.stats.failed++;
          this.onError(result.error);
        }
      } catch (error) {
        this.stats.failed++;
        this.onError(error);
      } finally {
        this.running = undefined;
      }
    })());
  }

  /**
   * Stops the timer and exports once more, within `timeoutMs` (the export timeout by
   * default) for both the export in flight and the last one: past it the export is aborted
   * and counted as failed, so a hung collector can't hold up shutdown. Then shuts the
   * exporter down. Once: a later call waits for the first one's work, within its own
   * `timeoutMs` (past which the export in flight is aborted); a flush waits for it too.
   */
  shutdown(timeoutMs = this.timeoutMs): Promise<void> {
    if (this.closing) return this.waitClosing(this.closing, timeoutMs);

    return (this.closing = (async () => {
      try {
        await this.exportLast(timeoutMs);
      } finally {
        try {
          await this.exporter.shutdown?.();
        } catch {}
      }
    })());
  }

  /** A later shutdown(): the first one's last export, given up (aborted) past `timeoutMs`. */
  private async waitClosing(closing: Promise<void>, timeoutMs: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => resolve('late'), Math.max(0, timeoutMs));
    });

    try {
      if ((await Promise.race([closing, late])) !== 'late') return;
    } finally {
      clearTimeout(timer);
    }

    this.stop.abort(new Error('shutdown timed out'));
    // A moment for the aborted export to settle and be counted by the first shutdown().
    await Promise.race([closing, Bun.sleep(20)]);
  }

  private async exportLast(timeoutMs: number): Promise<void> {
    if (this.timer !== undefined) clearInterval(this.timer);

    this.timer = undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => resolve('late'), Math.max(0, timeoutMs));
    });
    const last = (async () => {
      if (this.running) await this.running;

      await this.exportNow();
    })();

    try {
      if ((await Promise.race([last, late])) !== 'late') return;
    } finally {
      clearTimeout(timer);
    }

    this.stop.abort(new Error('shutdown timed out'));

    // A moment for the aborted export to settle and be counted; one that doesn't (a hung
    // exporter or observable callback) is counted here.
    if ((await Promise.race([last.then(() => 'done'), Bun.sleep(20)])) === 'done') return;

    this.stats.failed++;
    this.onError(new Error(`metrics export timed out after ${timeoutMs}ms`));
  }
}
