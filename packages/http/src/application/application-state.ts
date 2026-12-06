import type { Server } from 'bun';
import type { Container } from '@bunavel/core/internal';
import type { ModuleRef } from '@bunavel/core';
import type { BunHandler } from '../http/compiler/compiler.types';
import type { createErrorHandler } from '../http/compiler/error-handler';
import type { Context } from '../http/context';
import type { ErrorMapper } from '../http/error-mapping/error-mapper.interface';
import type { HtmlDef } from '../http/html/html.interface';
import type { CanActivate } from '../http/interfaces/can-activate.interface';
import type { Enhancer } from '../http/interfaces/enhancer.interface';
import type { ExceptionFilter } from '../http/interfaces/exception-filter.interface';
import type { Interceptor } from '../http/interfaces/interceptor.interface';
import type { MiddlewareItem } from '../http/middleware/middleware.interface';
import type { Router, Routes } from '../http/router/router';
import type { StaticDef } from '../http/static/static.interface';
import type { RouteDefinition, RouteEntry } from '../interfaces/route-definition.interface';
import { SHUTDOWN_CONTROLLER } from '../shutdown/shutdown.constants';
import { notFound } from '../utils/not-found';
import type { CompiledGateway } from '../ws/gateway/gateway.types';
import type { WebSocketRuntime } from '../ws/gateway/websocket-handler';
import type { HtmlRoute, MiddlewarePlan, MountDef } from './application.types';

const NO_GUARDS: readonly CanActivate[] = [];
const NO_METADATA: ReadonlyMap<unknown, unknown> = new Map();

export abstract class ApplicationState {
  protected readonly globalGuards: Enhancer<CanActivate>[] = [];
  protected readonly globalInterceptors: Enhancer<Interceptor>[] = [];
  protected readonly globalFilters: Enhancer<ExceptionFilter>[] = [];
  protected readonly globalMiddleware: MiddlewareItem[] = [];
  protected readonly errorMappers: ErrorMapper[] = [];
  protected defaultErrorMappings = true;
  /** Resolved at compile time: app.use() middleware, then every module's configure() groups. */
  protected middleware: MiddlewarePlan = { global: [], groups: [], pathTargeted: false };
  /** Serves unmatched requests; wraps app.use() and catch-all module middleware when there is any. */
  protected notFoundRoute: BunHandler = notFound;
  protected fallbackErrors: ReturnType<typeof createErrorHandler> | undefined;
  /** Resolved at compile time from mapErrors() and the defaults. */
  protected mappers: ErrorMapper[] = [];
  /** Some global filter is request-scoped, so 404/mount middleware chains need a scope. */
  protected fallbackScoped = false;
  protected server: Server<unknown> | undefined;
  protected routeTable: Routes | undefined;
  protected router: Router | undefined;
  protected readonly entries: RouteEntry[] = [];
  protected readonly definitions: RouteDefinition[] = [];
  protected readonly mounts: MountDef[] = [];
  protected readonly statics: StaticDef[] = [];
  protected readonly htmlPages: HtmlDef[] = [];
  /** Route keys served by an HTML page: its bundle (for listen()) and an in-process handler (for handle()). */
  protected htmlRoutes = new Map<string, HtmlRoute>();
  /** The 404 handler's last step: root-prefix static files, then the JSON 404. */
  protected notFoundLast: (ctx: Context) => Response | Promise<Response> = notFound;
  protected readonly gateways: CompiledGateway[] = [];
  protected ws: WebSocketRuntime | undefined;
  protected initializing: Promise<void> | undefined;
  protected closing: Promise<void> | undefined;
  /** How long close() waits for in-flight requests before forcing connections shut. */
  shutdownTimeout = 10_000;
  /**
   * How long close() waits for `beforeShutdown` hooks before going on with shutdown anyway
   * (logged). Default 30_000; Infinity waits forever. Keep pre-stop delays below it.
   */
  beforeShutdownTimeout = 30_000;
  onUnhandledError: (error: unknown, ctx: Context) => void = (error, ctx) => {
    const id = ctx.requestId === undefined ? '' : ` [${ctx.requestId}]`;
    console.error(
      `[bunavel] Unhandled error in ${ctx.route.method} ${ctx.route.path}${id}:`,
      error,
    );
  };

  constructor(
    protected readonly container: Container,
    protected readonly root: ModuleRef,
  ) {
    // Registered by bootstrap(): every entry point (Bunavel.create, the testing module) shares
    // it, and an app built without it fails here rather than never aborting SHUTDOWN_SIGNAL.
    this.shutdownController = root.get(SHUTDOWN_CONTROLLER) as AbortController;
  }
  protected readonly shutdownController: AbortController;

  /** Records a compiled route in routeList() and routeDefinitions(). */
  protected record(
    entry: RouteEntry,
    detail: Pick<RouteDefinition, 'kind'> & Partial<RouteDefinition>,
  ): void {
    this.entries.push(entry);
    this.definitions.push({
      method: entry.method,
      path: entry.path,
      handler: entry.handler,
      controller: undefined,
      schemas: undefined,
      guards: NO_GUARDS,
      metadata: NO_METADATA,
      ...detail,
    });
  }
}
