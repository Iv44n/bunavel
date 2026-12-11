import { join } from 'node:path';
import { Bunavel, type ModuleImport } from 'bunavel';
import {
  RpcException,
  Transport,
  createClient,
  type ClientGrpc,
  type GrpcTransportOptions,
  type MicroserviceApplication,
} from 'bunavel/microservices';
import { expect } from 'bun:test';
import { captureLogs } from './microservices-helpers';

const protoDir = join(import.meta.dir, 'grpc');

export const heroProto = join(protoDir, 'hero.proto');
export const nestedProto = join(protoDir, 'nested.proto');
export const lifeProto = join(protoDir, 'life.proto');

const opened: Array<{ close(): Promise<void> }> = [];

/** Closes what the helpers opened (call it in afterEach). */
export async function closeOpened(): Promise<void> {
  for (const o of opened.splice(0).reverse()) await o.close().catch(() => {});
}

export function track<T extends { close(): Promise<void> }>(value: T): T {
  opened.push(value);

  return value;
}

/** A gRPC microservice on a free port of 127.0.0.1 (not listening yet). */
export async function grpcServer(
  root: ModuleImport,
  options: Omit<GrpcTransportOptions, 'url'> & { url?: string },
  drainTimeout?: number,
) {
  const app: MicroserviceApplication = await Bunavel.createMicroservice(root, {
    transport: Transport.GRPC,
    options: { url: '127.0.0.1:0', ...options },
    drainTimeout,
  });
  const logs = captureLogs();

  app.logger = logs.logger;

  return { app: track(app), logs };
}

/** A listening gRPC microservice, and its address. */
export async function startGrpc(
  root: ModuleImport,
  options: Omit<GrpcTransportOptions, 'url'> & { url?: string },
  drainTimeout?: number,
) {
  const started = await grpcServer(root, options, drainTimeout);

  await started.app.listen();

  return { ...started, url: `127.0.0.1:${started.app.port}` };
}

export function grpcClient(options: GrpcTransportOptions, timeout?: number): ClientGrpc {
  return track(createClient({ transport: Transport.GRPC, options, timeout }));
}

export const errorOf = (p: PromiseLike<unknown>) =>
  Promise.resolve(p).then(
    () => undefined,
    (e: unknown) => e,
  );

/** What an RpcException the call rejected with holds. */
export async function grpcError(p: PromiseLike<unknown>) {
  const error = await errorOf(p);

  expect(error).toBeInstanceOf(RpcException);

  return (error as RpcException).getError() as { code: number; message: string };
}

export const within = <T>(p: Promise<T>, ms: number) =>
  Promise.race([p, Bun.sleep(ms).then(() => 'HUNG' as const)]);
