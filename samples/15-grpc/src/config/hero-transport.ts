import { join } from 'node:path';
import {
  Transport,
  type GrpcClientOptions,
  type GrpcMicroserviceOptions,
} from 'bunavel/microservices';
// Registers Transport.GRPC. Both the service and the HTTP app's client import this file.
import 'bunavel/microservices/grpc';

const protoPath = join(import.meta.dir, '../heroes/hero.proto');

/** Read when called, so a test can run the service on a free port. */
function url() {
  return process.env.HERO_GRPC_URL ?? 'localhost:5000';
}

export function heroServerOptions(): GrpcMicroserviceOptions {
  return { transport: Transport.GRPC, options: { url: url(), package: 'hero', protoPath } };
}

export function heroClientOptions(): GrpcClientOptions {
  // `timeout` becomes each call's deadline.
  return {
    transport: Transport.GRPC,
    options: { url: url(), package: 'hero', protoPath },
    timeout: 5_000,
  };
}
