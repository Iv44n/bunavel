import type { GrpcMetadata } from '../transports/grpc/grpc-package';

/** A grpc-js server call: what every kind of call has. */
export interface GrpcServerCall {
  readonly metadata: GrpcMetadata;
  readonly cancelled: boolean;
  getPeer(): string;
  getDeadline(): Date | number;
  sendMetadata(metadata: GrpcMetadata): void;
  on(event: string, listener: (...args: never[]) => void): unknown;
  [key: string]: unknown;
}

/** The callback of a unary or client-streaming call (`GrpcStreamCall` answers through it). */
export type GrpcCallback = (
  error: { code?: number; details?: string; message?: string } | null,
  response?: unknown,
) => void;

/**
 * The gRPC transport's context: the call's metadata, the grpc-js call itself, and the
 * method it is for.
 *
 *   @GrpcMethod('HeroService')
 *   findOne(data: HeroById, ctx: GrpcContext) {
 *     const tenant = ctx.getMetadata().get('x-tenant')[0];
 *     ctx.sendMetadata({ 'x-served-by': 'heroes' });
 *   }
 */
export class GrpcContext {
  constructor(
    private readonly call: GrpcServerCall,
    /** `/package.Service/Method`. */
    private readonly path: string,
    private readonly callback?: GrpcCallback,
    private readonly makeMetadata?: () => GrpcMetadata,
    /** Aborted when the client cancels the call or its deadline passes. */
    readonly signal: AbortSignal = new AbortController().signal,
  ) {}

  /** The metadata the client sent (grpc-js' `Metadata`: `get(key)` returns a list). */
  getMetadata(): GrpcMetadata {
    return this.call.metadata;
  }

  /** The grpc-js call: `ServerUnaryCall`, `ServerReadableStream`, `ServerWritableStream` or `ServerDuplexStream`. */
  getCall(): GrpcServerCall {
    return this.call;
  }

  /** The method's path, `/hero.HeroService/FindOne`. */
  getPath(): string {
    return this.path;
  }

  /** Whether the client cancelled the call (or its deadline passed). */
  get cancelled(): boolean {
    return this.call.cancelled;
  }

  /**
   * Sends response headers now: grpc-js' `Metadata`, or a plain object of text values. Once
   * per call, before the first response.
   */
  sendMetadata(metadata: GrpcMetadata | Record<string, string>): void {
    if (typeof (metadata as GrpcMetadata).getMap === 'function' || !this.makeMetadata)
      return this.call.sendMetadata(metadata as GrpcMetadata);

    const out = this.makeMetadata();

    for (const [key, value] of Object.entries(metadata)) out.set(key, value);

    this.call.sendMetadata(out);
  }

  /** A `GrpcStreamCall` client-streaming call's callback; undefined for every other call. */
  getCallback(): GrpcCallback | undefined {
    return this.callback;
  }

  /** The text metadata entries with one value each. */
  getMetadataMap(): Record<string, string> {
    const out: Record<string, string> = {};

    for (const [key, values] of Object.entries(this.call.metadata.toJSON()))
      if (values.length === 1 && typeof values[0] === 'string') out[key] = values[0];

    return out;
  }
}
