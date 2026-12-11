import { isType } from 'graphql';
import type { TypeInput, TypeRef } from '../interfaces/type-options.interface';

/** Objects registerEnumType() registered, with their options. */
export const enumRegistry = new WeakMap<object, { name: string; description?: string }>();

/** Marks what createUnionType() returns. */
export const UNION = Symbol.for('bunavel:graphql:union');

export const isUnionRef = (value: unknown): boolean =>
  typeof value === 'object' && value !== null && UNION in value;

/** A plain function, not a class or a constructor like String: a thunk. */
export const isThunk = (value: unknown): value is () => TypeRef =>
  typeof value === 'function' && !Object.hasOwn(value, 'prototype');

/**
 * Whether a decorator argument is a type rather than an options object: an array, a
 * function or class, a graphql-js type, a registered enum or a union.
 */
export function isTypeInput(value: unknown): value is TypeInput {
  if (typeof value === 'function' || Array.isArray(value)) return true;

  if (typeof value !== 'object' || value === null) return false;

  return isType(value) || enumRegistry.has(value) || isUnionRef(value);
}

/** Evaluates a thunk (once per call) and returns the type it stands for. */
export const unthunk = (input: TypeInput): TypeRef => (isThunk(input) ? input() : input);
