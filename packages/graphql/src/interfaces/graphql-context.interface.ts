import type { Context } from '@bunavel/http';
import type { Loader, LoaderDef } from '../utils/loader';

/**
 * Each operation's context: what `@Context()` gives a resolver and `ctx.context` an enhancer.
 * Add your own properties with the module's `context` option, and type them by merging:
 *
 *   declare module '@bunavel/graphql' { interface GraphQLContext { tenant: string } }
 */
export interface GraphQLContext {
  /** The HTTP request (for a subscription over WebSocket, the upgrade request). */
  readonly req: Request;
  /** The request's HTTP Context: `user`, `state`, `requestId`, headers and cookies. */
  readonly http: Context;
  /** A WebSocket subscription's ConnectionInit payload; undefined over HTTP. */
  readonly connectionParams: Readonly<Record<string, unknown>> | undefined;
  /** This operation's instance of a loader: one batch and one cache per request. */
  loader<K, V>(def: LoaderDef<K, V>): Loader<K, V>;
}
