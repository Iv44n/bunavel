import type {
  GraphQLFieldConfig,
  GraphQLFieldConfigArgumentMap,
  GraphQLInputType,
  GraphQLNamedType,
  GraphQLOutputType,
} from 'graphql';
import {
  GraphQLInputObjectType,
  GraphQLInterfaceType,
  GraphQLObjectType,
  GraphQLUnionType,
  isInputType,
  isOutputType,
  isType,
} from '../utils/peers';
import { getFields } from '../decorators/field.decorator';
import { getTypeDef } from '../decorators/type.decorators';
import type { ParamDef } from '../interfaces/resolver-options.interface';
import type { FieldDef, TypeDef, TypeInput, TypeRef } from '../interfaces/type-options.interface';
import { enumRegistry, isUnionRef, UNION, unthunk } from '../utils/type-input.util';
import type { UnionRef } from './enums-and-unions';
import { ancestors, at, enumType, renamed, typeResolver } from './type-helpers';
import { builtinScalar, wrapType } from './wrap-type';

/** A field contributed to an object type by a resolver method (root or @ResolveField). */
export interface ResolvedField {
  name: string;
  type: TypeInput | undefined;
  options: {
    nullable?: FieldDef['options']['nullable'];
    description?: string;
    deprecationReason?: string;
    complexity?: number;
  };
  params: ParamDef[];
  config: Pick<GraphQLFieldConfig<unknown, unknown>, 'resolve' | 'subscribe'>;
  /** `Class.method`, for error messages. */
  where: string;
}

type Kind = 'output' | 'input';

/** Builds graphql-js types from decorated classes, registered enums and unions (code-first). */
export class TypeFactory {
  private readonly types = new Map<unknown, GraphQLNamedType>();
  private readonly names = new Map<string, unknown>();

  constructor(
    /** Fields that @ResolveField methods add, by class. */
    private readonly extraFields: Map<Function, ResolvedField[]>,
  ) {}

  /** Every named type built so far. */
  get built(): GraphQLNamedType[] {
    return [...this.types.values()];
  }

  output(
    input: TypeInput,
    nullable: FieldDef['options']['nullable'],
    where: string,
  ): GraphQLOutputType {
    return at(where, () =>
      wrapType<GraphQLOutputType>(input, nullable, (ref) => {
        const type = this.named(ref, 'output');

        if (!isOutputType(type)) throw new Error(`${type.toString()} is an input type`);

        return type;
      }),
    );
  }

  input(
    input: TypeInput,
    nullable: FieldDef['options']['nullable'],
    where: string,
  ): GraphQLInputType {
    return at(where, () =>
      wrapType<GraphQLInputType>(input, nullable, (ref) => {
        const type = this.named(ref, 'input');

        if (!isInputType(type))
          throw new Error(
            `${type.toString()} is an output type; arguments take @InputType classes`,
          );

        return type;
      }),
    );
  }

  /** A method's arguments, from its @Args parameters. */
  args(params: ParamDef[], where: string): GraphQLFieldConfigArgumentMap {
    const out: GraphQLFieldConfigArgumentMap = {};

    for (const p of params) {
      if (p.kind !== 'args') continue;

      if (p.name !== undefined) {
        if (!p.type)
          throw new Error(
            `${where}: @Args('${p.name}') needs a type: @Args('${p.name}', () => String)`,
          );

        out[p.name] = {
          type: this.input(p.type, p.options.nullable, `${where} @Args('${p.name}')`),
          defaultValue: p.options.defaultValue,
          description: p.options.description,
          deprecationReason: p.options.deprecationReason,
        };
        continue;
      }

      if (!p.type) continue;

      const cls = unthunk(p.type);
      const def = typeof cls === 'function' ? getTypeDef(cls) : undefined;

      if (def?.kind !== 'args')
        throw new Error(
          `${where}: @Args(type) takes an @ArgsType class; name single arguments: @Args('id', () => ID)`,
        );

      for (const f of getFields(cls as Function)) {
        out[f.options.name ?? f.key] = this.inputField(f, `${where} ${def.name}.${f.key}`);
      }
    }

    return out;
  }

  private named(ref: TypeRef, kind: Kind): GraphQLNamedType {
    if (isType(ref)) return ref as GraphQLNamedType;

    const scalar = builtinScalar(ref);

    if (scalar) return scalar;

    const cached = this.types.get(ref);

    if (cached) return cached;

    if (enumRegistry.has(ref)) return this.register(ref, enumType(ref, enumRegistry.get(ref)!));

    if (isUnionRef(ref)) return this.register(ref, this.unionType(ref as UnionRef));

    const def = typeof ref === 'function' ? getTypeDef(ref) : undefined;

    if (!def) {
      const name = typeof ref === 'function' ? ref.name : String(ref);

      throw new Error(
        `${name} is not a GraphQL type: decorate it with @ObjectType/@InputType/@InterfaceType, register it with registerEnumType(), or use a scalar`,
      );
    }

    if (def.isAbstract)
      throw new Error(`${def.name} is abstract (isAbstract: true) and can't be used as a type`);

    const cls = ref as Function;

    if (def.kind === 'args')
      throw new Error(`${def.name} is an @ArgsType; use it as @Args(${def.name})`);

    if (def.kind === 'input') {
      if (kind === 'output')
        throw new Error(`${def.name} is an @InputType, used as an output type`);

      return this.register(cls, this.inputType(cls, def));
    }

    if (kind === 'input')
      throw new Error(`${def.name} is an output type, used as an argument; use an @InputType`);

    return this.register(
      cls,
      def.kind === 'interface' ? this.interfaceType(cls, def) : this.objectType(cls, def),
    );
  }

