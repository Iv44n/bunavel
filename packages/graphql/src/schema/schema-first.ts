import { resolve } from 'node:path';
import type { GraphQLFieldResolver, GraphQLSchema } from 'graphql';
import {
  buildASTSchema,
  concatAST,
  isInterfaceType,
  isObjectType,
  isScalarType,
  isUnionType,
  parse,
  Source,
} from '../utils/peers';
import { typeNameOf, type ExploredResolvers, type RootKind } from '../graphql.explorer';
import type { GraphQLContext } from '../interfaces/graphql-context.interface';
import type { GraphQLModuleOptions } from '../interfaces/graphql-module-options.interface';
import type { ResolvedField } from './type-factory';

/** The SDL of `typeDefs` and every file `typePaths` matches, as named sources. */
export async function loadTypeDefs(options: GraphQLModuleOptions): Promise<Source[]> {
  const sources: Source[] = [];
  const defs = options.typeDefs === undefined ? [] : [options.typeDefs].flat();

  defs.forEach((sdl, i) => sources.push(new Source(sdl, `typeDefs[${i}]`)));

  for (const pattern of options.typePaths ?? []) {
    const glob = new Bun.Glob(pattern);
    const files: string[] = [];

    for await (const file of glob.scan({ cwd: process.cwd(), onlyFiles: true })) files.push(file);

    if (files.length === 0)
      throw new Error(`GraphQLModule: typePaths '${pattern}' matches no files`);

    // Sorted, so the schema (and its printed SDL) doesn't depend on directory order.
    for (const file of files.sort()) {
      const path = resolve(process.cwd(), file);

      sources.push(new Source(await Bun.file(path).text(), path));
    }
  }

  if (sources.length === 0) throw new Error('GraphQLModule: typeDefs or typePaths found no SDL');

  return sources;
}

const SCALAR_KEYS = [
  'serialize',
  'parseValue',
  'parseLiteral',
  'coerceOutputValue',
  'coerceInputValue',
  'coerceInputLiteral',
  'valueToLiteral',
] as const;

/**
 * Builds the schema from SDL (type extensions included) and binds resolvers by name:
 * @Query/@Mutation/@Subscription to the root types' fields, @ResolveField to the fields of
 * the type @Resolver() names, and `resolvers` (scalars, `__resolveType`, plain functions).
 * A resolver method for a field the SDL doesn't have fails boot.
 */
export function buildSchemaFirst(
  sources: Source[],
  explored: ExploredResolvers,
  options: GraphQLModuleOptions,
): GraphQLSchema {
  const schema = buildASTSchema(concatAST(sources.map((s) => parse(s))));
  const roots: Record<RootKind, string | undefined> = {
    query: schema.getQueryType()?.name,
    mutation: schema.getMutationType()?.name,
    subscription: schema.getSubscriptionType()?.name,
  };

  for (const kind of ['query', 'mutation', 'subscription'] as const) {
    for (const f of explored.root[kind]) {
      const typeName = roots[kind];

      if (!typeName) throw new Error(`${f.where}: the SDL has no ${kind} type`);

      bind(schema, typeName, f);
    }
  }

  for (const [of, fields] of explored.fields)
    for (const f of fields) bind(schema, typeNameOf(of), f);

  for (const [name, impl] of Object.entries(options.resolvers ?? {})) {
    const type = schema.getType(name);

    if (!type) throw new Error(`GraphQLModule resolvers: the SDL has no type '${name}'`);

    if (isScalarType(impl)) {
      if (!isScalarType(type))
        throw new Error(`GraphQLModule resolvers: '${name}' is not a scalar`);

      const target = type as unknown as Record<string, unknown>;

      for (const key of SCALAR_KEYS)
        target[key] = (impl as unknown as Record<string, unknown>)[key];

      continue;
    }

    for (const [key, value] of Object.entries(impl)) {
      if (key === '__resolveType') {
        if (!isInterfaceType(type) && !isUnionType(type))
          throw new Error(
            `GraphQLModule resolvers: ${name}.__resolveType, but '${name}' is not an interface or union`,
          );

        const fn = value as (value: unknown, context: GraphQLContext) => string | undefined;

        type.resolveType = (v, context) => fn(v, context as GraphQLContext);
        continue;
      }

      if (typeof value !== 'function')
        throw new Error(`GraphQLModule resolvers: ${name}.${key} must be a function`);

      const field = fieldOf(schema, name, key, `resolvers.${name}.${key}`);

      field.resolve = value as GraphQLFieldResolver<unknown, unknown>;
    }
  }

  return schema;
}

function fieldOf(schema: GraphQLSchema, typeName: string, name: string, where: string) {
  const type = schema.getType(typeName);

  if (!type) throw new Error(`${where}: the SDL has no type '${typeName}'`);

  if (!isObjectType(type) && !isInterfaceType(type))
    throw new Error(`${where}: '${typeName}' is not an object type`);

  const field = type.getFields()[name];

  if (!field) throw new Error(`${where}: the SDL has no field ${typeName}.${name}`);

  return field;
}

function bind(schema: GraphQLSchema, typeName: string, f: ResolvedField): void {
  const field = fieldOf(schema, typeName, f.name, f.where);

  if (f.config.resolve) field.resolve = f.config.resolve;

  if (f.config.subscribe) field.subscribe = f.config.subscribe;

  if (f.options.complexity !== undefined)
    (field as { extensions: object }).extensions = {
      ...field.extensions,
      complexity: f.options.complexity,
    };
}
