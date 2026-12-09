import type { CallOp } from '@bunavel/core/internal';
import type { KeyValue } from '../export/otlp-json';
import type { Sampler } from './sampler.interface';
import type { SpanExporter } from './span-exporter.interface';
import type { BatchOptions } from './telemetry-module-options.interface';

export interface ResolvedTracing {
  sampler: Sampler;
  exporter: SpanExporter | undefined;
  batch: BatchOptions;
  ops: Set<CallOp>;
  globalFetch: boolean;
  openTelemetryApi: 'auto' | false | object;
}

/** TelemetryModule's options with environment and defaults applied. */
export interface ResolvedTelemetryOptions {
  serviceName: string;
  resource: KeyValue[];
  /** Undefined: tracing off. */
  tracing: ResolvedTracing | undefined;
}