  /** The class a built type came from, if a class declared it. */
  classOf(type: GraphQLNamedType): Function | undefined {
    const ref = this.names.get(type.name);

    return typeof ref === 'function' && this.types.get(ref) === type ? ref : undefined;
  }

  /** Builds (and caches) an object type, for orphaned and interface-implementing types. */
  objectTypeOf(cls: Function): GraphQLObjectType {
    return this.named(cls, 'output') as GraphQLObjectType;
  }

  private register<T extends GraphQLNamedType>(ref: unknown, type: T): T {
    const other = this.names.get(type.name);

    if (other !== undefined && other !== ref)
      throw new Error(`Two different types are named '${type.name}'`);

    this.names.set(type.name, ref);
    this.types.set(ref, type);

    return type;
  }

  private objectType(cls: Function, def: TypeDef): GraphQLObjectType {
    return new GraphQLObjectType({
      name: def.name,
      description: def.description,
      interfaces: () => this.interfacesOf(cls, def),
      fields: () => this.outputFields(cls, def),
    });
  }

  private interfaceType(cls: Function, def: TypeDef): GraphQLInterfaceType {
    return new GraphQLInterfaceType({
      name: def.name,
      description: def.description,
      interfaces: () => this.interfacesOf(cls, def),
      fields: () => this.outputFields(cls, def),
      resolveType: typeResolver(def.resolveType),
    });
  }

  private unionType(ref: UnionRef): GraphQLUnionType {
    const options = ref[UNION];

    return new GraphQLUnionType({
      name: options.name,
      description: options.description,
      types: () => options.types().map((c) => this.objectTypeOf(c)),
      resolveType: typeResolver(options.resolveType),
    });
  }

  private inputType(cls: Function, def: TypeDef): GraphQLInputObjectType {
    return new GraphQLInputObjectType({
      name: def.name,
      description: def.description,
      fields: () =>
        Object.fromEntries(
          getFields(cls).map((f) => [
            f.options.name ?? f.key,
            this.inputField(f, `${def.name}.${f.key}`),
          ]),
        ),
    });
  }

  private inputField(f: FieldDef, where: string) {
    if (!f.type) throw new Error(`${where}: @Field() needs a type: @Field(() => String)`);

    return {
      type: this.input(f.type, f.options.nullable, where),
      defaultValue: f.options.defaultValue,
      description: f.options.description,
      deprecationReason: f.options.deprecationReason,
    };
  }

  private outputFields(
    cls: Function,
    def: TypeDef,
  ): Record<string, GraphQLFieldConfig<unknown, unknown>> {
    const out: Record<string, GraphQLFieldConfig<unknown, unknown>> = {};
    const declared = new Map<string, FieldDef>();

    for (const f of getFields(cls)) {
      const name = f.options.name ?? f.key;

      declared.set(name, f);
      const where = `${def.name}.${f.key}`;

      if (!f.type) throw new Error(`${where}: @Field() needs a type: @Field(() => String)`);

      const key = f.key;

      out[name] = {
        type: this.output(f.type, f.options.nullable, where),
        description: f.options.description,
        deprecationReason: f.options.deprecationReason,
        extensions: { complexity: f.options.complexity },
        // A renamed field reads its property; others use graphql-js's default resolver.
        resolve: name === key ? undefined : renamed(key),
      };
    }

    for (const extra of this.extraFieldsOf(cls)) {
      const own = declared.get(extra.name);
      const type = extra.type ?? own?.type;

      if (!type)
        throw new Error(
          `${extra.where}: @ResolveField() needs a type, or a @Field('${extra.name}') on ${def.name}`,
        );

      out[extra.name] = {
        type: this.output(
          type,
          extra.type ? extra.options.nullable : own?.options.nullable,
          extra.where,
        ),
        description: extra.options.description ?? own?.options.description,
        deprecationReason: extra.options.deprecationReason ?? own?.options.deprecationReason,
        extensions: { complexity: extra.options.complexity ?? own?.options.complexity },
        args: this.args(extra.params, extra.where),
        ...extra.config,
      };
    }

    return out;
  }

  /** @ResolveField methods for this class, or for a class (or interface) it extends. */
  private extraFieldsOf(cls: Function): ResolvedField[] {
    const out: ResolvedField[] = [];

    for (const c of [cls, ...ancestors(cls)]) {
      const own = this.extraFields.get(c);

      if (own) for (const f of own) if (!out.some((o) => o.name === f.name)) out.push(f);
    }

    return out;
  }

  /** Explicit `implements`, plus @InterfaceType classes up the class chain. */
  private interfacesOf(cls: Function, def: TypeDef): GraphQLInterfaceType[] {
    const list = new Set<Function>(def.implements?.() ?? []);

    for (const c of ancestors(cls)) {
      const parent = getTypeDef(c);

      if (parent?.kind === 'interface') list.add(c);

      if (parent?.implements) for (const i of parent.implements()) list.add(i);
    }

    return [...list].map((i) => {
      const type = this.named(i, 'output');

      if (!(type instanceof GraphQLInterfaceType))
        throw new Error(`${def.name} implements ${type.name}, which is not an @InterfaceType`);

      return type;
    });
  }
}
