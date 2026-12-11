import type { Context } from '@bunavel/http';
import type { GraphQLContext } from '../interfaces/graphql-context.interface';
import { Loader, type LoaderDef } from '../utils/loader';

/** One operation's GraphQLContext, with what the module's `context` option adds. */
/** Gives a context fresh loaders: each subscription event is resolved with its own. */
export const RESET_LOADERS = Symbol.for('bunavel:graphql:reset-loaders');

export async function createContext(
  http: Context,
  connectionParams: Readonly<Record<string, unknown>> | undefined,
  extend: ((base: GraphQLContext) => object | Promise<object>) | undefined,
): Promise<GraphQLContext> {
  // Built on the first loader() call: most operations use none.
  let loaders: Map<LoaderDef<never, unknown>, Loader<never, unknown>> | undefined;
  const context: GraphQLContext = {
    req: http.req,
    http,
    connectionParams,
    loader<K, V>(def: LoaderDef<K, V>): Loader<K, V> {
      const key = def as unknown as LoaderDef<never, unknown>;
      let loader = (loaders ??= new Map()).get(key);

      if (!loader) loaders.set(key, (loader = new Loader(key, context)));

      return loader as unknown as Loader<K, V>;
    },
  };

  Object.defineProperty(context, RESET_LOADERS, { value: () => loaders?.clear() });

  if (extend) {
    const extra = await extend(context);

    if (extra !== undefined && extra !== null) Object.assign(context, extra);
  }

  return context;
}
