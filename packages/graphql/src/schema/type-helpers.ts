import { isThenable } from '@bunavel/core/internal';
import type { GraphQLFieldResolver, GraphQLTypeResolver } from 'graphql';
import { GraphQLEnumType } from '../utils/peers';
import { getTypeDef } from '../decorators/type.decorators';
import type { ResolveTypeFn } from '../interfaces/type-options.interface';
import { enumEntries, type EnumRecord } from './enums-and-unions';

/** The classes `cls` extends, nearest first. */
export function* ancestors(cls: Function): Generator<Function> {
  for (
    let c = Object.getPrototypeOf(cls);
    typeof c === 'function' && c !== Function.prototype;
    c = Object.getPrototypeOf(c)
  ) {
    yield c;
  }
}

/** A registered enum's GraphQL type: its keys, with their values inside resolvers. */
export function enumType(obj: object, rec: EnumRecord): GraphQLEnumType {
  return new GraphQLEnumType({
    name: rec.name,
    description: rec.description,
    values: Object.fromEntries(
      enumEntries(obj).map(([key, value]) => [
        key,
        {
          value,
          description: rec.valuesMap?.[key]?.description,
          deprecationReason: rec.valuesMap?.[key]?.deprecationReason,
        },
      ]),
    ),
  });
}

/** An interface's or union's resolveType: the custom one (class or name), else the default. */
export function typeResolver(
  custom: ResolveTypeFn | undefined,
): GraphQLTypeResolver<unknown, unknown> {
  const nameOf = (r: Function | string | undefined) =>
    typeof r === 'function' ? (getTypeDef(r)?.name ?? r.name) : r;

  if (custom) {
    return (value, context, info) => {
      const r = custom(value, context as never, info);

      return isThenable(r) ? Promise.resolve(r).then(nameOf) : nameOf(r);
    };
  }

  return (value) => defaultTypeName(value);
}

/**
 * The resolver of a field renamed with `@Field({ name })`: reads its property, and calls it
 * when it is a method (with the field's arguments, context and info, like graphql-js does).
 */
export function renamed(key: string): GraphQLFieldResolver<unknown, unknown> {
  return (source, args, context, info) => {
    const value = (source as Record<string, unknown> | null | undefined)?.[key];

    return typeof value === 'function' ? value.call(source, args, context, info) : value;
  };
}

/** `__typename`, else the nearest @ObjectType class the value is an instance of. */
export function defaultTypeName(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined;

  const typename = (value as { __typename?: unknown }).__typename;

  if (typeof typename === 'string') return typename;

  const ctor = (value as object).constructor;

  if (typeof ctor !== 'function') return undefined;

  for (const c of [ctor, ...ancestors(ctor)]) {
    const def = getTypeDef(c);

    if (def?.kind === 'object') return def.name;
  }

  return undefined;
}

/** Runs `build`, prefixing a thrown error's message with `where` (once). */
export function at<T>(where: string, build: () => T): T {
  try {
    return build();
  } catch (error) {
    if (error instanceof Error && !error.message.startsWith(where))
      error.message = `${where}: ${error.message}`;

    throw error;
  }
}
