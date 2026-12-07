import type { ClientOptions } from '../interfaces/client-options.interface';
import type { Resolve } from '../transports/redis/redis-connection';
import { createClientTransport } from '../transports/create-transport';
import { ClientProxy } from './client-proxy';

/**
 * A ClientProxy outside DI (Nest's `ClientProxyFactory.create()`): close it yourself.
 *
 *   const client = createClient({ transport: Transport.TCP, options: { port: 3001 } });
 */
export function createClient(options: ClientOptions, resolve?: Resolve): ClientProxy {
  return new ClientProxy(createClientTransport(options, resolve), { timeout: options.timeout });
}
