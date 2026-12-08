import type { ObjectLiteral, ObjectType, RelationOptions, SelectQueryBuilder } from 'typeorm';

/** `@Unique()`'s options, as TypeORM's (not exported from its root) declares them. */
interface UniqueOptions {
  deferrable?: 'INITIALLY IMMEDIATE' | 'INITIALLY DEFERRED';
}

/** A standard decorator for a class or a member, as `legacy()` returns. */
export type StandardDecorator = (value: unknown, ctx: DecoratorContext) => void;

/*
 * The parameter lists of an overloaded function (up to 12 overloads; TypeORM's `@Column()` has
 * 12). Matching against the widest pattern first keeps every overload; a function with fewer
 * repeats some, which the union below absorbs.
 */
type Params<T> = T extends {
  (...a: infer A1): unknown;
  (...a: infer A2): unknown;
  (...a: infer A3): unknown;
  (...a: infer A4): unknown;
  (...a: infer A5): unknown;
  (...a: infer A6): unknown;
  (...a: infer A7): unknown;
  (...a: infer A8): unknown;
  (...a: infer A9): unknown;
  (...a: infer A10): unknown;
  (...a: infer A11): unknown;
  (...a: infer A12): unknown;
}
  ? A1 | A2 | A3 | A4 | A5 | A6 | A7 | A8 | A9 | A10 | A11 | A12
  : never;

/** A TypeORM decorator factory with each overload's arguments, returning a standard decorator. */
export type Adapted<F> = (...args: Params<F>) => StandardDecorator;

/**
 * TypeORM's relation decorators (`@ManyToOne()`...), keeping their entity type parameter so
 * the inverse side is typed: `@ManyToOne(() => User, (user) => user.posts)`.
 */
export type RelationDecorator = <T>(
  typeFunctionOrTarget: string | ((type?: unknown) => ObjectType<T>),
  inverseSideOrOptions?: string | ((object: T) => unknown) | RelationOptions,
  options?: RelationOptions,
) => StandardDecorator;

/** TypeORM's `@RelationId()`, keeping its entity type: `@RelationId((post: Post) => post.author)`. */
export type RelationIdDecorator = <T>(
  relation: string | ((object: T) => unknown),
  alias?: string,
  queryBuilderFactory?: (
    qb: SelectQueryBuilder<ObjectLiteral>,
  ) => SelectQueryBuilder<ObjectLiteral>,
) => StandardDecorator;

/** The columns of a `@Unique()`: names, or a function of the entity returning them. */
type UniqueFields<T> = string[] | ((object: T) => unknown[] | Record<string, number>);

/** TypeORM's `@Unique()`, with each of its forms. */
export interface UniqueDecorator {
  <T>(name: string, fields: UniqueFields<T>, options?: UniqueOptions): StandardDecorator;
  <T>(fields: UniqueFields<T>, options?: UniqueOptions): StandardDecorator;
}
