import type { ObservedCall } from '../observe/observed-call';
import type { CallEnd, CallOp } from './observed-call.interface';

/**
 * Watches the calls an app's packages run (requests, messages, jobs, commands): the logger
 * assigns request ids and writes access logs, the tracer opens spans, metrics time them.
 * Observers run in the order they were added (`end` in reverse). One that throws is
 * reported once and never breaks the call.
 */
export interface CallObserver {
  /** `false`: it never reads a call's start or duration, so calls needn't read the clock. */
  readonly timed?: boolean;
  /**
   * The operations it watches; unset: all of them. Its start() and end() see only those
   * calls, and packages skip a call no observer watches (see `Instrumentation.wants()`): a
   * database query costs nothing without a tracer. inject() still reads any call.
   */
  readonly ops?: ReadonlySet<CallOp>;
  /**
   * Whether it would act on a call of `op` (one it watches) starting under `parent` now.
   * Unset: yes. A tracer declines a database query outside any traced call or under a
   * sampled-out one, so the package never builds it (see `Instrumentation.accepts()`).
   */
  accepts?(op: CallOp, parent: ObservedCall | undefined): boolean;
  start?(call: ObservedCall): void;
  end?(call: ObservedCall, result: CallEnd): void;
  /**
   * Writes the call's context into an outgoing carrier (HTTP headers, message headers):
   * `traceparent`, `x-request-id`.
   */
  inject?(call: ObservedCall, set: (key: string, value: string) => void): void;
}

/** A logger the framework's own packages write through (see `Instrumentation.logger`). */
export interface FrameworkLogger {
  debug(message: string, error?: unknown): void;
  log(message: string, error?: unknown): void;
  warn(message: string, error?: unknown): void;
  error(message: string, error?: unknown): void;
}

/** Hands out a FrameworkLogger per context (`bunavel:queue`...): the app's LoggerModule. */
export interface FrameworkLoggerFactory {
  forContext(context: string): FrameworkLogger;
}

/** A value a package reports for metrics when they are collected (a health check's status). */
export interface MetricPoint {
  name: string;
  value: number;
  attributes?: Record<string, string | number | boolean>;
  description?: string;
  unit?: string;
}

/** Called when metrics are collected (an OTLP export, a /metrics scrape): gauges' values now. */
export type MetricSource = () => MetricPoint[] | Promise<MetricPoint[]>;
