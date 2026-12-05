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
  /** Builds a request-scoped gateway's instance for a new connection (before onConnect). */
  prepare: ((client: WsClient) => unknown) | undefined;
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

/**
 * `target` is the gateway instance, or for a request-scoped gateway a function returning
 * the connection's instance (then methods are looked up on the class prototype).
 */
export function compileGateway(
  cls: Function,
  target: object | ((client: WsClient) => object),
  messages: MessageDef[],
  options: GatewayOptions = {},
): CompiledGateway {
  const handlers: CompiledGateway['handlers'] = new Map();
  const build = typeof target === 'function' ? target : undefined;
  // One instance per connection, built at open() and kept on the socket.
  const perConnection = build
    ? (client: WsClient) => (client.socket.data.instance ??= build(client))
    : undefined;
  const shape = (perConnection ? cls.prototype : target) as Record<string | symbol, unknown>;
  for (const m of messages) {
    const fn = shape[m.key];
    if (typeof fn !== 'function') throw new Error(`${cls.name}.${String(m.key)} is not a method`);
    if (handlers.has(m.event))
      throw new Error(`Duplicate @SubscribeMessage('${m.event}') in ${cls.name}`);
    const key = m.key;
    handlers.set(m.event, {
      fn: perConnection
        ? (ctx) => (perConnection(ctx.client) as Record<string | symbol, MessageHandler>)[key]!(ctx)
        : (fn.bind(target) as MessageHandler),
      schema: m.schema,
    });
  }
  const maxPayloadLength = options.maxPayloadLength ?? DEFAULT_MAX_PAYLOAD;
  const shared = {
    backpressureLimit: options.backpressureLimit,
    closeOnBackpressureLimit: options.closeOnBackpressureLimit,
    perMessageDeflate: options.perMessageDeflate,
  };
  if (perConnection) {
    // Hooks are checked on each connection's instance (they may be arrow-function fields).
    return {
      name: cls.name,
      maxPayloadLength,
      handlers,
      shared,
      prepare: perConnection,
      onConnect: (c) => {
        const instance = perConnection(c);
        if (hasMethod(instance, 'handleConnection'))
          return (instance as OnGatewayConnection).handleConnection(c);
      },
      onDisconnect: (c, code, reason) => {
        const instance = perConnection(c);
        if (hasMethod(instance, 'handleDisconnect'))
          return (instance as OnGatewayDisconnect).handleDisconnect(c, code, reason);
      },
      onDrain: (c) => {
        const instance = perConnection(c);
        if (hasMethod(instance, 'handleDrain')) return (instance as OnGatewayDrain).handleDrain(c);
      },
    };
  }
  return {
    name: cls.name,
    maxPayloadLength,
    handlers,
    prepare: undefined,
    onConnect: hasMethod(shape, 'handleConnection')
      ? (c) => (target as OnGatewayConnection).handleConnection(c)
      : undefined,
    onDisconnect: hasMethod(shape, 'handleDisconnect')
      ? (c, code, reason) => (target as OnGatewayDisconnect).handleDisconnect(c, code, reason)
      : undefined,
    onDrain: hasMethod(shape, 'handleDrain')
      ? (c) => (target as OnGatewayDrain).handleDrain(c)
      : undefined,
    shared,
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
        void ws.data.scope?.end();
        ws.close(1001, 'Server shutting down');
        return;
      }
      const client = new WsClient(ws);
      const gw = gateways[ws.data.gateway]!;
      if (gw.prepare) {
        try {
          gw.prepare(client);
        } catch (e) {
          // Never connected: close() then just ends the scope.
          onUnhandled(e, `${gw.name} (building the connection's instance)`);
          ws.close(1011, 'Internal error');
          return;
        }
      }
      ws.data.client = client;
      open.add(client);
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
      // A request-scoped gateway's instances live until here (after handleDisconnect).
      const scope = ws.data.scope;
      const endScope = () => void scope?.end();
      if (!client || !open.delete(client)) return endScope();
      const gw = gateways[ws.data.gateway]!;
      if (!gw.onDisconnect) return endScope();
      try {
        const r = gw.onDisconnect(client, code, reason);
        if (r instanceof Promise) {
          r.catch((e) => onUnhandled(e, `${gw.name}.handleDisconnect`)).finally(endScope);
          return;
        }
      } catch (e) {
        onUnhandled(e, `${gw.name}.handleDisconnect`);
      }
      endScope();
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
