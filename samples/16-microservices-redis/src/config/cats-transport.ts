import {
  Transport,
  type RedisClientOptions,
  type RedisMicroserviceOptions,
} from 'bunavel/microservices';
// Registers Transport.REDIS. Both the service and the HTTP app's client import this file.
import 'bunavel/microservices/redis';

/** Read when called, so a test can point both sides at its own Redis. */
function options() {
  return { url: process.env.REDIS_URL ?? 'redis://localhost:6379' };
}

export function catsServerOptions(): RedisMicroserviceOptions {
  return { transport: Transport.REDIS, options: options() };
}

export function catsClientOptions(): RedisClientOptions {
  return { transport: Transport.REDIS, options: options(), timeout: 5_000 };
}
