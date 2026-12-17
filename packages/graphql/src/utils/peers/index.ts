import { requirePeer } from '@bunavel/core/internal';
import type * as GraphQL from 'graphql';

/*
 * graphql and graphql-ws, loaded as this package loads, so an app without them fails at startup
 * naming the fix. The rest of the package imports their values from here and keeps
 * `import type` for the types; each class below is exported as a value and a type.
 */

const feature = 'bunavel/graphql';

export const {
  assertValidSchema,
  buildASTSchema,
  concatAST,
  execute,
  getNamedType,
  getOperationAST,
  isInputType,
  isInterfaceType,
  isListType,
  isNonNullType,
  isObjectType,
  isOutputType,
  isScalarType,
  isType,
  isUnionType,
  lexicographicSortSchema,
  NoSchemaIntrospectionCustomRule,
  parse,
  printSchema,
  specifiedRules,
  subscribe,
  validate,
  versionInfo,
  GraphQLBoolean,
  GraphQLFloat,
  GraphQLID,
  GraphQLInt,
  GraphQLString,
  GraphQLEnumType,
  GraphQLError,
  GraphQLInputObjectType,
  GraphQLInterfaceType,
  GraphQLList,
  GraphQLNonNull,
  GraphQLObjectType,
  GraphQLScalarType,
  GraphQLSchema,
  GraphQLUnionType,
  Kind: GraphQLKind,
  Source,
} = requirePeer(
  { feature, specifier: 'graphql', install: ['graphql', 'graphql-ws'] },
  () => require('./graphql') as typeof import('./graphql'),
);

export const { makeServer } = requirePeer(
  { feature, specifier: 'graphql-ws' },
  () => require('./graphql-ws') as typeof import('./graphql-ws'),
);

export type GraphQLEnumType = GraphQL.GraphQLEnumType;
export type GraphQLError = GraphQL.GraphQLError;
export type GraphQLInputObjectType = GraphQL.GraphQLInputObjectType;
export type GraphQLInterfaceType = GraphQL.GraphQLInterfaceType;
export type GraphQLList<T extends GraphQL.GraphQLType> = GraphQL.GraphQLList<T>;
export type GraphQLNonNull<T extends GraphQL.GraphQLNullableType> = GraphQL.GraphQLNonNull<T>;
export type GraphQLObjectType<TSource = any, TContext = any> = GraphQL.GraphQLObjectType<
  TSource,
  TContext
>;
export type GraphQLScalarType<
  TInternal = unknown,
  TExternal = TInternal,
> = GraphQL.GraphQLScalarType<TInternal, TExternal>;
export type GraphQLSchema = GraphQL.GraphQLSchema;
export type GraphQLUnionType = GraphQL.GraphQLUnionType;
export type Source = GraphQL.Source;
