import { Context, type RouteInfo } from '@bunavel/http';
import { originPolicy, upgradeRaw, type RawSocketHandler } from '@bunavel/http/internal';
import type { Server } from 'bun';
import type { GraphQLError } from 'graphql';
import { makeServer } from 'graphql-ws';
import type { GraphQLEngine } from '../execution/graphql-engine';
import { GRAPHQL_TRANSPORT_WS } from '../graphql.constants';
import type { SubscriptionsOptions } from '../interfaces/graphql-module-options.interface';

/** Per connection: the upgrade request's Context and the connection's abort signal. */
interface Extra {
  http: Context;
  signal: AbortSignal;
}

/**
 * Subscriptions (and queries and mutations) over WebSocket with the graphql-ws protocol
 * (`graphql-transport-ws`), on the app's own Bun WebSocket handler. graphql-ws's `makeServer`
 * runs the protocol (ConnectionInit, ping/pong, Subscribe, Next, Complete); bunavel parses
 * and validates through the shared document cache, builds the context and formats results
 * as over HTTP. Returns the mount's `upgrade` handler.
 */
export function createWsUpgrade(
  engine: GraphQLEngine,
  path: string,
  options: SubscriptionsOptions,
  /** The app (its container), stamped on the subscriptions' RouteInfo for per-app hooks. */
  app?: object,
): (req: Request, server: Server<unknown>) => Response | undefined {
  const allowOrigin = originPolicy(options.origin, path, `GraphQL subscriptions at '${path}'`);
  const info: RouteInfo = {
    controller: createWsUpgrade,
    handler: 'subscriptions',
    method: 'GET',
    path,
    metadata: new Map(),
    app,
  };
  const onConnect = options.onConnect;
  const formatErrors = (errors: readonly GraphQLError[], http: Context) =>
    engine.format({ errors }, http).errors ?? [];

  const server = makeServer<Record<string, unknown> | undefined, Extra>({
    connectionInitWaitTimeout: options.connectionInitWaitTimeout ?? 3000,
    onConnect: onConnect
      ? async (ctx) => {
          try {
            return await onConnect({
              connectionParams: ctx.connectionParams ?? undefined,
              req: ctx.extra.http.req,
            });
          } catch {
            // Refused: graphql-ws closes with 4403 Forbidden.
            return false;
          }
        }
      : undefined,
    onSubscribe: async (ctx, _id, payload) => {
      const planned = engine.plan({
        query: payload.query,
        variables: payload.variables,
        operationName: payload.operationName,
      });

      if (!planned.ok) return planned.errors;

      try {
        const context = await engine.context(ctx.extra.http, ctx.connectionParams ?? undefined);

        return planned.args(context, ctx.extra.signal);
      } catch (error) {
        // The `context` option threw: an Error message for this operation (mapped, masked).
        return [engine.toGraphQLError(error)];
      }
    },
    // graphql-ws sends these as the Error message: map them like any result's errors.
    onError: (ctx, _id, _payload, errors) => formatErrors(errors, ctx.extra.http),
    onNext: (ctx, _id, _payload, _args, result) => engine.format(result, ctx.extra.http),
  });

  return (req, bunServer) => {
    if (allowOrigin && !allowOrigin(req))
      return new Response('Origin not allowed', { status: 403 });

    const offered = (req.headers.get('sec-websocket-protocol') ?? '')
      .split(',')
      .map((p) => p.trim());
    // Without the subprotocol graphql-ws closes the socket with 4406 right after it opens.
    const protocol = offered.includes(GRAPHQL_TRANSPORT_WS) ? GRAPHQL_TRANSPORT_WS : '';
    const http = new Context(req as Context['req'], bunServer, info);
    const scope = engine.enterScope(http);
    const abort = new AbortController();
    let closed: ((code?: number, reason?: string) => Promise<void>) | undefined;
    let deliver: ((data: string) => Promise<void>) | undefined;
    const report = (error: unknown) => engine.reportError(error, http);
    const handler: RawSocketHandler = {
      open(ws) {
        closed = server.opened(
          {
            protocol,
            send: (data) => {
              ws.sendText(data);
            },
            close: (code, reason) => ws.close(code, reason),
            onMessage: (cb) => {
              deliver = cb;
            },
          },
          { http, signal: abort.signal },
        );
      },
      message(ws, data) {
        // Bun's own limit is the largest of every socket's; this endpoint's applies here.
        const size = typeof data === 'string' ? Buffer.byteLength(data) : data.byteLength;

        if (size > engine.maxBodySize) {
          ws.close(1009, 'Message too big');

          return;
        }

        deliver?.(typeof data === 'string' ? data : data.toString()).catch((error: unknown) => {
          // The connection closed mid-operation (graphql 17 rejects the aborted execution):
          // nobody is waiting, and nothing went wrong.
          if (abort.signal.aborted) return;

          // Never leave the client waiting on an operation that will not answer.
          report(error);
          ws.close(4500, 'Internal server error');
        });
      },
      close(_ws, code, reason) {
        // graphql-ws returns the open subscriptions first; then operations still executing
        // are cancelled (graphql-js rejects their abort listeners, which is expected here).
        Promise.resolve(closed?.(code, reason))
          .catch(report)
          .finally(() => {
            try {
              abort.abort();
            } catch {}

            // Work an aborted resolver left running holds the upgrade request's scope.
            if (scope) engine.held.endWhenSettled(http, () => void scope.end());
            else engine.held.track(http); // close() still waits for that work
          });
      },
    };
    const headers = protocol ? { 'sec-websocket-protocol': protocol } : undefined;

    if (upgradeRaw(bunServer, req, handler, headers)) return undefined;

    void scope?.end();

    return new Response('Expected a WebSocket upgrade', { status: 426 });
  };
}
