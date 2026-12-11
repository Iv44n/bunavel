/*
 * @grpc/grpc-js and @grpc/proto-loader are optional peers, loaded (with require(), as client
 * service methods are made synchronously) the first time a gRPC server listens or a gRPC
 * client is used. The shapes below are what the
 * transport uses of them, so this package typechecks without them installed.
 */
import { createRequire } from 'node:module';
import type { GrpcTransportOptions } from '../../interfaces/grpc-options.interface';

/** grpc-js' Metadata. */
export interface GrpcMetadata {
  get(key: string): Array<string | Buffer>;
  set(key: string, value: string | Buffer): void;
  add(key: string, value: string | Buffer): void;
  remove(key: string): void;
  getMap(): Record<string, string | Buffer>;
  toJSON(): Record<string, Array<string | Buffer>>;
  clone(): GrpcMetadata;
}

/** A method of a generated service client (or of its `service` definition). */
export interface GrpcMethodDefinition {
  path: string;
  requestStream: boolean;
  responseStream: boolean;
  originalName?: string;
}

/** A service constructor as `loadPackageDefinition()` returns it. */
export interface GrpcServiceClientConstructor {
  new (address: string, credentials: unknown, options?: object): GrpcServiceClient;
  service: Record<string, GrpcMethodDefinition>;
  serviceName?: string;
}

export interface GrpcServiceClient {
  [method: string]: unknown;
  close(): void;
  waitForReady(deadline: Date | number, callback: (error?: Error) => void): void;
}

/** grpc-js' Server: what the transport uses. */
export interface GrpcServer {
  bindAsync(
    url: string,
    credentials: unknown,
    callback: (error: Error | null, port: number) => void,
  ): void;
  addService(service: Record<string, GrpcMethodDefinition>, implementation: object): void;
  tryShutdown(callback: (error?: Error) => void): void;
  forceShutdown(): void;
}

export interface GrpcPackage {
  Server: new (options?: object) => GrpcServer;
  Metadata: new () => GrpcMetadata;
  ServerCredentials: { createInsecure(): unknown };
  credentials: { createInsecure(): unknown };
  loadPackageDefinition(definition: object): Record<string, unknown>;
  status: Record<string, number>;
}

interface ProtoLoader {
  loadSync(path: string | string[], options?: object): object;
}

const require = createRequire(import.meta.url);
const loaded = new Map<string, unknown>();

/** Loads a peer synchronously (client methods are made synchronously), once. */
function load<T>(name: string): T {
  if (loaded.has(name)) return loaded.get(name) as T;

  let mod: unknown;

  try {
    mod = require(name);
  } catch (error) {
    throw new Error(`The gRPC transport needs ${name}: bun add ${name}`, { cause: error });
  }

  loaded.set(name, mod);

  return mod as T;
}

export const loadGrpc = (): GrpcPackage => load<GrpcPackage>('@grpc/grpc-js');

/** The package definition: `packageDefinition`, or `protoPath` loaded with `loader`. */
export function loadDefinition(options: GrpcTransportOptions): object {
  const { protoPath, packageDefinition } = options;

  if (protoPath && packageDefinition)
    throw new Error('gRPC: give `protoPath` or `packageDefinition`, not both');

  if (packageDefinition) return packageDefinition;

  if (!protoPath) throw new Error('gRPC: `protoPath` or `packageDefinition` is required');

  const loader = load<ProtoLoader>('@grpc/proto-loader');

  try {
    return loader.loadSync(protoPath, options.loader);
  } catch (error) {
    throw new Error(`gRPC: could not load ${String(protoPath)}: ${(error as Error).message}`, {
      cause: error,
    });
  }
}

/** Each proto package named in `package`, as `loadPackageDefinition()` built it. */
export function loadPackages(
  grpc: GrpcPackage,
  options: GrpcTransportOptions,
): { definition: object; packages: Array<[string, Record<string, unknown>]> } {
  const definition = loadDefinition(options);
  const root = grpc.loadPackageDefinition(definition);
  const names = Array.isArray(options.package) ? options.package : [options.package];
  const packages = names.map((name): [string, Record<string, unknown>] => {
    let pkg: unknown = root;

    for (const part of name ? name.split('.') : [])
      pkg = (pkg as Record<string, unknown> | undefined)?.[part];

    if (typeof pkg !== 'object' || pkg === null)
      throw new Error(`gRPC: no package "${name}" in the proto definition`);

    return [name, pkg as Record<string, unknown>];
  });

  return { definition, packages };
}

/** Every service under a package, named by its path below it (`Hero`, `admin.Users`). */
export function collectServices(
  pkg: Record<string, unknown>,
  prefix = '',
  out: Array<[string, GrpcServiceClientConstructor]> = [],
): Array<[string, GrpcServiceClientConstructor]> {
  for (const [key, value] of Object.entries(pkg)) {
    const name = prefix ? `${prefix}.${key}` : key;

    if (typeof value === 'function' && 'service' in value && value.service)
      out.push([name, value as unknown as GrpcServiceClientConstructor]);
    else if (typeof value === 'object' && value !== null && !('format' in value))
      collectServices(value as Record<string, unknown>, name, out);
  }

  return out;
}

const KEEPALIVE_KEYS: Record<string, string> = {
  keepaliveTimeMs: 'grpc.keepalive_time_ms',
  keepaliveTimeoutMs: 'grpc.keepalive_timeout_ms',
  keepalivePermitWithoutCalls: 'grpc.keepalive_permit_without_calls',
  http2MaxPingsWithoutData: 'grpc.http2.max_pings_without_data',
  http2MinTimeBetweenPingsMs: 'grpc.http2.min_time_between_pings_ms',
  http2MinPingIntervalWithoutDataMs: 'grpc.http2.min_ping_interval_without_data_ms',
  http2MaxPingStrikes: 'grpc.http2.max_ping_strikes',
};

/** grpc-js channel options from the transport's. */
export function channelOptions(options: GrpcTransportOptions): Record<string, unknown> {
  const out: Record<string, unknown> = { ...options.channelOptions };

  if (options.maxSendMessageLength)
    out['grpc.max_send_message_length'] = options.maxSendMessageLength;

  if (options.maxReceiveMessageLength)
    out['grpc.max_receive_message_length'] = options.maxReceiveMessageLength;

  if (options.maxMetadataSize) out['grpc.max_metadata_size'] = options.maxMetadataSize;

  for (const [key, value] of Object.entries(options.keepalive ?? {}))
    if (KEEPALIVE_KEYS[key]) out[KEEPALIVE_KEYS[key]] = value;

  return out;
}
