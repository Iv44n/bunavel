import type { Class, ModuleRef } from '@bunavel/core';
import { bindEnhancer, isScoped } from '@bunavel/core/internal';
import { compileRoute } from '../http/compiler/compile-route';
import { NO_RESPONSE } from '../http/compiler/response';
import type { RouteInfo } from '../http/context';
import { cancelsOnDisconnect } from '../http/decorators/cancel-on-disconnect.decorator';
import { type EnhancerDef, getEnhancers } from '../http/decorators/enhancer.decorator';
import type { ErrorMapper } from '../http/error-mapping/error-mapper.interface';
import type { CanActivate } from '../http/interfaces/can-activate.interface';
import type { Enhancer } from '../http/interfaces/enhancer.interface';
import type { ExceptionFilter } from '../http/interfaces/exception-filter.interface';
import type { Routes } from '../http/router/router';
import { bindFilter, bindGuard } from '../http/scope';
import type { SocketData, WsClient } from '../ws/client';
import type { WsContext } from '../ws/context/ws-context';
import { getMessages } from '../ws/decorators/subscribe-message.decorator';
import { getGateway } from '../ws/decorators/web-socket-gateway.decorator';
import { compileGateway } from '../ws/gateway/compile-gateway';
import type { MessageDef } from '../ws/interfaces/gateway-options.interface';
import { originPolicy } from '../ws/origin-policy';
import { markUpgradeRoute } from '../ws/upgrade-routes';
import { compileMessage } from '../ws/pipeline/compile-message';
import type {
  CompiledMessage,
  WsExceptionFilter,
  WsGuard,
  WsInterceptor,
  WsStep,
} from '../ws/pipeline/pipeline.types';
import type { ApplicationConfig } from './application-config';
import { joinPath } from '../utils/join-path';
import type { RoutePaths } from './route-paths';
import type { RouteRegistry } from './route-registry';

const KIND_NAMES: Record<string, string> = {
  guard: 'Guards',
  interceptor: 'Interceptors',
  filter: 'Filters',
};

const wsGuard = (mod: ModuleRef, item: unknown): WsGuard =>
  bindEnhancer<WsGuard, WsContext>(mod, item as Enhancer<WsGuard>, (get) => ({
    canActivate: (ctx) => get(ctx).canActivate(ctx),
  }));

const wsInterceptor = (mod: ModuleRef, item: unknown): WsInterceptor =>
  bindEnhancer<WsInterceptor, WsContext>(mod, item as Enhancer<WsInterceptor>, (get) => ({
    intercept: (ctx, next) => get(ctx).intercept(ctx, next),
  }));

const wsFilter = (mod: ModuleRef, item: unknown): WsExceptionFilter =>
  bindEnhancer<WsExceptionFilter, WsContext>(
    mod,
    item as Enhancer<WsExceptionFilter>,
    (get, cls) => ({
      catch: (error, ctx) => get(ctx).catch(error, ctx),
      // Filter selection reads @Catch() types from the instance's constructor.
      constructor: cls,
    }),
  );

/**
 * Compiles a gateway: its upgrade route (global guards, class guards unless `classGuards` is
 * 'messages', class and global filters, the origin check) and each `@SubscribeMessage`
 * handler's own pipeline (method guards, class guards with `classGuards` 'messages' or 'both',
 * class and method interceptors and filters, plus the app's globals with `inheritAppConfig`,
 * whose guards follow `classGuards`).
 */
export class GatewayExplorer {
  constructor(
    private readonly config: ApplicationConfig,
    private readonly registry: RouteRegistry,
    private readonly paths: RoutePaths,
  ) {}

