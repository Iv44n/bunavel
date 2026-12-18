import { originMs } from '@bunavel/core/internal';
import type { MetricData } from '../interfaces/metric-data.interface';
import type { OtlpExportSettings } from '../interfaces/otlp-settings.interface';
import type { SpanData } from '../interfaces/span-data.interface';
import type { ExportResult, SpanExporter } from '../interfaces/span-exporter.interface';
import { serializeJob } from './export-worker-codec';
import { type ExportWorkerHost, exportWorkerHost, WorkerLostError } from './export-worker-host';
import type { MetricExporter } from './metric-reader';
import { encodeOtlp, type OtlpPayload } from './otlp-encode';
import { postOtlp } from './otlp-http';
import type { KeyValue } from './otlp-json';

/**
 * OTLP/HTTP export from a Bun Worker (`worker: true`): the same requests as OtlpTraceExporter
 * and OtlpMetricExporter, encoded (and gzipped) and sent off the main thread. `export()` is one
 * attempt (the batch processor or metric reader retries it); `shutdown()` lets the worker go.
 * When the worker can't run, or a batch can't be serialised for it, the batch goes out from
 * the main thread instead, in the same call.
 */
export class OtlpWorkerExporter implements SpanExporter, MetricExporter {
  private acquired = false;
  private closed = false;
  private warned = false;

  constructor(
    private readonly signal: 'traces' | 'metrics',
    private readonly settings: OtlpExportSettings,
    private readonly resource: KeyValue[],
    private readonly host: ExportWorkerHost = exportWorkerHost,
  ) {}

  async export(
    items: readonly SpanData[] | readonly MetricData[],
    signal: AbortSignal,
  ): Promise<ExportResult> {
    const payload: OtlpPayload =
      this.signal === 'traces'
        ? { signal: 'traces', items: items as readonly SpanData[] }
        : { signal: 'metrics', items: items as readonly MetricData[] };

    // Shut down (it must not hold the worker again), or the worker can't take it now.
    if (this.closed || !this.host.usable) return this.inProcess(payload, signal);

    let job: { text: string; revive: boolean };

    try {
      job = serializeJob({
        ...payload,
        settings: this.settings,
        resource: this.resource,
        origin: originMs(),
      });
    } catch {
      // Not serialisable (a cycle in hand-made attributes): the encoders here cope with it.
      return this.inProcess(payload, signal);
    }

    if (!this.acquired) {
      this.acquired = true;
      this.host.acquire();
    }

    const result = await this.host.export(job.text, job.revive, signal);

    // The worker couldn't start, or died with this batch: it goes out from here now, not on
    // a retry that a flush or shutdown (one attempt) wouldn't make.
    if (!result.ok && result.error instanceof WorkerLostError && !signal.aborted)
      return this.inProcess(payload, signal);

    return result;
  }

  /** The same request from this thread (the worker's absence said once per exporter). */
  private async inProcess(payload: OtlpPayload, signal: AbortSignal): Promise<ExportResult> {
    if (!this.warned && this.host.unavailable !== undefined) {
      this.warned = true;
      console.warn(
        `[bunavel:telemetry] ${this.host.unavailable}; exporting ${this.signal} from the main thread`,
      );
    }

    try {
      const { body, contentType } = encodeOtlp(payload, this.resource, this.settings.protocol);

      return await postOtlp(this.settings, body, contentType, signal);
    } catch (error) {
      return { ok: false, retryable: false, error };
    }
  }

  /**
   * The same exporter for another user (each app's Telemetry, when two apps share one
   * forRoot()): its own hold on the worker, so one app's shutdown leaves the other's alone.
   */
  forUser(): OtlpWorkerExporter {
    return new OtlpWorkerExporter(this.signal, this.settings, this.resource, this.host);
  }

  /**
   * Lets go of the worker (stopped once no exporter holds it and nothing is in flight). An
   * export after it goes out from the main thread.
   */
  async shutdown(): Promise<void> {
    this.closed = true;

    if (!this.acquired) return;

    this.acquired = false;
    this.host.release();
  }
}
