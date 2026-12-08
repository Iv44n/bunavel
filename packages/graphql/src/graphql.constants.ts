import { InjectionToken } from '@bunavel/core';
import type { GraphQLModuleOptions } from './interfaces/graphql-module-options.interface';

/** The options given to `GraphQLModule.forRoot()`. */
export const GRAPHQL_OPTIONS = new InjectionToken<GraphQLModuleOptions>('GRAPHQL_OPTIONS');

/** Class metadata: what kind of GraphQL type a class declares (@ObjectType, @InputType...). */
export const TYPE_DEF = Symbol.for('bunavel:graphql:type');
/** Class metadata: the @Field list (inherited lists are copied on first write). */
export const FIELDS = Symbol.for('bunavel:graphql:fields');
/** Class metadata: what @Resolver() resolves. */
export const RESOLVER = Symbol.for('bunavel:graphql:resolver');
/** Class metadata: @Query, @Mutation, @Subscription and @ResolveField methods. */
export const OPERATIONS = Symbol.for('bunavel:graphql:operations');
/** Class metadata: @Args, @Parent, @Context and @Info, per method, in application order. */
export const PARAMS = Symbol.for('bunavel:graphql:params');

/** The subprotocol of graphql-ws (the GraphQL over WebSocket protocol). */
export const GRAPHQL_TRANSPORT_WS = 'graphql-transport-ws';

/** The default endpoint. */
export const DEFAULT_PATH = '/graphql';

/** Parsed and validated documents kept per schema. */
export const DOCUMENT_CACHE_SIZE = 1000;
