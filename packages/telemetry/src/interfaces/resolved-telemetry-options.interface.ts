import type { CallOp } from '@bunavel/core/internal';
import type { MetricExporter } from '../export/metric-reader';
import type { KeyValue } from '../export/otlp-json';
import type { GenAiApiReader } from './gen-ai-api-reader.interface';
import type { ResolvedHttpCapture } from './resolved-http-capture.interface';
import type { ResolvedErrorTracking } from './error-tracking-options.interface';
import type { Sampler } from './sampler.interface';
import type { ResolvedCollapse } from './span-collapse.interface';
import type { SkipPredicate } from './span-skip.interface';
import type { SpanExporter } from './span-exporter.interface';
import type { BatchOptions } from './telemetry-module-options.interface';

/** How database and Redis spans are made. */
export interface ResolvedClientTracing {
  db: {
    queryText: 'sanitized' | 'raw' | false;
    requireParent: boolean;
    maxQueryTextLength: number;
  };
  redis: { requireParent: boolean; errorMessages: boolean };
}

export interface ResolvedTracing {
  sampler: Sampler;
  exporter: SpanExporter | undefined;
  batch: BatchOptions;
  ops: Set<CallOp>;
  globalFetch: boolean;
  clients: ResolvedClientTracing;
  openTelemetryApi: 'auto' | false | object;
  /** Undefined: no HTTP headers captured, no capture hooks. */
  capture: ResolvedHttpCapture | undefined;
  /** Undefined: no skip rules. */
  skip: SkipPredicate | undefined;
  /** Undefined: collapsing off. */
  collapse: ResolvedCollapse | undefined;
  errors: ResolvedErrorTracking;
}

export interface ResolvedMetrics {
  exporter: MetricExporter | undefined;
  interval: number;
  timeout: number;
  prometheus: { path: string; port?: number; hostname?: string } | undefined;
  ops: Set<CallOp>;
  runtime: boolean;
  health: boolean;
  cardinalityLimit: number;
}

export interface ResolvedGenAiEndpoint {
  /** Undefined: any host. */
  host: ((hostname: string) => boolean) | undefined;
  path: RegExp | string;
  match: ((url: URL) => boolean) | undefined;
  provider: string;
  reader: GenAiApiReader;
  /** Matched by path alone: the request body must look like the API's. */
  byPath: boolean;
}

export interface ResolvedGenAi {
  /** The app's, the built-in ones, then (with `matchByPath`) the by-path ones. */
  endpoints: ResolvedGenAiEndpoint[];
  /** Characters kept per content attribute; 0: content isn't captured. */
  captureLength: number;
}

/** TelemetryModule's options with environment and defaults applied. */
export interface ResolvedTelemetryOptions {
  serviceName: string;
  resource: KeyValue[];
  /** Undefined: tracing off. */
  tracing: ResolvedTracing | undefined;
  /** Undefined: metrics off. */
  metrics: ResolvedMetrics | undefined;
  /** Undefined: LLM calls aren't recognized. */
  genAi: ResolvedGenAi | undefined;
}
