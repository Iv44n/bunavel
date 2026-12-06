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
};

/**
 * What every handler ctx shares, whatever its route types: accept this in
 * helpers that should work with both `Context` (guards) and `Ctx<...>` (handlers).
 */
export type RequestContext = Omit<Context, 'params' | 'query' | 'body' | 'files'>;
