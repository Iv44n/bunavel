import type { CtxCheck } from '@bunavel/core/internal';
import type { StandardSchemaV1 } from '@bunavel/core';
import type { Context } from '../context';
import type { UploadedFilesOf } from '../upload/upload.interface';
import type { RouteSchemas } from './route-schemas.interface';

/** Like Bun, a segment's param is named after its last ':' ('/:from-:to' → to). */
type LastColon<K extends string> = K extends `${string}:${infer R}` ? LastColon<R> : K;

type ParamKeys<P extends string> = P extends `${string}:${infer K}/${infer Rest}`
  ? LastColon<K> | ParamKeys<`/${Rest}`>
  : P extends `${string}:${infer K}`
    ? LastColon<K>
    : never;

export type PathParams<P extends string> = { [K in ParamKeys<P>]: string };

type Out<S, Fallback> = S extends StandardSchemaV1 ? StandardSchemaV1.InferOutput<S> : Fallback;

type RouteTypeKey = 'params' | 'query' | 'body' | 'headers' | 'response';

/**
 * The handler context, typed from the route path and its schemas:
 *
 *   @Get('/:id')                    → ctx.params: { id: string }
 *   @Post('/', { body: CreateUser }) → ctx.body: z.output<typeof CreateUser>
 */
export type Ctx<P extends string = string, S extends RouteSchemas = {}> = Omit<
  Context,
  'params' | 'query' | 'body' | 'files'
> & {
  readonly params: Out<S['params'], PathParams<P>>;
  readonly query: Out<S['query'], Record<string, string | undefined>>;
  readonly body: Out<S['body'], unknown>;
  readonly files: UploadedFilesOf<S['files']>;
  /**
   * Type-only, never set: the schemas this Ctx names, so a typed client (bunavel/client) can read
   * their input types (what goes on the wire) and the response schema's output. The route
   * decorators leave it out when they compare a handler's Ctx with the route (see CheckedCtx).
   */
  readonly '~schemas'?: { -readonly [K in keyof S & RouteTypeKey]: S[K] };
};

/**
 * A Ctx as the route decorators compare it with the route: without '~schemas', so a handler
 * whose Ctx names fewer schemas than the route declares (outputs unchanged) still compiles.
 * `any` and `unknown` stay as they are (CtxCheck lets them through).
 */
type CheckedCtx<C> = unknown extends C ? C : '~schemas' extends keyof C ? Omit<C, '~schemas'> : C;

/** The schema a handler's Ctx names under `K` ('headers', 'response'); never when it names none. */
type Named<C, K extends string> = unknown extends C
  ? never
  : C extends { readonly '~schemas'?: infer B }
    ? NonNullable<B> extends { [_ in K]: infer R }
      ? R
      : never
    : never;

/** Whether the schema C names under `K` is the route's own: true when it names none. */
type SameAsRoute<C, S extends RouteSchemas, K extends 'headers' | 'response'> = [
  Named<C, K>,
] extends [never]
  ? true
  : [Named<C, K>] extends [S[K]]
    ? [S[K]] extends [Named<C, K>]
      ? true
      : false
    : false;

/**
 * The route decorators' check of a handler's ctx type `C` against the route's Ctx: its outputs
 * must match exactly, and a headers or response schema it names must be the route's own (the
 * typed client reads them from there).
 */
export type RouteCtxCheck<C, Declared, S extends RouteSchemas> =
  SameAsRoute<C, S, 'headers'> extends false
    ? 'Handler ctx names another headers schema than the route'
    : SameAsRoute<C, S, 'response'> extends false
      ? 'Handler ctx names another response schema than the route'
      : CtxCheck<CheckedCtx<C>, CheckedCtx<Declared>>;

/**
 * What every handler ctx shares, whatever its route types: accept this in
 * helpers that should work with both `Context` (guards) and `Ctx<...>` (handlers).
 */
export type RequestContext = Omit<Context, 'params' | 'query' | 'body' | 'files'>;
