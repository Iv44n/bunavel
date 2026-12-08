import type { GraphQLResolveInfo, GraphQLType } from 'graphql';
import type { GraphQLContext } from './graphql-context.interface';

/**
 * What a field's or argument's type is given as: a class decorated with @ObjectType,
 * @InputType or @InterfaceType, `String`, `Number` (Float), `Boolean`, `Date` (DateTime),
 * a scalar (`ID`, `Int`, `Float`, any GraphQLScalarType), an enum from registerEnumType(),
 * a union from createUnionType(), any graphql-js type, or a one-element array for a list.
 */
export type TypeRef = Function | GraphQLType | object | readonly [TypeRef];

/** A TypeRef, or a function returning one (for types declared later in the file). */
export type TypeInput = TypeRef | (() => TypeRef);

/**
 * `true`: the value may be null. `'items'`: the list's items may be null (the list may not).
 * `'itemsAndList'`: both.
 */
export type Nullable = boolean | 'items' | 'itemsAndList';

export interface BaseTypeOptions {
  nullable?: Nullable;
  description?: string;
}

export interface FieldOptions extends BaseTypeOptions {
  /** The field's name in the schema (default: the property name). */
  name?: string;
  deprecationReason?: string;
  /** An input field's default value. */
  defaultValue?: unknown;
  /** This field's cost for `maxComplexity` (default 1). */
  complexity?: number;
  /** The type, when not given as the first argument. */
  type?: TypeInput;
}

/** Resolves an interface's or union's value to its object type: a class or a type name. */
export type ResolveTypeFn = (
  value: unknown,
  context: GraphQLContext,
  info: GraphQLResolveInfo,
) => Function | string | undefined | Promise<Function | string | undefined>;

export interface ObjectTypeOptions {
  description?: string;
  /** Interfaces it implements, besides @InterfaceType classes it extends. */
  implements?: () => Function[];
  /** Keep it out of the schema: a base class that only shares fields. */
  isAbstract?: boolean;
}

export interface InterfaceTypeOptions extends ObjectTypeOptions {
  resolveType?: ResolveTypeFn;
}

export interface InputTypeOptions {
  description?: string;
  isAbstract?: boolean;
}

/** What @ObjectType, @InputType, @ArgsType and @InterfaceType record. */
export interface TypeDef {
  kind: 'object' | 'input' | 'args' | 'interface';
  name: string;
  description?: string;
  implements?: () => Function[];
  isAbstract?: boolean;
  resolveType?: ResolveTypeFn;
}

/** What @Field records. */
export interface FieldDef {
  /** The property (or getter, or method) name. */
  key: string;
  type: TypeInput | undefined;
  options: FieldOptions;
}
