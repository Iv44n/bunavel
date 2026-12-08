import type {
  GraphQLError,
  GraphQLFormattedError,
  GraphQLScalarType,
  GraphQLSchema,
  ValidationRule,
} from 'graphql';
import type { Size } from '@bunavel/http';
import type { GatewayOptions } from '@bunavel/http/ws';
import type { GraphQLContext } from './graphql-context.interface';

/** What graphql-ws's connection init brought, for `subscriptions.onConnect`. */
export interface SubscriptionConnection {
  /** The `payload` of the client's ConnectionInit message (auth tokens, usually). */
  readonly connectionParams: Readonly<Record<string, unknown>> | undefined;
  /** The WebSocket upgrade request. */
  readonly req: Request;
}

export interface SubscriptionsOptions {
  /**
   * Called on the client's ConnectionInit. Return false (or throw) to refuse the
   * connection (closed with 4403 Forbidden); an object is sent back in the ack's payload.
   */
  onConnect?(
    connection: SubscriptionConnection,
  ): boolean | Record<string, unknown> | void | Promise<boolean | Record<string, unknown> | void>;
  /** How long a client may take to send ConnectionInit, in ms (default 3000). */
  connectionInitWaitTimeout?: number;
  /**
   * Which browser origins may open the socket; the same choices as a gateway's `origin`,
   * and the same default, `'same-host'`.
   */
  origin?: GatewayOptions['origin'];
}

/** Implementations bound by type name in schema-first mode (and for code-first scalars). */
export type SchemaResolvers = Record<
  string,
  | GraphQLScalarType
  | {
      /** Picks the object type of an interface or union value. */
      __resolveType?: (value: unknown, context: GraphQLContext) => string | undefined;
      [field: string]: unknown;
    }
>;

export interface GraphQLModuleOptions {
  /** The endpoint: POST and GET queries, the IDE page and WebSocket subscriptions (default '/graphql'). */
  path?: string;

  // ------------------------------------------------------------------ code first
  /**
   * Write the generated schema's SDL to this file at boot (`true`: `schema.gql` in the working
   * directory). Code-first only; schema-first apps already have theirs.
   */
  autoSchemaFile?: string | boolean;
  /** Sort types and fields alphabetically in the generated schema. */
  sortSchema?: boolean;
  /**
   * Object types the schema can't reach from a resolver but should include anyway. Types that
   * implement an interface in the schema are added without being listed.
   */
  orphanedTypes?: Function[];

  // ---------------------------------------------------------------- schema first
  /** SDL to build the schema from (schema-first). Combined with `typePaths`. */
  typeDefs?: string | string[];
  /**
   * Glob patterns (Bun.Glob) of `.graphql`/`.gql` files, relative to the working directory or
   * absolute (schema-first). Type extensions (`extend type Query`) across files are merged.
   */
  typePaths?: string[];
  /**
   * Scalars by name (`{ DateTime: myScalar }`) and `__resolveType` for interfaces and unions.
   * Plain field resolvers are allowed too; `@Resolver` classes bind the rest by name.
   */
  resolvers?: SchemaResolvers;
  /** Replace the schema, built either way, before it is served (add directives, wrap fields). */
  transformSchema?: (schema: GraphQLSchema) => GraphQLSchema;

  // ------------------------------------------------------------------- execution
  /** Adds properties to each operation's context (`@Context()`): `({ http }) => ({ tenant })`. */
  context?: (base: GraphQLContext) => object | Promise<object>;
  /**
   * Hide the message of errors that aren't HttpExceptions or GraphQLErrors behind
   * 'Internal server error' (they are logged through the app's onUnhandledError). Default true.
   */
  maskErrors?: boolean;
  /**
   * Run the app's global guards, interceptors and filters on `@ResolveField` methods too
   * (default false: only on queries, mutations and subscriptions). Enhancers on the resolver
   * class or the method itself always run.
   */
  fieldResolverEnhancers?: boolean;
  /** Reject operations nested deeper than this (introspection fields aren't counted). */
  maxDepth?: number;
  /** Reject operations whose cost exceeds this: one per field, or a field's `complexity`. */
  maxComplexity?: number;
  /** More validation rules, after the specified ones. */
  validationRules?: ValidationRule[];
  /** Allow introspection queries (default: unless NODE_ENV is 'production'). */
  introspection?: boolean;
  /**
   * Parsed, validated documents to keep (default 1000; 0 disables the cache). Only valid
   * documents of at most 8 KB of query text are kept.
   */
  documentCacheSize?: number;
  /** Most tokens a document may have; parsing stops past it (default 10000). */
  maxTokens?: number;
  /**
   * Largest request body (POST) and WebSocket message, in bytes or as `'1mb'` (default
   * '1mb'). Larger bodies get 413; larger messages close the socket with 1009.
   */
  maxBodySize?: Size;
  /**
   * Last say over each error sent to clients, after bunavel's mapping and masking: return
   * the error to send. `error` is graphql-js's, with `originalError` when a resolver threw.
   */
  formatError?: (formatted: GraphQLFormattedError, error: GraphQLError) => GraphQLFormattedError;

  // ------------------------------------------------------------------- transport
  /** Serve GraphiQL on a browser GET of the endpoint (default: unless NODE_ENV is 'production'). */
  graphiql?: boolean | { title?: string };
  /**
   * Subscriptions over WebSocket with the graphql-ws protocol, on the endpoint's path.
   * Default true when the schema has a Subscription type.
   */
  subscriptions?: boolean | SubscriptionsOptions;
  /** Also serve subscriptions as Server-Sent Events to `Accept: text/event-stream` requests (default true). */
  sse?: boolean;
}
