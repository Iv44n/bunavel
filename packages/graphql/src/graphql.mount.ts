import { inject, ModuleRef } from '@bunavel/core';
import { Context, Mount, type Mountable, type RouteInfo } from '@bunavel/http';
import type { Server } from 'bun';
import { DEFAULT_PATH, GRAPHQL_OPTIONS } from './graphql.constants';
import { GraphQLSchemaHost } from './graphql-schema.host';
import { handleHttp, type HttpHandlerOptions } from './transport/http-handler';
import { createWsUpgrade } from './transport/ws-handler';

/**
 * Serves the endpoint on the app's Bun.serve route table: exactly `path` (and `path/`).
 * app.use() and module middleware run on HTTP requests (their Context reaches resolvers as
 * `context.http`); guards, interceptors and filters run per resolver instead. WebSocket
 * upgrades skip middleware, as on gateways.
 */
@Mount()
export class GraphQLMount implements Mountable {
  private readonly options = inject(GRAPHQL_OPTIONS);
  private readonly host = inject(GraphQLSchemaHost);
  /** This app (its container), stamped on the endpoint's RouteInfo for per-app hooks. */
  private readonly app: object = inject(ModuleRef).container;
  readonly exact = true;
  private http: HttpHandlerOptions | undefined;
  private ws: ((req: Request, server: Server<unknown>) => Response | undefined) | undefined;
  private info: RouteInfo | undefined;

  get path(): string {
    return this.options.path ?? DEFAULT_PATH;
  }

  fetch(req: Request, server: Server<unknown>, ctx?: Context): Promise<Response> {
    const info = (this.info ??= {
      controller: GraphQLMount,
      handler: 'graphql',
      method: req.method,
      path: this.path,
      metadata: new Map(),
      app: this.app,
    });
    const http = ctx ?? new Context(req as Context['req'], server, info);

    return handleHttp(this.host.engine, http, (this.http ??= this.httpOptions()));
  }

  upgrade(req: Request, server: Server<unknown>): Response | undefined {
    if (!this.host.subscriptionsEnabled)
      return new Response('GraphQL subscriptions are not enabled', { status: 400 });

    const options = this.options.subscriptions;

    this.ws ??= createWsUpgrade(
      this.host.engine,
      this.path,
      typeof options === 'object' ? options : {},
      this.app,
    );

    return this.ws(req, server);
  }

  private httpOptions(): HttpHandlerOptions {
    const graphiql = this.options.graphiql ?? process.env.NODE_ENV !== 'production';

    return {
      path: this.path,
      graphiql: graphiql
        ? { title: (typeof graphiql === 'object' && graphiql.title) || 'GraphiQL' }
        : undefined,
      subscriptions: this.host.subscriptionsEnabled,
      sse: this.options.sse !== false,
    };
  }
}
