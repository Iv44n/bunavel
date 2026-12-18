import { attributeValue, originMs } from '@bunavel/core/internal';
import type { AttributeValue, Attributes } from '@bunavel/core/internal';
import { DEFAULT_ERROR_TRACKING, MAX_MESSAGE } from '../errors/errors.constants';
import { cleanText, exceptionAttributes } from '../errors/exception-attributes';
import type { ResolvedErrorTracking } from '../interfaces/error-tracking-options.interface';
import type { SpanContext } from '../interfaces/span-context.interface';
import {
  type SpanAttributes,
  type SpanData,
  type SpanEvent,
  type SpanKind,
  type SpanLink,
  SpanStatusCode,
} from '../interfaces/span-data.interface';
import { markLinked, untrackLive } from './propagated';

/** Per-span caps, OpenTelemetry's defaults. */
export interface SpanLimits {
  attributeCount: number;
  eventCount: number;
  /** Longer string attribute values are cut (Infinity: never). */
  attributeValueLength: number;
}

/** Where ended recording spans go (the batch processor). */
export type SpanSink = (span: Span) => void;

/**
 * One span. A sampled-out span is non-recording: it carries its context (so propagation
 * goes on, with the sampled flag off) and drops everything else at no cost.
 */
export class Span implements SpanData {
  readonly attributes: SpanAttributes = {};
  readonly events: SpanEvent[] = [];
  readonly links: SpanLink[] = [];
  status: { code: SpanStatusCode; message?: string } = { code: SpanStatusCode.UNSET };
  endNs = -1;
  droppedAttributes = 0;
  private attributeCount = 0;
  droppedEvents = 0;
  /** @internal See SpanData.priority. */
  priority = false;
  /** The parent came from another process (see SpanData.parentRemote). */
  parentRemote = false;
  /**
   * The epoch offset at the start, for recording spans (see SpanData.originMs): a local
   * parent's, so a child never starts before its parent after a clock re-anchor.
   */
  originMs: number | undefined;

  constructor(
    public name: string,
    readonly kind: SpanKind,
    readonly context: SpanContext,
    readonly parentSpanId: string | undefined,
    readonly startNs: number,
    private readonly recording: boolean,
    private readonly limits: SpanLimits,
    private readonly sink: SpanSink | undefined,
    /** How recorded errors are described (cause chains, source context). */
    private readonly errors: ResolvedErrorTracking = DEFAULT_ERROR_TRACKING,
  ) {
    if (recording) this.originMs = originMs();
  }

  get traceId(): string {
    return this.context.traceId;
  }
  get spanId(): string {
    return this.context.spanId;
  }
  get traceState(): string | undefined {
    return this.context.traceState;
  }
  get traceFlags(): number {
    return this.context.traceFlags;
  }

  isRecording(): boolean {
    return this.recording && this.endNs < 0;
  }

  spanContext(): SpanContext {
    return this.context;
  }

  setAttribute(key: string, raw: AttributeValue | undefined): this {
    if (!this.isRecording()) return this;

    // What OpenTelemetry can't carry (null, an object, a function) is dropped: one bad value
    // would otherwise fail the whole export.
    const value = attributeValue(raw);

    if (value === undefined) return this;

    if (!(key in this.attributes)) {
      if (this.attributeCount >= this.limits.attributeCount) {
        this.droppedAttributes++;

        return this;
      }

      this.attributeCount++;
    }

    const max = this.limits.attributeValueLength;

    this.attributes[key] =
      typeof value === 'string' && value.length > max ? value.slice(0, max) : value;

    return this;
  }

  setAttributes(attributes: Attributes): this {
    for (const key in attributes) this.setAttribute(key, attributes[key]);

    return this;
  }

  addEvent(name: string, attributes?: SpanAttributes, timeNs = Bun.nanoseconds()): this {
    if (!this.isRecording()) return this;

    if (this.events.length >= this.limits.eventCount) this.droppedEvents++;
    else this.events.push({ name, timeNs, attributes });

    return this;
  }

  addLink(link: SpanLink): this {
    if (!this.isRecording()) return this;

    this.links.push(link);
    // The target must not be folded away by `tracing.collapse`.
    markLinked(link.spanId);

    return this;
  }

  /**
   * An `exception` event with OpenTelemetry's `exception.*` attributes: the cause chain in
   * `exception.stacktrace`, and the lines around the top app frames with source context on.
   */
  recordException(error: unknown): this {
    if (!this.isRecording()) return this;

    return this.addEvent('exception', exceptionAttributes(error, this.errors));
  }

  setStatus(code: SpanStatusCode, message?: string): this {
    if (!this.isRecording()) return this;

    // OK is final; ERROR is not downgraded to UNSET.
    if (this.status.code === SpanStatusCode.OK) return this;

    if (code === SpanStatusCode.UNSET && this.status.code === SpanStatusCode.ERROR) return this;

    this.status =
      code === SpanStatusCode.ERROR && message ? { code, message: clean(message) } : { code };

    return this;
  }

  updateName(name: string): this {
    if (this.isRecording()) this.name = name;

    return this;
  }

  /** Ends the span (once), handing a recording one to the processor. */
  end(endNs = Bun.nanoseconds()): void {
    if (this.endNs >= 0) return;

    this.endNs = Math.max(endNs, this.startNs);

    if (this.recording) {
      untrackLive(this.context);
      this.sink?.(this);
    }
  }
}

/** A status message with credentials stripped, then cut. */
function clean(text: string): string {
  return cleanText(text, MAX_MESSAGE);
}
