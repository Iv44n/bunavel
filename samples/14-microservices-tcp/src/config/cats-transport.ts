import {
  Transport,
  type TcpClientOptions,
  type TcpMicroserviceOptions,
} from 'bunavel/microservices';

/**
 * Where the cats service listens and where the HTTP app finds it. Read when called, so a test
 * can point the app at a service on a free port.
 */
function address() {
  return {
    host: process.env.CATS_HOST ?? 'localhost',
    port: Number(process.env.CATS_PORT ?? 3001),
  };
}

export function catsServerOptions(): TcpMicroserviceOptions {
  return { transport: Transport.TCP, options: address() };
}

export function catsClientOptions(): TcpClientOptions {
  return { transport: Transport.TCP, options: address(), timeout: 5_000 };
}
