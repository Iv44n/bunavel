import type { ServerWebSocket, WebSocketHandler } from 'bun';
import type { StandardSchemaV1 } from '@bunavel/core';
import { HttpException, ValidationException } from '../http/exceptions';
import { WsClient, type SocketData } from './client';
import type { GatewayOptions, MessageDef } from './decorators';
import type { WsServer } from './server';
import type { OnGatewayConnection, OnGatewayDisconnect, OnGatewayDrain, WsCtx } from './types';

type MessageHandler = (ctx: WsCtx<StandardSchemaV1 | undefined>) => unknown;

/** Bun's default per-message limit. */
export const DEFAULT_MAX_PAYLOAD = 16 * 1024 * 1024;

export interface CompiledGateway {
  name: string;
  /** Enforced per gateway; Bun is configured with the largest limit of all gateways. */
  maxPayloadLength: number;
  handlers: Map<string, { fn: MessageHandler; schema: StandardSchemaV1 | undefined }>;
  onConnect: ((client: WsClient) => unknown) | undefined;
  onDisconnect: ((client: WsClient, code: number, reason: string) => unknown) | undefined;
  onDrain: ((client: WsClient) => unknown) | undefined;
  /** Options Bun only takes for the whole server (see serverWideOptions). */
  shared: Pick<GatewayOptions, SharedOption>;
}

/** Gateway options that Bun applies to every connection of the server, not per gateway. */
type SharedOption = 'backpressureLimit' | 'closeOnBackpressureLimit' | 'perMessageDeflate';
const SHARED_OPTIONS: readonly SharedOption[] = [
  'backpressureLimit',
  'closeOnBackpressureLimit',
  'perMessageDeflate',
];

/**
 * A comparable form of a shared option. perMessageDeflate is normalized per Bun's docs:
 * `true` means `{ compress: 'shared', decompress: 'shared' }`, `false` disables both, and
 * per direction `true`/`false` mean `'shared'`/`'disable'`.
 */
function canonical(key: SharedOption, value: unknown): string {
  if (key !== 'perMessageDeflate') return JSON.stringify(value);
  const side = (v: unknown) => (v === true ? 'shared' : v === false ? 'disable' : (v ?? 'default'));
  if (typeof value === 'boolean') return JSON.stringify([side(value), side(value)]);
  const { compress, decompress } = value as { compress?: unknown; decompress?: unknown };
  return JSON.stringify([side(compress), side(decompress)]);
}

/**
 * Bun takes one websocket handler per server, so these options can't differ between
 * gateways. Each is taken from whichever gateways set it; two gateways setting different
 * values is a boot error rather than one silently winning.
 */
export function serverWideOptions(
  gateways: CompiledGateway[],
): Pick<WebSocketHandler<SocketData>, SharedOption> {
  const out: Pick<WebSocketHandler<SocketData>, SharedOption> = {};
  for (const key of SHARED_OPTIONS) {
    let from: CompiledGateway | undefined;
    for (const gw of gateways) {
      const value = gw.shared[key];
      if (value === undefined) continue;
      if (!from) {
        from = gw;
        continue;
      }
      if (canonical(key, value) !== canonical(key, from.shared[key])) {
        throw new Error(
          `@WebSocketGateway ${from.name} and ${gw.name} set different ${key} values ` +
            `(${JSON.stringify(from.shared[key])} vs ${JSON.stringify(value)}). Bun applies ${key} ` +
            'to the whole server, so set it on one gateway or give them all the same value',
        );
      }
    }
    if (from) Object.assign(out, { [key]: from.shared[key] });
  }
  return out;
}

function hasMethod<K extends string>(
  obj: object,
  key: K,
): obj is Record<K, (...args: never[]) => unknown> {
  return typeof (obj as Record<string, unknown>)[key] === 'function';
}

export function compileGateway(
  instance: object,
  messages: MessageDef[],
  options: GatewayOptions = {},
): CompiledGateway {
  const handlers: CompiledGateway['handlers'] = new Map();
  const record = instance as Record<string | symbol, unknown>;
  for (const m of messages) {
    const fn = record[m.key];
    if (typeof fn !== 'function')
      throw new Error(`${instance.constructor.name}.${String(m.key)} is not a method`);
    if (handlers.has(m.event))
      throw new Error(`Duplicate @SubscribeMessage('${m.event}') in ${instance.constructor.name}`);
    handlers.set(m.event, { fn: fn.bind(instance) as MessageHandler, schema: m.schema });
  }
  return {
    name: instance.constructor.name,
    maxPayloadLength: options.maxPayloadLength ?? DEFAULT_MAX_PAYLOAD,
    handlers,
    onConnect: hasMethod(instance, 'handleConnection')
      ? (c) => (instance as OnGatewayConnection).handleConnection(c)
      : undefined,
    onDisconnect: hasMethod(instance, 'handleDisconnect')
      ? (c, code, reason) => (instance as OnGatewayDisconnect).handleDisconnect(c, code, reason)
      : undefined,
    onDrain: hasMethod(instance, 'handleDrain')
      ? (c) => (instance as OnGatewayDrain).handleDrain(c)
      : undefined,
    shared: {
      backpressureLimit: options.backpressureLimit,
      closeOnBackpressureLimit: options.closeOnBackpressureLimit,
      perMessageDeflate: options.perMessageDeflate,
    },
  };
}

function exceptionPayload(error: unknown): { status: 'error'; message: string; issues?: unknown } {
  if (error instanceof ValidationException)
    return { status: 'error', message: 'Validation failed', issues: error.issues };
  if (error instanceof HttpException) return { status: 'error', message: error.message };
  return { status: 'error', message: 'Internal server error' };
}

