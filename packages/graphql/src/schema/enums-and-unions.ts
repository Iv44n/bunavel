import type { Class } from '@bunavel/core';
import { enumRegistry, UNION } from '../utils/type-input.util';
import type { ResolveTypeFn } from '../interfaces/type-options.interface';

export interface EnumTypeOptions<E extends object> {
  name: string;
  description?: string;
  /** Per value: `{ ADMIN: { description: '...', deprecationReason: '...' } }`. */
  valuesMap?: Partial<Record<keyof E, { description?: string; deprecationReason?: string }>>;
}

/** What the enum registry keeps per enum. */
export interface EnumRecord {
  name: string;
  description?: string;
  valuesMap?: Record<string, { description?: string; deprecationReason?: string } | undefined>;
}

/**
 * Makes a TypeScript enum (or a plain `as const` object) a GraphQL enum, so fields can use
 * it: `@Field(() => Role)`. Resolvers see the enum's values; the schema shows its keys.
 *
 *   enum Role { Admin = 'admin', Member = 'member' }
 *   registerEnumType(Role, { name: 'Role' });
 */
export function registerEnumType<E extends object>(
  enumObject: E,
  options: EnumTypeOptions<E>,
): void {
  if (!options?.name) throw new Error('registerEnumType(): a name is required');

  enumRegistry.set(enumObject, options as EnumRecord);
}

/** The enum's GraphQL values: its keys, without the reverse mappings of numeric enums. */
export function enumEntries(enumObject: object): Array<[string, unknown]> {
  return Object.entries(enumObject).filter(([key]) => Number.isNaN(Number(key)));
}

export interface UnionOptions<T extends readonly Class[]> {
  name: string;
  description?: string;
  /** The member object types (a function, so they may be declared later). */
  types: () => T;
  /** Picks a value's member; by default its class, or its `__typename`, decides. */
  resolveType?: ResolveTypeFn;
}

/** What createUnionType() returns: use it as a type, `@Field(() => SearchResult)`. */
export interface UnionRef<T = unknown> {
  readonly [UNION]: UnionOptions<readonly Class[]>;
  /** Type-only: the TypeScript type of the union's values. */
  readonly __type?: T;
}

/**
 * A union of object types.
 *
 *   const SearchResult = createUnionType({ name: 'SearchResult', types: () => [Book, Author] as const });
 *   @Query(() => [SearchResult]) search() {}
 */
export function createUnionType<const T extends readonly Class[]>(
  options: UnionOptions<T>,
): UnionRef<InstanceType<T[number]>> {
  if (!options?.name) throw new Error('createUnionType(): a name is required');

  if (typeof options.types !== 'function')
    throw new Error(`createUnionType('${options.name}'): types must be a function, () => [A, B]`);

  return { [UNION]: options as UnionOptions<readonly Class[]> };
}
