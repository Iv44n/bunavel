import { type Attributes, originMs } from '@bunavel/core/internal';
import { toUnixNano } from '../export/otlp-json';
import type { SpanContext } from '../interfaces/span-context.interface';
import { SpanStatusCode, type SpanKind } from '../interfaces/span-data.interface';
import type { Span } from '../trace/span';

/** The parts of `@opentelemetry/api` the bridge uses (typed here: it is an optional peer). */
interface OtelSpan {
  spanContext(): {
    traceId: string;
    spanId: string;
    traceFlags: number;
    traceState?: { serialize(): string };
  };
  isRecording(): boolean;
  setAttributes(a: Attributes): void;
  addEvent(name: string, a?: Attributes, time?: [number, number]): void;
  addLink?(link: { context: object; attributes?: Attributes }): void;
  setStatus(s: { code: number; message?: string }): void;
  updateName(name: string): void;
  end(time?: [number, number]): void;
}
interface OtelApi {
  trace: {
    getTracer(
      name: string,
      version?: string,
    ): { startSpan(name: string, o: object, ctx: unknown): OtelSpan };
    getTracerProvider(): { getDelegate?(): object; forceFlush?(): Promise<unknown> };
    setSpanContext(ctx: unknown, sc: object): unknown;
  };
  ROOT_CONTEXT: unknown;
  createTraceState?(s?: string): object;
}

/** A span started in the app's OpenTelemetry SDK, finished from ours. */
export interface BridgedSpan {
  context: SpanContext;
  recording: boolean;
  finish(span: Span): void;
}

/** A Bun.nanoseconds() value as the API's HrTime, with the span's clock offset. */
const hr = (ns: number, origin: number): [number, number] => {
  const t = BigInt(toUnixNano(ns, origin));

  return [Number(t / 1_000_000_000n), Number(t % 1_000_000_000n)];
};

/**
 * Reports bunavel's spans through `@opentelemetry/api`, so an app already running the
 * OpenTelemetry SDK sees them next to its own: each span starts in the SDK when ours does
 * (the SDK's sampler and ids, so parent links stay consistent) and is filled in and ended
 * when ours ends. Our exporter is then not used.
 */
export class OtelApiBridge {
  private readonly tracer;

  constructor(
    private readonly api: OtelApi,
    version: string,
  ) {
    this.tracer = api.trace.getTracer('bunavel', version);
  }

  /** The API module, when it can be imported and an SDK registered a tracer provider. */
  static async load(option: 'auto' | object, version: string): Promise<OtelApiBridge | undefined> {
    let api: OtelApi | undefined;

    if (option === 'auto') {
      try {
        api = (await import('@opentelemetry/api' as string)) as OtelApi;
      } catch {
        return undefined;
      }

      const delegate = api.trace.getTracerProvider().getDelegate?.();

      if (!delegate || delegate.constructor?.name === 'NoopTracerProvider') return undefined;
    } else api = option as OtelApi;

    return new OtelApiBridge(api, version);
  }

  /**
   * Asks the SDK's tracer provider to export what it holds, within `timeoutMs`: when the
   * process is about to exit on an error. A provider without `forceFlush()` is left alone.
   */
  async forceFlush(timeoutMs: number): Promise<void> {
    try {
      const provider = this.api.trace.getTracerProvider();
      const target = (provider.getDelegate?.() ?? provider) as { forceFlush?: () => unknown };

      if (typeof target.forceFlush !== 'function') return;

      let timer: ReturnType<typeof setTimeout> | undefined;

      await Promise.race([
        Promise.resolve(target.forceFlush()).catch(() => {}),
        new Promise<void>((resolve) => (timer = setTimeout(resolve, timeoutMs))),
      ]);
      clearTimeout(timer);
    } catch {
      // A provider that throws: the exit goes ahead.
    }
  }

  start(
    name: string,
    kind: SpanKind,
    parent: SpanContext | undefined,
    startNs: number,
    attributes?: Attributes,
  ): BridgedSpan {
    const api = this.api;
    const ctx = parent
      ? api.trace.setSpanContext(api.ROOT_CONTEXT, {
          traceId: parent.traceId,
          spanId: parent.spanId,
          traceFlags: parent.traceFlags,
          isRemote: parent.isRemote === true,
          traceState: parent.traceState && api.createTraceState?.(parent.traceState),
        })
      : api.ROOT_CONTEXT;
    // One clock offset for the span's start, events and end: a re-anchor between them can't
    // move one against the others.
    const origin = originMs();
    // The API numbers kinds from 0 (INTERNAL), OTLP from 1.
    const span = this.tracer.startSpan(
      name,
      { kind: kind - 1, startTime: hr(startNs, origin), attributes },
      ctx,
    );
    const sc = span.spanContext();

    return {
      context: {
        traceId: sc.traceId,
        spanId: sc.spanId,
        traceFlags: sc.traceFlags,
        traceState: sc.traceState?.serialize() ?? parent?.traceState,
      },
      recording: span.isRecording(),
      finish: (ours) => {
        span.updateName(ours.name);
        span.setAttributes(ours.attributes);

        for (const e of ours.events) span.addEvent(e.name, e.attributes, hr(e.timeNs, origin));

        for (const l of ours.links)
          span.addLink?.({
            context: {
              traceId: l.traceId,
              spanId: l.spanId,
              traceFlags: l.traceFlags ?? 0,
              traceState: l.traceState ? this.api.createTraceState?.(l.traceState) : undefined,
            },
            attributes: l.attributes,
          });

        if (ours.status.code !== SpanStatusCode.UNSET) span.setStatus(ours.status);

        span.end(hr(ours.endNs, origin));
      },
    };
  }
}