function parse(raw: string | Buffer): { event: string; data: unknown } | undefined {
  try {
    const msg: unknown = JSON.parse(typeof raw === 'string' ? raw : raw.toString());
    if (
      typeof msg === 'object' &&
      msg !== null &&
      typeof (msg as { event?: unknown }).event === 'string'
    ) {
      return msg as { event: string; data: unknown };
    }
  } catch {}
  return undefined;
}

function validate(schema: StandardSchemaV1, value: unknown): unknown {
  const unwrap = (r: StandardSchemaV1.Result<unknown>) => {
    if (r.issues) {
      throw new ValidationException(
        r.issues.map((i) => ({
          in: 'body' as const,
          path: (i.path ?? []).map((p) => String(typeof p === 'object' ? p.key : p)).join('.'),
          message: i.message,
        })),
      );
    }
    return r.value;
  };
  const result = schema['~standard'].validate(value);
  return result instanceof Promise ? result.then(unwrap) : unwrap(result);
}

/** The single Bun `websocket` handler; dispatches to the connection's gateway. */
export interface WebSocketRuntime {
  handler: WebSocketHandler<SocketData>;
  /** Close every open connection (used on shutdown so server.stop() can finish). */
  closeAll(code: number, reason: string): void;
}

export function createWebSocketHandler(
  gateways: CompiledGateway[],
  server: WsServer,
  onUnhandled: (error: unknown, where: string) => void,
): WebSocketRuntime {
  const open = new Set<WsClient>();
  let closing = false;
  const bunLimit = gateways.length
    ? Math.max(...gateways.map((g) => g.maxPayloadLength))
    : undefined;
  const fail = (client: WsClient, error: unknown, where: string) => {
    if (!(error instanceof HttpException)) onUnhandled(error, where);
    client.send('exception', exceptionPayload(error));
  };

  const run = (client: WsClient, gw: CompiledGateway, event: string, data: unknown) => {
    const handler = gw.handlers.get(event);
    if (!handler) {
      client.send('exception', { status: 'error', message: `Unknown event "${event}"` });
      return;
    }
    const where = `${gw.name} @SubscribeMessage('${event}')`;
    const call = (value: unknown) => {
      const out = handler.fn({ client, event, data: value, server });
      if (out instanceof Promise) {
        out
          .then((v) => v !== undefined && client.send(event, v))
          .catch((e: unknown) => fail(client, e, where));
      } else if (out !== undefined) {
        client.send(event, out);
      }
    };
    try {
      if (!handler.schema) return call(data);
      const validated = validate(handler.schema, data);
      if (validated instanceof Promise)
        validated.then(call).catch((e: unknown) => fail(client, e, where));
      else call(validated);
    } catch (error) {
      fail(client, error, where);
    }
  };

  const handler: WebSocketHandler<SocketData> = {
    ...serverWideOptions(gateways),
    maxPayloadLength: bunLimit,
    open(ws: ServerWebSocket<SocketData>) {
      // An upgrade that finished after shutdown began (e.g. behind a slow async guard):
      // close without ever "connecting", so no handleConnection/handleDisconnect pair fires.
      if (closing) {
        ws.close(1001, 'Server shutting down');
        return;
      }
      const client = new WsClient(ws);
      ws.data.client = client;
      open.add(client);
      const gw = gateways[ws.data.gateway]!;
      if (!gw.onConnect) return;
      try {
        const r = gw.onConnect(client);
        if (r instanceof Promise) r.catch((e) => onUnhandled(e, `${gw.name}.handleConnection`));
      } catch (e) {
        onUnhandled(e, `${gw.name}.handleConnection`);
      }
    },
    message(ws: ServerWebSocket<SocketData>, raw: string | Buffer) {
      const client = ws.data.client;
      if (!client) return;
      const gw = gateways[ws.data.gateway]!;
      // Bun already enforces the largest limit; only measure for gateways with a smaller one.
      if (
        gw.maxPayloadLength < bunLimit! &&
        (typeof raw === 'string' ? Buffer.byteLength(raw) : raw.byteLength) > gw.maxPayloadLength
      ) {
        client.send('exception', {
          status: 'error',
          message: `Message exceeds ${gw.maxPayloadLength} bytes`,
        });
        ws.close(1009, 'Message too big');
        return;
      }
      const msg = parse(raw);
      if (!msg) {
        client.send('exception', {
          status: 'error',
          message: 'Expected JSON {"event": string, "data"?: any}',
        });
        return;
      }
      run(client, gw, msg.event, msg.data);
    },
    close(ws: ServerWebSocket<SocketData>, code: number, reason: string) {
      const client = ws.data.client;
      if (!client || !open.delete(client)) return;
      const gw = gateways[ws.data.gateway]!;
      if (!gw.onDisconnect) return;
      try {
        const r = gw.onDisconnect(client, code, reason);
        if (r instanceof Promise) r.catch((e) => onUnhandled(e, `${gw.name}.handleDisconnect`));
      } catch (e) {
        onUnhandled(e, `${gw.name}.handleDisconnect`);
      }
    },
  };

  // Only registered when some gateway implements handleDrain.
  if (gateways.some((g) => g.onDrain)) {
    handler.drain = (ws: ServerWebSocket<SocketData>) => {
      const client = ws.data.client;
      if (!client) return;
      const gw = gateways[ws.data.gateway]!;
      if (!gw.onDrain) return;
      try {
        const r = gw.onDrain(client);
        if (r instanceof Promise) r.catch((e) => onUnhandled(e, `${gw.name}.handleDrain`));
      } catch (e) {
        onUnhandled(e, `${gw.name}.handleDrain`);
      }
    };
  }

  return {
    handler,
    closeAll(code, reason) {
      closing = true;
      for (const client of open) client.close(code, reason);
    },
  };
}
