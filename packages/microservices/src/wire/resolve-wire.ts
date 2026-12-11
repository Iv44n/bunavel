import type { Codec } from '../interfaces/codec.interface';
import type { Wire } from '../interfaces/wire-options.interface';
import { Transport } from '../microservices.constants';
import { checkCarrier } from './codec-io';
import { jsonCodec } from './json-codec';
import { DEFAULT_WIRE, WIRES } from './wire.constants';
import { WireOptionsError } from './wire-options.error';

/** The wire a transport was built for, its options checked. */
export interface ResolvedWire {
  wire: Wire;
  /** What envelopes are encoded with: JSON on the 'nest' wire, the options' codec (default JSON) on the native one. */
  codec: Codec;
}

/** What resolveWire() reads: a server's or a client's options, typed or not. */
export interface WireSource {
  wire?: unknown;
  codec?: unknown;
}

/** The transports with a wire format of their own. */
const WIRED: readonly string[] = [
  Transport.TCP,
  Transport.REDIS,
  Transport.NATS,
  Transport.RMQ,
  Transport.KAFKA,
  Transport.MQTT,
];

/**
 * The wire and codec of a server or client, from its options (null counts as left out).
 * Throws on a value that can't work: an unknown wire, a codec that isn't one, or a codec with
 * `wire: 'nest'`. `owner` names the transport in the errors (`'TCP'`, `'REDIS'`...).
 */
export function resolveWire(options: WireSource, owner: string): ResolvedWire {
  const wire = options.wire ?? DEFAULT_WIRE;

  if (!isWire(wire))
    throw new WireOptionsError(`${owner}: unknown wire ${show(wire)}; use 'native' or 'nest'`);

  const codec = options.codec ?? undefined;

  if (codec === undefined) return { wire, codec: jsonCodec };

  if (!isCodec(codec))
    throw new WireOptionsError(
      `${owner}: a codec needs a name, a contentType, a binary flag, and encode() and decode() methods`,
    );

  if (wire === 'nest')
    throw new WireOptionsError(
      `${owner}: a codec needs wire: 'native'; wire 'nest' is the JSON format of @nestjs/microservices`,
    );

  return { wire, codec };
}

/**
 * The wire of the server (`side: 'server'`) or client being built, its options checked:
 * resolveWire() for the transports with a wire format of their own. Undefined for gRPC,
 * in-process and custom transports, which throw when their options set `wire` or `codec`
 * anyway (an untyped config), and for an unknown transport, left to its own error.
 */
export function wireOf(
  options: WireSource & {
    transport?: unknown;
    strategy?: unknown;
    customClass?: unknown;
    options?: unknown;
  },
  side: 'server' | 'client',
): ResolvedWire | undefined {
  if (side === 'server' ? 'strategy' in options : 'customClass' in options) {
    refuseWire(options, 'a custom transport');

    return undefined;
  }

  const transport = options.transport;

  if (transport === Transport.GRPC || transport === Transport.IN_PROCESS) {
    refuseWire(options, transport);

    return undefined;
  }

  if (typeof transport !== 'string' || !WIRED.includes(transport)) return undefined;

  const resolved = checkCarrier(resolveWire(options, transport), transport);

  if (transport === Transport.REDIS) refuseStreams(options, resolved);

  return resolved;
}

/** Redis `streams` need the native wire, and can't go with `wildcards` (a pub/sub glob). */
function refuseStreams(options: { options?: unknown }, { wire }: ResolvedWire): void {
  const redis = (options.options ?? {}) as { streams?: unknown; wildcards?: unknown };

  if (!redis.streams) return;

  if (wire === 'nest')
    throw new WireOptionsError(
      "REDIS: `streams` needs wire: 'native'; the 'nest' wire is pub/sub, as @nestjs/microservices speaks it",
    );

  if (redis.wildcards)
    throw new WireOptionsError(
      "REDIS: `streams` and `wildcards` don't go together: wildcards are pub/sub globs",
    );
}

/** Throws when the options of a transport without a wire format of its own set one. */
function refuseWire(options: WireSource, owner: string): void {
  for (const key of ['wire', 'codec'] as const)
    if (options[key] != null) throw new WireOptionsError(`\`${key}\` has no effect on ${owner}`);
}

const isWire = (value: unknown): value is Wire => WIRES.includes(value as Wire);

function isCodec(value: unknown): value is Codec {
  // A plain object, or a class whose members are static.
  if ((typeof value !== 'object' && typeof value !== 'function') || value === null) return false;

  const codec = value as unknown as Record<string, unknown>;

  return (
    typeof codec.name === 'string' &&
    codec.name !== '' &&
    typeof codec.contentType === 'string' &&
    codec.contentType !== '' &&
    typeof codec.binary === 'boolean' &&
    typeof codec.encode === 'function' &&
    typeof codec.decode === 'function'
  );
}

/** A wrong value in an error: strings quoted, other primitives as written, objects by type. */
function show(value: unknown): string {
  if (typeof value === 'string') return `"${value}"`;

  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint')
    return String(value);

  return `(${typeof value})`;
}
