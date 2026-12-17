import type { GraphQLNamedType, GraphQLType } from 'graphql';
import {
  GraphQLBoolean,
  GraphQLFloat,
  GraphQLList,
  GraphQLNonNull,
  GraphQLString,
  isListType,
  isNonNullType,
} from '../utils/peers';
import type { Nullable, TypeInput, TypeRef } from '../interfaces/type-options.interface';
import { unthunk } from '../utils/type-input.util';
import { DateTime } from './scalars';

/** The scalar a JavaScript constructor stands for, if any. */
export function builtinScalar(ref: unknown): GraphQLNamedType | undefined {
  if (ref === String) return GraphQLString;

  if (ref === Number) return GraphQLFloat;

  if (ref === Boolean) return GraphQLBoolean;

  if (ref === Date) return DateTime;

  return undefined;
}

/**
 * Builds a field's or argument's type from a TypeInput: lists for arrays, non-null unless
 * `nullable` says otherwise. `named` maps the innermost ref to its type; a graphql-js type
 * that is already a list or non-null is used as given.
 */
export function wrapType<T extends GraphQLType>(
  input: TypeInput,
  nullable: Nullable | undefined,
  named: (ref: TypeRef) => T,
): T {
  const ref = unthunk(input);

  if (Array.isArray(ref)) {
    if (ref.length !== 1) throw new Error('a list type is written as a one-element array: [Type]');

    const itemsNullable = nullable === 'items' || nullable === 'itemsAndList';
    const listNullable = nullable === true || nullable === 'itemsAndList';
    // Inner lists ([[Int]]) are non-null all the way down.
    const items = wrapType(ref[0] as TypeInput, itemsNullable, named);
    const list = new GraphQLList(items);

    return (listNullable ? list : new GraphQLNonNull(list)) as unknown as T;
  }

  const base = named(ref);

  if (isNonNullType(base) || isListType(base)) return base;

  if (nullable === 'items' || nullable === 'itemsAndList')
    throw new Error(`nullable: '${nullable}' needs a list type`);

  return (nullable === true ? base : new GraphQLNonNull(base)) as unknown as T;
}
