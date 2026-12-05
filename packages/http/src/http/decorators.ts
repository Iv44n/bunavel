import { ownList, readMeta } from '@bunavel/core/internal';
import type { CtxCheck } from '@bunavel/core/internal';
import type { Server } from 'bun';
import type { Class } from '@bunavel/core';
import type {
  CanActivate,
  Ctx,
  Enhancer,
  ExceptionFilter,
  HttpMethod,
  Interceptor,
  RouteSchemas,
} from './types';
import { checkSseOptions, type SseOptions, type SseSource } from './sse';

const CONTROLLER = Symbol.for('bunavel:controller');
const ROUTES = Symbol.for('bunavel:routes');
const ENHANCERS = Symbol.for('bunavel:enhancers');
const CATCH = Symbol.for('bunavel:catch');
const MOUNT = Symbol.for('bunavel:mount');

/** A provider that serves a whole path prefix with a fetch-style handler. See @Mount(). */
export interface Mountable {
  /** Path prefix to serve; null disables the mount (for config-driven mounts). */
  readonly path: string | null;
  /** Serve only `path` and `path/`, not what's under it (like `app.mount(path, fetch, { exact: true })`). */
  readonly exact?: boolean;
  /** `server` is Bun's (a stand-in under `app.handle()`), e.g. for `server.timeout(req, 0)`. */
  fetch(req: Request, server: Server<unknown>): Response | Promise<Response>;
}

/**
 * Mark a provider as a mount: its `fetch` serves every method under `path`
 * and `path/*` (e.g. an auth server or a Hono app). Controller routes that
 * are more specific still win. Mounts bypass guards, interceptors and filters:
 * the mounted handler owns its own request handling.
 */
export function Mount() {
  return (_target: Class<Mountable>, ctx: ClassDecoratorContext) => {
    ctx.metadata[MOUNT] = true;
  };
}

export function isMount(target: Function): boolean {
  return readMeta<boolean>(target, MOUNT) === true;
}

export type RouteDef = {
  method: HttpMethod;
  path: string;
  key: string | symbol;
  schemas: RouteSchemas | undefined;
  /** Set by @Sse(). */
  sse?: SseOptions;
};

type EnhancerKind = 'guard' | 'interceptor' | 'filter' | 'metadata';
export type EnhancerDef = {
  /** undefined = applies to the whole class */
  key: string | symbol | undefined;
  kind: EnhancerKind;
  items: unknown[];
};

export function Controller(prefix = '') {
  return (_target: Class, ctx: ClassDecoratorContext) => {
    ctx.metadata[CONTROLLER] = prefix;
  };
}

function route(method: HttpMethod) {
  // The returned decorator constrains the decorated method's signature, so a
  // handler whose `ctx` type doesn't match the path/schemas is a compile error.
  return <const P extends string = '', const S extends RouteSchemas = {}>(path?: P, schemas?: S) =>
    <This, C>(
      _value: (this: This, ctx: C) => unknown,
      ctx: ClassMethodDecoratorContext<This, (this: This, ctx: C) => unknown>,
    ): CtxCheck<C, Ctx<P, S>> => {
      ownList<RouteDef>(ctx.metadata, ROUTES).push({
        method,
        path: path ?? '',
        key: ctx.name,
        schemas,
      });
      return undefined as CtxCheck<C, Ctx<P, S>>;
    };
}

export const Get = route('GET');
export const Post = route('POST');
export const Put = route('PUT');
export const Patch = route('PATCH');
export const Delete = route('DELETE');
export const Head = route('HEAD');
export const Options = route('OPTIONS');

/**
 * A GET route streaming Server-Sent Events (Nest's `@Sse()`). The handler returns an async
 * generator (or any iterable, or a promise of one); each value becomes an event: strings and
 * JSON as `data:`, objects with a `data` key as full messages (`event`, `id`, `retry`).
 * Guards, interceptors and middleware run as on any route, before the stream starts.
 *
 *   @Sse('/ticks', { keepAlive: 15_000 })
 *   async *ticks(ctx: Ctx<'/ticks'>) {
 *     for (let i = 0; !ctx.signal.aborted; i++) { yield { data: { i }, event: 'tick' }; await Bun.sleep(1000); }
 *   }
 */
export function Sse<const P extends string = '', const S extends RouteSchemas & SseOptions = {}>(
  path?: P,
  options?: S,
) {
  return <This, C>(
    _value: (this: This, ctx: C) => SseSource | Response | Promise<SseSource | Response>,
    ctx: ClassMethodDecoratorContext<
      This,
      (this: This, ctx: C) => SseSource | Response | Promise<SseSource | Response>
    >,
  ): CtxCheck<C, Ctx<P, SchemasOf<S>>> => {
    const { keepAlive, retry, ...schemas } = options ?? {};
    checkSseOptions({ keepAlive, retry });
    ownList<RouteDef>(ctx.metadata, ROUTES).push({
      method: 'GET',
      path: path ?? '',
      key: ctx.name,
      schemas,
      sse: { keepAlive, retry },
    });
    return undefined as CtxCheck<C, Ctx<P, SchemasOf<S>>>;
  };
}

/** The route-schema part of @Sse() options (the SSE settings don't affect `ctx`). */
type SchemasOf<S> = Omit<S, keyof SseOptions>;

type ClassOrMethodContext = ClassDecoratorContext | ClassMethodDecoratorContext;

function enhancer(kind: EnhancerKind, items: unknown[]) {
  return (_target: unknown, ctx: ClassOrMethodContext) => {
    ownList<EnhancerDef>(ctx.metadata, ENHANCERS).push({
      key: ctx.kind === 'class' ? undefined : ctx.name,
      kind,
      items,
    });
  };
}

export const UseGuards = (...guards: Enhancer<CanActivate>[]) => enhancer('guard', guards);
export const UseInterceptors = (...interceptors: Enhancer<Interceptor>[]) =>
  enhancer('interceptor', interceptors);
export const UseFilters = (...filters: Enhancer<ExceptionFilter>[]) => enhancer('filter', filters);

/** Attach arbitrary metadata, readable by guards via `ctx.route.metadata.get(key)`. */
export const SetMetadata = <V>(key: unknown, value: V) => enhancer('metadata', [[key, value]]);

/** Mark an exception filter with the error types it handles (none = catch all). */
export function Catch(...types: Class<Error>[]) {
  return (_target: Class, ctx: ClassDecoratorContext) => {
    ctx.metadata[CATCH] = types;
  };
}

export function getControllerPrefix(target: Class): string | undefined {
  return readMeta<string>(target, CONTROLLER);
}

export function getRoutes(target: Class): RouteDef[] {
  return readMeta<RouteDef[]>(target, ROUTES) ?? [];
}

export function getEnhancers(target: Class): EnhancerDef[] {
  return readMeta<EnhancerDef[]>(target, ENHANCERS) ?? [];
}

export function getCatchTypes(target: Function): Class<Error>[] {
  return readMeta<Class<Error>[]>(target, CATCH) ?? [];
}
