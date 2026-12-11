import type { ClientOptions, GrpcClientOptions } from '../interfaces/client-options.interface';
import type { ClientGrpc } from '../transports/grpc/grpc-client';
import type { Resolve } from '../transports/redis/redis-connection';
import { createClientTransport } from '../transports/create-transport';
import { proxyFor } from '../transports/transport-registry';
import { ClientProxy } from './client-proxy';

/**
 * A ClientProxy outside DI: close it yourself.
 *
 *   const client = createClient({ transport: Transport.TCP, options: { port: 3001 } });
 */
export function createClient(options: GrpcClientOptions, resolve?: Resolve): ClientGrpc;
export function createClient(options: ClientOptions, resolve?: Resolve): ClientProxy;

export function createClient(options: ClientOptions, resolve?: Resolve): ClientProxy {
  const transport = createClientTransport(options, resolve);

  // A gRPC client calls the methods of its services instead (getService()): its entry module
  // registers the ClientGrpc wrapper.
  return proxyFor(transport, options) ?? new ClientProxy(transport, { timeout: options.timeout });
}
