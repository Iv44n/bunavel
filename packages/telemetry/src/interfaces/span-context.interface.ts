/** What identifies a span across processes (W3C trace context). */
export interface SpanContext {
  /** 32 lowercase hex characters. */
  traceId: string;
  /** 16 lowercase hex characters. */
  spanId: string;
  /** Bit 0: sampled. */
  traceFlags: number;
  /** The `tracestate` header, passed on unchanged. */
  traceState?: string;
  /** Read from an incoming request or message. */
  isRemote?: boolean;
  /** @internal A local span's clock offset (see SpanData.originMs), for its children. */
  originMs?: number;
}
