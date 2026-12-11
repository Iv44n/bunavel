import { Transport } from '../microservices.constants';
import { patternToRoute } from '../utils/transform-pattern';
import { patternDecorator } from './pattern.util';

/** How a gRPC handler takes its call: a request, a stream of requests, or the call itself. */
export const GrpcMethodStreamingType = {
  NO_STREAMING: 'no_stream',
  RX_STREAMING: 'rx_stream',
  PT_STREAMING: 'pt_stream',
} as const;
export type GrpcMethodStreamingType =
  (typeof GrpcMethodStreamingType)[keyof typeof GrpcMethodStreamingType];

/** The pattern a gRPC handler is registered under. */
export interface GrpcPattern {
  service: string;
  rpc: string;
  streaming: GrpcMethodStreamingType;
}

/** The route of a gRPC method's handler. */
export const grpcRoute = (service: string, rpc: string, streaming: GrpcMethodStreamingType) =>
  patternToRoute({ service, rpc, streaming });

const STREAMING = new Set<string>(Object.values(GrpcMethodStreamingType));

/** The gRPC pattern a route stands for, or undefined for any other route. */
export function grpcPatternOf(route: string): GrpcPattern | undefined {
  if (!route.startsWith('{')) return undefined;

  try {
    const value = JSON.parse(route) as Partial<GrpcPattern>;
    const keys = Object.keys(value);

    if (
      keys.length === 3 &&
      typeof value.service === 'string' &&
      typeof value.rpc === 'string' &&
      STREAMING.has(value.streaming as string)
    )
      return value as GrpcPattern;
  } catch {}

  return undefined;
}

const capitalize = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);

function grpcDecorator(
  name: string,
  streaming: GrpcMethodStreamingType,
  service: string | undefined,
  method: string | undefined,
) {
  return (value: unknown, ctx: ClassMethodDecoratorContext): void => {
    const rpc = method ?? capitalize(String(ctx.name));
    const pattern: GrpcPattern = { service: service ?? '', rpc, streaming };
    // Without a service name, the service is named after the class.
    const routeFor =
      service === undefined ? (cls: Function) => grpcRoute(cls.name, rpc, streaming) : undefined;

    patternDecorator(
      name,
      'message',
      { ...pattern },
      { transport: Transport.GRPC },
      routeFor,
    )(value, ctx);
  };
}

/**
 * A unary or server-streaming gRPC method. `service` defaults to the class's name and
 * `method` to the method's, capitalized. The handler gets `(request, ctx: GrpcContext, rpc)`
 * and returns the response, or an async iterable for a server-streaming method.
 *
 *   @GrpcMethod('HeroService', 'FindOne')
 *   findOne(data: { id: number }, ctx: GrpcContext) { return this.heroes.get(data.id); }
 */
export function GrpcMethod(service?: string, method?: string) {
  return grpcDecorator('GrpcMethod', GrpcMethodStreamingType.NO_STREAMING, service, method);
}

/**
 * A client-streaming or bidirectional gRPC method whose handler gets the requests as an
 * async iterable, and returns the response (client streaming) or an async iterable of
 * responses (bidirectional).
 *
 *   @GrpcStreamMethod('HeroService', 'Chat')
 *   async *chat(requests: AsyncIterable<Msg>) { for await (const m of requests) yield reply(m); }
 */
export function GrpcStreamMethod(service?: string, method?: string) {
  return grpcDecorator('GrpcStreamMethod', GrpcMethodStreamingType.RX_STREAMING, service, method);
}

/**
 * A client-streaming or bidirectional gRPC method whose handler gets grpc-js' call itself,
 * to read and write as a Node stream. For a client-streaming method it answers with what it
 * returns (or with `ctx.getCallback()`); for a bidirectional one it writes and ends the call.
 */
export function GrpcStreamCall(service?: string, method?: string) {
  return grpcDecorator('GrpcStreamCall', GrpcMethodStreamingType.PT_STREAMING, service, method);
}
