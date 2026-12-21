import { ownList, readMeta } from '@bunavel/core/internal';
import type { Class } from '@bunavel/core';
import { ROUTES } from '../http.constants';
import type { Ctx, RouteCtxCheck } from '../interfaces/ctx.interface';
import type { HttpMethod } from '../interfaces/http-method.interface';
import type { RouteSchemas } from '../interfaces/route-schemas.interface';
import type { SseOptions } from '../sse/sse.interface';

export type RouteDef = {
  method: HttpMethod;
  path: string;
  key: string | symbol;
  schemas: RouteSchemas | undefined;
  /** Set by @Sse(). */
  sse?: SseOptions;
};

function route(method: HttpMethod) {
  // The returned decorator constrains the decorated method's signature, so a
  // handler whose `ctx` type doesn't match the path/schemas is a compile error.
  return <const P extends string = '', const S extends RouteSchemas = {}>(path?: P, schemas?: S) =>
    <This, C>(
      _value: (this: This, ctx: C) => unknown,
      ctx: ClassMethodDecoratorContext<This, (this: This, ctx: C) => unknown>,
    ): RouteCtxCheck<C, Ctx<P, S>, S> => {
      ownList<RouteDef>(ctx.metadata, ROUTES).push({
        method,
        path: path ?? '',
        key: ctx.name,
        schemas,
      });

      return undefined as RouteCtxCheck<C, Ctx<P, S>, S>;
    };
}

export const Get = route('GET');
export const Post = route('POST');
export const Put = route('PUT');
export const Patch = route('PATCH');
export const Delete = route('DELETE');
export const Head = route('HEAD');
export const Options = route('OPTIONS');

export function getRoutes(target: Class): RouteDef[] {
  return readMeta<RouteDef[]>(target, ROUTES) ?? [];
}
