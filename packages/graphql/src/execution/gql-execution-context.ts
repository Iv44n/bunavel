import type { RequestScope } from '@bunavel/core';
import { abortFor, CallAbort } from '@bunavel/core/internal';
import type { Context, RouteInfo, User } from '@bunavel/http';
import type { GraphQLResolveInfo } from 'graphql';
import type { GraphQLContext } from '../interfaces/graphql-context.interface';

declare module '@bunavel/http' {
  interface EnhancerContexts {
    graphql: GqlExecutionContext;
  }
}

/**
 * What guards, interceptors and filters get on a resolver, and what a resolver method with no
 * parameter decorators is called with: the field's arguments, parent, context and info, plus
 * the request's HTTP side (`req`, `headers`, `user`, `state`, `route.metadata`), read the same
 * way as on an HTTP Context. A guard written for HTTP routes (a bearer-token check, a role
 * check through `ctx.route.metadata`) therefore works on resolvers unchanged.
 *
 *   class RolesGuard implements CanActivate<GqlExecutionContext> {
 *     canActivate(ctx: GqlExecutionContext) { return ctx.user?.role === ctx.route.metadata.get(ROLE); }
 *   }
 */
export class GqlExecutionContext<
  TArgs extends Record<string, unknown> = Record<string, unknown>,
  TParent = unknown,
> {
  /**
   * The resolver call's abort state, once something needs more than the operation's signal.
   * @internal
   */
  declare _call: CallAbort | undefined;
  /** @internal The handler the pipeline calls (see markHandler). */
  declare _handlerSelf: object | undefined;
  /** @internal */
  declare _handlerKey: string | symbol | undefined;

  constructor(
    /** The field's arguments, as graphql-js coerced them. */
    readonly args: TArgs,
    /** The object whose field this is (undefined on Query, Mutation and Subscription fields). */
    readonly parent: TParent,
    /** The operation's context: what `@Context()` gives. */
    readonly context: GraphQLContext,
    readonly info: GraphQLResolveInfo,
    /**
     * The resolver, as guards read an HTTP route: `controller` is the resolver class, `handler`
     * the method, `method` 'QUERY', 'MUTATION', 'SUBSCRIPTION' or 'FIELD', `path` like
     * 'Query.recipes', and `metadata` what @SetMetadata() put on the class and method.
     */
    readonly route: RouteInfo,
  ) {}

  /** Always `'graphql'`: tells it apart from an HTTP Context or an RpcContext. */
  getType(): 'graphql' {
    return 'graphql';
  }

  /**
   * The context an enhancer received, as a GqlExecutionContext: `GqlExecutionContext.create(ctx)`
   * in an enhancer shared between transports. Throws for any other context.
   */
  static create(ctx: unknown): GqlExecutionContext {
    if (ctx instanceof GqlExecutionContext) return ctx;

    throw new TypeError('GqlExecutionContext.create(): not a GraphQL resolver context');
  }

  getArgs(): TArgs {
    return this.args;
  }

  getRoot(): TParent {
    return this.parent;
  }

  getContext(): GraphQLContext {
    return this.context;
  }

  getInfo(): GraphQLResolveInfo {
    return this.info;
  }

  /** The request's HTTP Context (the upgrade request's, for WebSocket subscriptions). */
  get http(): Context {
    return this.context.http;
  }

  get req(): Request {
    return this.context.http.req;
  }

  get headers(): Headers {
    return this.context.http.req.headers;
  }

  get cookies(): Bun.CookieMap {
    return this.context.http.cookies;
  }

  /**
   * This resolver call's one signal: aborts when the request's client goes away (for
   * WebSocket operations, when the connection closes), when an interceptor's
   * `next({ signal })` signal aborts, or when a `@Timeout` on the resolver gives up.
   * graphql-js' own execution signal is `info.getAbortSignal()` (graphql 17 only).
   */
  get signal(): AbortSignal {
    return abortFor(this, this._callAbort()).signal;
  }

  /** Whether the call was aborted (see `signal`), without building the signal. */
  get aborted(): boolean {
    const call = this._call;

    return call ? abortFor(this, call).aborted : this._baseSignal.aborted;
  }

  /** A checkpoint: throws the abort's reason if the call was aborted. */
  throwIfAborted(): void {
    const call = this._call;

    if (call) abortFor(this, call).throwIfAborted();
    else this._baseSignal.throwIfAborted();
  }

  /** @internal The request's signal (the upgrade request's, over WebSocket). */
  get _baseSignal(): AbortSignal {
    return this.context.http.req.signal;
  }

  /** @internal */
  _callAbort(): CallAbort {
    return (this._call ??= new CallAbort(this._baseSignal));
  }

  /** @internal Work an abort left running holds the HTTP request (and its RequestScope). */
  _holder(): CallAbort {
    return this.context.http._callAbort();
  }

  /** The request's user (shared by every resolver of the request). */
  get user(): User | undefined {
    return this.context.http.user;
  }

  set user(user: User | undefined) {
    this.context.http.user = user;
  }

  /** The request's state bag (shared by every resolver of the request). */
  get state(): Map<unknown, unknown> {
    return this.context.http.state;
  }

  ip(): string | undefined {
    return this.context.http.ip();
  }

  /**
   * This request's provider instances, for request-scoped resolvers and enhancers.
   * @internal
   */
  get _scope(): RequestScope | undefined {
    return this.context.http._scope;
  }
}
