import { runDetached, runInCall, runOutsideCall, isThenable } from '@bunavel/core/internal';
import type { ServerWebSocket, WebSocketHandler } from 'bun';
import { type HeldScopes, UNTRACKED } from '../../http/compiler/held-scopes';
import { type SocketData, WsClient } from '../client';
import { WsContext } from '../context/ws-context';
import type { WsServer } from '../server';
import { BAD_ID, exceptionFrame, MALFORMED, parseInbound } from '../wire';
import { endConnectionScope } from './connection-scope';
import type { CompiledGateway } from './gateway.types';
import { ConnectionTimers } from './heartbeat';
import { serverWideOptions } from './server-wide-options';

/** The single Bun `websocket` handler; dispatches to the connection's gateway. */
export interface WebSocketRuntime {
  handler: WebSocketHandler<SocketData>;
  /** Close every open connection (used on shutdown so server.stop() can finish). */
  closeAll(code: number, reason: string): void;
  /** Settles once every handleDisconnect still running has; undefined when none is. */
  disconnects(): Promise<void> | undefined;
  /** Starts the heartbeat and idle timers, once Bun.serve is up (none leak if it throws). */
  start(): void;
}

export function createWebSocketHandler(
  gateways: CompiledGateway[],
  server: WsServer,
  onUnhandled: (error: unknown, where: string) => void,
  /** Where a closed connection's scope waits for the work its messages hold. */
  held: HeldScopes = UNTRACKED,
): WebSocketRuntime {
  const open = new Set<WsClient>();
  /** Sockets upgraded with upgradeRaw(), which handle their own frames. */
  const rawOpen = new Set<ServerWebSocket<SocketData>>();
  /** handleDisconnect hooks still running (async ones). */
  const disconnecting = new Set<Promise<unknown>>();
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
  const namespaces = gateways.map((g) => server.of(g.path));
  // One timer set per gateway with a heartbeat or idle timeout.
  const timers = gateways.map((g) =>
    ConnectionTimers.needed(g) ? new ConnectionTimers(g) : undefined,
  );
  const anyHeartbeat = gateways.some((g) => g.heartbeat !== undefined);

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

    const client = new WsClient(ws, namespaces[ws.data.gateway]!);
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
    // The namespace's own topic: emits to every client of the gateway.
    ws.subscribe(gw.path);
    timers[ws.data.gateway]?.add(client);

    if (!gw.onConnect) return;

    try {
      const r = gw.onConnect(client);

      // Any thenable is awaited (a lazy one runs), so its rejection is reported too.
      if (isThenable(r))
        Promise.resolve(r).catch((e: unknown) => onUnhandled(e, `${gw.name}.handleConnection`));
    } catch (e) {
      onUnhandled(e, `${gw.name}.handleConnection`);
    }
  };

  const closed = (ws: ServerWebSocket<SocketData>, code: number, reason: string): void => {
    const raw = ws.data.raw;

    if (raw) {
      if (rawOpen.delete(ws)) rawCall('close', () => raw.close(ws, code, reason));

      return;
    }

    const client = ws.data.client;
    // A request-scoped gateway's instances live until here (after handleDisconnect), and
    // past it while its messages' work is held.
    const scope = ws.data.scope;
    const endScope = () => endConnectionScope(held, client, scope);

    if (!client || !open.delete(client)) return endScope();

    // Its messages' calls abort: handlers still running stop at their next checkpoint.
    client._close(code);
    timers[ws.data.gateway]?.delete(client);
    const gw = gateways[ws.data.gateway]!;

    if (!gw.onDisconnect) return endScope();

    try {
      const r = gw.onDisconnect(client, code, reason);

      if (isThenable(r)) {
        // Tracked until it settles: shutdown waits for it before closing what it uses.
        const work: Promise<unknown> = Promise.resolve(r)
          .catch((e: unknown) => onUnhandled(e, `${gw.name}.handleDisconnect`))
          .finally(() => {
            disconnecting.delete(work);
            endScope();
          });

        disconnecting.add(work);

        return;
      }
    } catch (e) {
      onUnhandled(e, `${gw.name}.handleDisconnect`);
    }

    endScope();
  };

  const handler: WebSocketHandler<SocketData> = {
    ...serverWideOptions(gateways),
    maxPayloadLength: bunLimit,
    // Bun runs open() in the upgrade request's async context: what a connection starts there
    // (timers, subscriptions) would see that request's call, aborted once it ends, and log
    // with its request id and trace.
    open(ws: ServerWebSocket<SocketData>) {
      runDetached(() => opened(ws));
    },
    message(ws: ServerWebSocket<SocketData>, raw: string | Buffer) {
      const own = ws.data.raw;

      if (own) {
        rawCall('message', () => own.message(ws, raw));

        return;
      }

      const client = ws.data.client;

      if (!client) return;

      client._pingSince = undefined;
      client._idle = 0;
      const gw = gateways[ws.data.gateway]!;

      // Bun already enforces the largest limit; only measure for gateways with a smaller one.
      if (
        gw.maxPayloadLength < bunLimit! &&
        (typeof raw === 'string' ? Buffer.byteLength(raw) : raw.byteLength) > gw.maxPayloadLength
      ) {
        ws.send(
          exceptionFrame(
            { status: 'error', message: `Message exceeds ${gw.maxPayloadLength} bytes` },
            undefined,
          ),
        );
        ws.close(1009, 'Message too big');

        return;
      }

      const msg = parseInbound(raw);

      if (msg === undefined || msg === BAD_ID) {
        ws.send(exceptionFrame({ status: 'error', message: msg ?? MALFORMED }, undefined));

        return;
      }

      const compiled = gw.handlers.get(msg.event);

      if (!compiled) {
        ws.send(
          exceptionFrame({ status: 'error', message: `Unknown event "${msg.event}"` }, msg.id),
        );

        return;
      }

      const ctx = new WsContext(client, msg.event, msg.data, msg.id, server, compiled.info);

      // Messages share their connection's scope.
      if (compiled.scoped) ctx._scope = ws.data.scope;

      // Each message runs as the current call: services it reaches see its signal.
      runInCall(ctx, compiled.dispatch);
    },
    // Bun calls close() synchronously when a handler closes its own connection, inside that
    // message's (now aborted) call: handleDisconnect runs outside it, as open() does.
    close(ws: ServerWebSocket<SocketData>, code: number, reason: string) {
      runOutsideCall(() => closed(ws, code, reason));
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

    // Streamed replies waiting on backpressure go on.
    client._drain();
    const gw = gateways[ws.data.gateway]!;

    if (!gw.onDrain) return;

    try {
      const r = gw.onDrain(client);

      if (isThenable(r))
        Promise.resolve(r).catch((e: unknown) => onUnhandled(e, `${gw.name}.handleDrain`));
    } catch (e) {
      onUnhandled(e, `${gw.name}.handleDrain`);
    }
  };

  if (anyHeartbeat) {
    handler.pong = (ws: ServerWebSocket<SocketData>) => {
      const client = ws.data.client;

      if (client) client._pingSince = undefined;
    };
  }

  return {
    handler,
    start() {
      for (const t of timers) t?.start();
    },
    closeAll(code, reason) {
      closing = true;

      for (const t of timers) t?.stop();

      for (const client of open) client.close(code, reason);

      for (const ws of rawOpen) ws.close(code, reason);
    },
    disconnects() {
      if (disconnecting.size === 0) return undefined;

      return (async () => {
        // A hook may close other connections, whose hooks join the set.
        while (disconnecting.size > 0) await Promise.allSettled(disconnecting);
      })();
    },
  };
}
