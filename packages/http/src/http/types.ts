import type { StandardSchemaV1 } from '@bunavel/core';
import type { Class } from '@bunavel/core';
import type { Context } from './context';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS';

export interface RouteSchemas {
  body?: StandardSchemaV1;
  query?: StandardSchemaV1;
  params?: StandardSchemaV1;
  headers?: StandardSchemaV1;
}

/** Like Bun, a segment's param is named after its last ':' ('/:from-:to' → to). */
type LastColon<K extends string> = K extends `${string}:${infer R}` ? LastColon<R> : K;

type ParamKeys<P extends string> = P extends `${string}:${infer K}/${infer Rest}`
  ? LastColon<K> | ParamKeys<`/${Rest}`>
  : P extends `${string}:${infer K}`
    ? LastColon<K>
    : never;

export type PathParams<P extends string> = { [K in ParamKeys<P>]: string };

type Out<S, Fallback> = S extends StandardSchemaV1 ? StandardSchemaV1.InferOutput<S> : Fallback;

/**
 * The handler context, typed from the route path and its schemas:
 *
 *   @Get('/:id')                    → ctx.params: { id: string }
 *   @Post('/', { body: CreateUser }) → ctx.body: z.output<typeof CreateUser>
 */
export type Ctx<P extends string = string, S extends RouteSchemas = {}> = Omit<
  Context,
  'params' | 'query' | 'body'
> & {
  readonly params: Out<S['params'], PathParams<P>>;
  readonly query: Out<S['query'], Record<string, string | undefined>>;
  readonly body: Out<S['body'], unknown>;
};

/**
 * What every handler ctx shares, whatever its route types: accept this in
 * helpers that should work with both `Context` (guards) and `Ctx<...>` (handlers).
 */
export type RequestContext = Omit<Context, 'params' | 'query' | 'body'>;

export interface CanActivate {
  canActivate(ctx: Context): boolean | Promise<boolean>;
}

export interface Interceptor {
  /** Onion-style: code before `next()` runs on the way in, after it on the way out. */
  intercept(ctx: Context, next: () => Promise<unknown>): unknown;
}

export interface ExceptionFilter<E = unknown> {
  catch(error: E, ctx: Context): unknown;
}

export type Enhancer<T> = Class<T> | T;
