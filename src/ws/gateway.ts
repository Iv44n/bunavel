import type { ServerWebSocket, WebSocketHandler } from 'bun';
import type { StandardSchemaV1 } from '../core/standard-schema';
import { HttpException, ValidationException } from '../http/exceptions';
import { WsClient, type SocketData } from './client';
import type { MessageDef } from './decorators';
import type { WsServer } from './server';
import type { OnGatewayConnection, OnGatewayDisconnect, WsCtx } from './types';

type MessageHandler = (ctx: WsCtx<StandardSchemaV1 | undefined>) => unknown;

export interface CompiledGateway {
  name: string;
  handlers: Map<string, { fn: MessageHandler; schema: StandardSchemaV1 | undefined }>;
  onConnect: ((client: WsClient) => unknown) | undefined;
  onDisconnect: ((client: WsClient, code: number, reason: string) => unknown) | undefined;
}

function hasMethod<K extends string>(obj: object, key: K): obj is Record<K, (...args: never[]) => unknown> {
  return typeof (obj as Record<string, unknown>)[key] === 'function';
}

export function compileGateway(instance: object, messages: MessageDef[]): CompiledGateway {
  const handlers: CompiledGateway['handlers'] = new Map();
  const record = instance as Record<string | symbol, unknown>;
  for (const m of messages) {
    const fn = record[m.key];
    if (typeof fn !== 'function') throw new Error(`${instance.constructor.name}.${String(m.key)} is not a method`);
    if (handlers.has(m.event)) throw new Error(`Duplicate @SubscribeMessage('${m.event}') in ${instance.constructor.name}`);
    handlers.set(m.event, { fn: fn.bind(instance) as MessageHandler, schema: m.schema });
  }
  return {
    name: instance.constructor.name,
    handlers,
    onConnect: hasMethod(instance, 'handleConnection') ? (c) => (instance as OnGatewayConnection).handleConnection(c) : undefined,
    onDisconnect: hasMethod(instance, 'handleDisconnect')
      ? (c, code, reason) => (instance as OnGatewayDisconnect).handleDisconnect(c, code, reason)
      : undefined,
  };
}

function exceptionPayload(error: unknown): { status: 'error'; message: string; issues?: unknown } {
  if (error instanceof ValidationException) return { status: 'error', message: 'Validation failed', issues: error.issues };
  if (error instanceof HttpException) return { status: 'error', message: error.message };
  return { status: 'error', message: 'Internal server error' };
}

function parse(raw: string | Buffer): { event: string; data: unknown } | undefined {
  try {
    const msg: unknown = JSON.parse(typeof raw === 'string' ? raw : raw.toString());
    if (typeof msg === 'object' && msg !== null && typeof (msg as { event?: unknown }).event === 'string') {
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
export function createWebSocketHandler(
  gateways: CompiledGateway[],
  server: WsServer,
  onUnhandled: (error: unknown, where: string) => void,
  options: { maxPayloadLength?: number },
): WebSocketHandler<SocketData> {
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
        out.then((v) => v !== undefined && client.send(event, v), (e) => fail(client, e, where));
      } else if (out !== undefined) {
        client.send(event, out);
      }
    };
    try {
      if (!handler.schema) return call(data);
      const validated = validate(handler.schema, data);
      if (validated instanceof Promise) validated.then(call, (e) => fail(client, e, where));
      else call(validated);
    } catch (error) {
      fail(client, error, where);
    }
  };

  return {
    maxPayloadLength: options.maxPayloadLength,
    open(ws: ServerWebSocket<SocketData>) {
      const client = new WsClient(ws);
      ws.data.client = client;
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
      const client = ws.data.client!;
      const msg = parse(raw);
      if (!msg) {
        client.send('exception', { status: 'error', message: 'Expected JSON {"event": string, "data"?: any}' });
        return;
      }
      run(client, gateways[ws.data.gateway]!, msg.event, msg.data);
    },
    close(ws: ServerWebSocket<SocketData>, code: number, reason: string) {
      const gw = gateways[ws.data.gateway]!;
      if (!gw.onDisconnect || !ws.data.client) return;
      try {
        const r = gw.onDisconnect(ws.data.client, code, reason);
        if (r instanceof Promise) r.catch((e) => onUnhandled(e, `${gw.name}.handleDisconnect`));
      } catch (e) {
        onUnhandled(e, `${gw.name}.handleDisconnect`);
      }
    },
  };
}
