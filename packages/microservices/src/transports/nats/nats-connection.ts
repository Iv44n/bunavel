import type { NatsTransportOptions } from '../../interfaces/nats-options.interface';
import { RpcConnectionError } from '../../exceptions/client.errors';
import { NATS_DEFAULT_URL } from '../../microservices.constants';

// What the transports use of @nats-io/transport-node, typed here: it is an optional peer,
// so its types can't be imported.

/** nats.js' `MsgHdrs`. */
export interface NatsHeaders {
  get(key: string): string;
  set(key: string, value: string): void;
  append(key: string, value: string): void;
  has(key: string): boolean;
  keys(): string[];
  values(key: string): string[];
  /** A status message's code (503: no responders). */
  readonly code?: number;
}

export interface NatsMsg {
  subject: string;
  reply?: string;
  data: Uint8Array;
  headers?: NatsHeaders;
  respond(data?: string | Uint8Array, opts?: { headers?: NatsHeaders }): boolean;
  string(): string;
}

export interface NatsSubscription {
  unsubscribe(max?: number): void;
  /** Unsubscribe, still delivering what the server sent before it took the UNSUB. */
  drain(): Promise<void>;
}

export type NatsStatus = { type: string; server?: string; error?: unknown };

export interface NatsConnection {
  readonly info?: { headers?: boolean; max_payload?: number };
  subscribe(
    subject: string,
    opts: { queue?: string; callback: (err: Error | null, msg: NatsMsg) => void },
  ): NatsSubscription;
  publish(
    subject: string,
    data: string | Uint8Array,
    opts?: { reply?: string; headers?: NatsHeaders },
  ): void;
  flush(): Promise<void>;
  drain(): Promise<void>;
  close(): Promise<void>;
  isClosed(): boolean;
  status(): AsyncIterable<NatsStatus>;
}

export interface NatsPackage {
  connect(options: object): Promise<NatsConnection>;
  headers(): NatsHeaders;
  createInbox(prefix?: string): string;
}

let loaded: Promise<NatsPackage> | undefined;

/** Imports `@nats-io/transport-node` (once), or throws an error saying to install it. */
export function loadNats(): Promise<NatsPackage> {
  return (loaded ??= (async () => {
    try {
      // An optional peer: only the NATS transport needs it.
      // @ts-ignore optional peer, may not be installed
      return (await import('@nats-io/transport-node')) as NatsPackage;
    } catch (error) {
      loaded = undefined;
      throw new Error(
        'The NATS transport needs @nats-io/transport-node: bun add @nats-io/transport-node',
        { cause: error },
      );
    }
  })());
}

/** Connects with the options as nats.js takes them, minus the transport's own. */
export async function openNats(options: NatsTransportOptions): Promise<NatsConnection> {
  const nats = await loadNats();
  const {
    queue: _queue,
    headers: _headers,
    maxHeld: _maxHeld,
    holdTimeout: _holdTimeout,
    confirm: _confirm,
    ...connectOptions
  } = options;

  return nats.connect({
    ...connectOptions,
    servers: options.servers ?? process.env.NATS_URL ?? NATS_DEFAULT_URL,
  });
}

/**
 * Headers for nats.js' publish: `extra` (a `MsgHdrs` keeps its repeated values, a plain
 * object is copied), then `defaults` where `extra` didn't set them. Undefined when none.
 */
export function toNatsHeaders(
  nats: NatsPackage,
  extra: unknown,
  defaults?: Record<string, string>,
): NatsHeaders | undefined {
  const hasDefaults = defaults !== undefined && Object.keys(defaults).length > 0;

  if (!hasDefaults && (typeof extra !== 'object' || extra === null)) return undefined;

  const out = nats.headers();

  if (isNatsHeaders(extra)) {
    for (const key of extra.keys()) for (const value of extra.values(key)) out.append(key, value);
  } else if (typeof extra === 'object' && extra !== null) {
    for (const [key, value] of Object.entries(extra)) out.set(key, String(value));
  }

  if (hasDefaults)
    for (const [key, value] of Object.entries(defaults)) if (!out.has(key)) out.set(key, value);

  return out;
}

function isNatsHeaders(value: unknown): value is NatsHeaders {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as NatsHeaders).keys === 'function' &&
    typeof (value as NatsHeaders).values === 'function'
  );
}

/** What nats.js threw, as an Error. */
export const asError = (error: unknown): Error =>
  error instanceof Error ? error : new Error(String(error));

/** A publish that failed, as the RpcConnectionError the caller gets. */
export const publishError = (error: unknown): RpcConnectionError =>
  error instanceof RpcConnectionError
    ? error
    : new RpcConnectionError(`Could not publish: ${asError(error).message}`, { cause: error });