  compile(mod: ModuleRef, gatewayClass: Class, routes: Routes, mappers: ErrorMapper[]): void {
    const def = getGateway(gatewayClass)!;
    // The global prefix applies to the upgrade path (unless excluded); versions don't.
    const path = this.paths.gatewayPath(def.path);

    this.registry.gatewayPaths.push({ path, written: joinPath(def.path) });
    const enhancers = getEnhancers(gatewayClass);
    const classDefs = enhancers.filter((e) => e.key === undefined);
    const pick = (defs: EnhancerDef[], kind: EnhancerDef['kind']) =>
      defs.filter((d) => d.kind === kind).flatMap((d) => d.items);
    // A request-scoped gateway gets one instance per connection, built in the upgrade
    // request's scope (the same instances its guards saw), which lives until the socket closes.
    const binding = mod.binding(gatewayClass as Class<object>);
    const inherit = def.options.inheritAppConfig === true;
    const classGuards = def.options.classGuards ?? 'upgrade';
    // Class-level guards (and inherited global ones) on messages, and class-level on the upgrade.
    const guardMessages = classGuards !== 'upgrade';
    const guardUpgrade = classGuards !== 'messages';
    const messages = getMessages(gatewayClass);
    const handlerKeys = new Set(messages.map((m) => m.key));
    // A method-level enhancer elsewhere (handleConnection...) would never run: refuse it.
    const stray = enhancers.find(
      (e) => e.key !== undefined && e.kind !== 'metadata' && !handlerKeys.has(e.key),
    );

    if (stray) {
      throw new Error(
        `${gatewayClass.name}.${String(stray.key)}: method-level @Use${KIND_NAMES[stray.kind]}() only applies to @SubscribeMessage handlers. ` +
          'Put it on the gateway class to run it on the upgrade request.',
      );
    }

    let messagesScoped = false;
    // Read once, outside the per-message loop: a compiled build reads these fields through a lookup.
    const { globalGuards, globalInterceptors, globalFilters } = this.config;
    const cancelDefault = this.config.cancelOnDisconnect;

    const compileOne = (m: MessageDef, step: WsStep): CompiledMessage => {
      const methodDefs = enhancers.filter((e) => e.key === m.key);
      const guards = [
        ...(inherit && guardMessages ? globalGuards : []),
        ...(guardMessages ? pick(classDefs, 'guard') : []),
        ...pick(methodDefs, 'guard'),
      ].map((e) => wsGuard(mod, e));
      const interceptors = [
        ...(inherit ? globalInterceptors : []),
        ...pick(classDefs, 'interceptor'),
        ...pick(methodDefs, 'interceptor'),
      ].map((e) => wsInterceptor(mod, e));
      const filters = [
        ...pick(methodDefs, 'filter'),
        ...pick(classDefs, 'filter'),
        ...(inherit ? globalFilters : []),
      ].map((e) => wsFilter(mod, e));
      const info: RouteInfo = {
        controller: gatewayClass,
        handler: String(m.key),
        method: 'MESSAGE',
        path: m.event,
        app: mod.container,
        metadata: new Map([
          ...pick(classDefs, 'metadata'),
          ...pick(methodDefs, 'metadata'),
        ] as Array<[unknown, unknown]>),
      };
      const scoped =
        binding.scoped ||
        guards.some(isScoped) ||
        interceptors.some(isScoped) ||
        filters.some(isScoped);

      if (scoped) messagesScoped = true;

      const where = `${gatewayClass.name} @SubscribeMessage('${m.event}')`;

      return compileMessage({
        info,
        handler: step,
        schema: m.schema,
        guards,
        interceptors,
        filters,
        report: (error) => console.error(`[bunavel] Unhandled error in ${where}:`, error),
        cancelOnDisconnect: cancelsOnDisconnect(info.metadata, cancelDefault),
        scoped,
      });
    };

    const index =
      this.registry.gateways.push(
        compileGateway(
          gatewayClass,
          path,
          binding.scoped
            ? (client: WsClient) => binding.get(client.socket.data.scope!)
            : binding.instance,
          messages,
          compileOne,
          def.options,
        ),
      ) - 1;
    // The connection keeps the upgrade's scope when its instance or a message stage needs it.
    const connectionScoped = binding.scoped || messagesScoped;

    const allowOrigin = originPolicy(def.options.origin, def.path);
    // Global guards protect gateways too, so a global auth guard can't be bypassed by connecting over WebSocket.
    const guards = [
      ...this.config.globalGuards,
      ...(guardUpgrade ? pick(classDefs, 'guard') : []),
    ].map((e) => bindGuard(mod, e as Enhancer<CanActivate>));
    const filters = [...pick(classDefs, 'filter'), ...this.config.globalFilters].map((e) =>
      bindFilter(mod, e as Enhancer<ExceptionFilter>),
    );
    const metadata = new Map(pick(classDefs, 'metadata') as Array<[unknown, unknown]>);

    // The upgrade is an ordinary GET route, so guards (auth, rate limits) run on
    // the upgrade request and can reject with a normal HTTP error response.
    const info: RouteInfo = {
      controller: gatewayClass,
      handler: 'upgrade',
      method: 'GET',
      path,
      metadata,
      app: mod.container,
    };

    markUpgradeRoute(info);
    const handler = compileRoute({
      info,
      handler: (ctx) => {
        // Browsers don't apply the same-origin policy to WebSocket handshakes: check Origin
        // before upgrading so another site can't ride the user's cookies (CSWSH).
        if (allowOrigin && !allowOrigin(ctx.req))
          return new Response('Origin not allowed', { status: 403 });

        const scope = connectionScoped ? ctx._scope : undefined;
        const data: SocketData = {
          gateway: index,
          client: undefined,
          state: ctx.state,
          url: ctx.req.url,
          req: ctx.req,
          user: ctx.user,
          scope,
        };

        if (!ctx.server.upgrade(ctx.req, { data }))
          return new Response('Expected a WebSocket upgrade', { status: 426 });

        // The connection owns the scope now; it ends when the socket closes.
        if (scope) scope.detached = true;

        return NO_RESPONSE;
      },
      schemas: undefined,
      guards,
      interceptors: [],
      filters,
      onUnhandled: this.config.onUnhandled,
      instrumentation: this.config.instrumentation,
      held: this.config.held,
      mappers,
      scoped: connectionScoped || guards.some(isScoped) || filters.some(isScoped),
    });
    const slot = (routes[path] ??= {});

    if (slot.GET)
      throw new Error(`Gateway ${gatewayClass.name} conflicts with an existing GET ${path} route`);

    slot.GET = handler;
    this.registry.record(
      { method: 'GET', path, controller: gatewayClass.name, handler: 'websocket' },
      { kind: 'gateway', controller: gatewayClass, guards, metadata },
    );
  }
}
