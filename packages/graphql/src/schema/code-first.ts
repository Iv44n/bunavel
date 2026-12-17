import type { GraphQLFieldConfig, GraphQLNamedType } from 'graphql';
import { GraphQLObjectType, GraphQLSchema, isInterfaceType } from '../utils/peers';
import { getTypeDef, objectTypeClasses } from '../decorators/type.decorators';
import type { ExploredResolvers, RootKind } from '../graphql.explorer';
import type { GraphQLModuleOptions } from '../interfaces/graphql-module-options.interface';
import { TypeFactory, type ResolvedField } from './type-factory';
import { ancestors } from './type-helpers';

const ROOT_NAMES: Record<RootKind, string> = {
  query: 'Query',
  mutation: 'Mutation',
  subscription: 'Subscription',
};

/** The schema the decorated classes and resolvers describe (code-first). */
export function buildCodeFirstSchema(
  explored: ExploredResolvers,
  options: GraphQLModuleOptions,
): GraphQLSchema {
  const extra = new Map<Function, ResolvedField[]>();

  for (const [of, fields] of explored.fields) {
    if (typeof of === 'string') {
      throw new Error(
        `@Resolver('${of}') names a type, which only works with typeDefs/typePaths (schema-first); code-first, pass the class: @Resolver(() => ${of})`,
      );
    }

    extra.set(of, fields);
  }

  const factory = new TypeFactory(extra);

  const root = (kind: RootKind): GraphQLObjectType | undefined => {
    const fields = explored.root[kind];

    if (fields.length === 0) return undefined;

    return new GraphQLObjectType({
      name: ROOT_NAMES[kind],
      fields: () => Object.fromEntries(fields.map((f) => [f.name, rootField(factory, f)])),
    });
  };

  const query = root('query');

  if (!query)
    throw new Error(
      'GraphQLModule: the schema has no Query field. Add a @Query() method to a @Resolver() provider',
    );

  const orphans = (options.orphanedTypes ?? []).map((cls) => factory.objectTypeOf(cls));
  const config = {
    query,
    mutation: root('mutation'),
    subscription: root('subscription'),
    types: orphans as GraphQLNamedType[],
  };
  const first = new GraphQLSchema(config);
  // Object types reached only through an interface they implement are added too.
  const implementations = implementersOf(first, factory);

  if (implementations.length === 0) return first;

  return new GraphQLSchema({ ...config, types: [...orphans, ...implementations] });
}

function rootField(factory: TypeFactory, f: ResolvedField): GraphQLFieldConfig<unknown, unknown> {
  if (!f.type) throw new Error(`${f.where}: needs a type, e.g. @Query(() => [Recipe])`);

  return {
    type: factory.output(f.type, f.options.nullable, f.where),
    args: factory.args(f.params, f.where),
    description: f.options.description,
    deprecationReason: f.options.deprecationReason,
    extensions: { complexity: f.options.complexity },
    ...f.config,
  };
}

/** @ObjectType classes (not abstract) implementing an interface class the schema uses. */
function implementersOf(schema: GraphQLSchema, factory: TypeFactory): GraphQLNamedType[] {
  const typeMap = schema.getTypeMap();
  const interfaces = new Set<Function>();

  // Interfaces in the schema, by the class that declared them (names may repeat across apps).
  for (const type of factory.built) {
    if (isInterfaceType(type) && typeMap[type.name] === type) {
      const cls = factory.classOf(type);

      if (cls) interfaces.add(cls);
    }
  }

  if (interfaces.size === 0) return [];

  const out: GraphQLNamedType[] = [];

  for (const cls of objectTypeClasses) {
    const def = getTypeDef(cls);

    if (!def || def.isAbstract) continue;

    if (implementedClasses(cls).some((i) => interfaces.has(i))) {
      const type = factory.objectTypeOf(cls);

      if (typeMap[type.name] !== type) out.push(type);
    }
  }

  return out;
}

/** The interface classes a class implements: listed in `implements`, or extended. */
function implementedClasses(cls: Function): Function[] {
  const out: Function[] = [...(getTypeDef(cls)?.implements?.() ?? [])];

  for (const c of ancestors(cls)) {
    const def = getTypeDef(c);

    if (def?.kind === 'interface') out.push(c);

    if (def?.implements) out.push(...def.implements());
  }

  return out;
}
