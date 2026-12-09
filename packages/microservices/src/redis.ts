// The Redis transports (pub/sub, and Redis Streams with `options.streams`). Importing this module
// registers them for `Transport.REDIS`; they use the optional peer @bunavel/redis.
import { Transport } from './microservices.constants';
import { RedisClientTransport } from './transports/redis/redis-client';
import { RedisServerTransport } from './transports/redis/redis-server';
import { RedisStreamsClientTransport } from './transports/redis/streams/streams-client';
import { RedisStreamsServerTransport } from './transports/redis/streams/streams-server';
import { registerTransport } from './transports/transport-registry';

registerTransport(Transport.REDIS, {
  server: (options, logger, resolve) =>
    options.options?.streams
      ? new RedisStreamsServerTransport(options.options, logger, resolve, options)
      : new RedisServerTransport(options.options ?? {}, logger, resolve, options),
  client: (options, resolve) =>
    options.options?.streams
      ? new RedisStreamsClientTransport(options.options, resolve, options)
      : new RedisClientTransport(options.options, resolve, options),
});

export { RedisServerTransport, RedisClientTransport };
export { RedisStreamsServerTransport, RedisStreamsClientTransport };
