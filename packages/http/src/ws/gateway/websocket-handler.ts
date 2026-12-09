import type { StandardSchemaV1 } from '@bunavel/core';
import { runOutsideCall } from '@bunavel/core/internal';
import type { ServerWebSocket, WebSocketHandler } from 'bun';
import { HttpException } from '../../http/exceptions/http.exception';
import { ValidationException } from '../../http/exceptions/validation.exception';
import { type SocketData, WsClient } from '../client';
import type { WsServer } from '../server';
import type { CompiledGateway } from './gateway.types';
import { serverWideOptions } from './server-wide-options';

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
  /** Sockets upgraded with upgradeRaw(), which handle their own frames. */
  const rawOpen = new Set<ServerWebSocket<SocketData>>();
  let closing = false;
  const rawCall = (where: string, fn: () => void) => {
    try {
      fn();
    } catch (e) {
      onUnhandled(e, `a WebSocket ${where} handler`);
    }
  };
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

  const opened = (ws: ServerWebSocket<SocketData>): void => {
    const raw = ws.data.raw;
    if (raw) {
      if (closing) {
        // Never opened for its handler, but it may hold resources (a request scope): its
        // close runs now, since Bun's close event won't reach it (it isn't in rawOpen).
        ws.close(1001, 'Server shutting down');
        rawCall('close', () => raw.close(ws, 1001, 'Server shutting down'));
        return;
      }
      rawOpen.add(ws);
      rawCall('open', () => raw.open(ws));
      return;
    }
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
  };

  const handler: WebSocketHandler<SocketData> = {
    ...serverWideOptions(gateways),
    maxPayloadLength: bunLimit,
    // Bun runs open() in the upgrade request's async context: what a connection starts there
    // (timers, subscriptions) would see that request's call, aborted once it ends.
    open(ws: ServerWebSocket<SocketData>) {
      runOutsideCall(() => opened(ws));
    },
    message(ws: ServerWebSocket<SocketData>, raw: string | Buffer) {
      const own = ws.data.raw;
      if (own) {
        rawCall('message', () => own.message(ws, raw));
        return;
      }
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
      const raw = ws.data.raw;
      if (raw) {
        if (rawOpen.delete(ws)) rawCall('close', () => raw.close(ws, code, reason));
        return;
      }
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

  handler.drain = (ws: ServerWebSocket<SocketData>) => {
    const raw = ws.data.raw;
    if (raw) {
      if (raw.drain) rawCall('drain', () => raw.drain!(ws));
      return;
    }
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

  return {
    handler,
    closeAll(code, reason) {
      closing = true;
      for (const client of open) client.close(code, reason);
      for (const ws of rawOpen) ws.close(code, reason);
    },
  };
}
