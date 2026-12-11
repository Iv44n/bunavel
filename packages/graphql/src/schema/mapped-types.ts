import type { Class } from '@bunavel/core';
import { getFields } from '../decorators/field.decorator';
import { FIELDS } from '../graphql.constants';
import type { FieldDef } from '../interfaces/type-options.interface';

/** A member's descriptor on `cls`'s prototype chain (a getter or method), if any. */
function protoMember(cls: Function, key: string): PropertyDescriptor | undefined {
  for (let p = cls.prototype; p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
    const d = Object.getOwnPropertyDescriptor(p, key);

    if (d) return d;
  }

  return undefined;
}

/**
 * A class that carries `fields` as its @Field declarations, with no GraphQL type of its own.
 * Extend it and decorate the subclass:
 *
 *   @InputType() class UpdateRecipe extends PartialType(NewRecipe) {}
 *
 * Getters and methods behind the kept fields are copied from the sources' prototypes, so
 * `@Field` getters keep resolving. Constructors and property initializers are not: instances
 * start empty, like any value a resolver builds itself.
 */
function derive(name: string, fields: FieldDef[], sources: Function[]): Class {
  const cls = { [name]: class {} }[name]!;
  const meta: Record<PropertyKey, unknown> = Object.create(null);

  meta[FIELDS] = fields;
  Object.defineProperty(cls, Symbol.metadata, { value: meta, configurable: true });

  for (const f of fields) {
    // The last source wins, as its field declaration does (IntersectionType).
    for (const source of [...sources].reverse()) {
      const d = protoMember(source, f.key);

      if (d) {
        Object.defineProperty(cls.prototype, f.key, d);
        break;
      }
    }
  }

  return cls;
}

/** Partial nullability for a list keeps its items nullable if they were. */
const partial = (nullable: FieldDef['options']['nullable']) =>
  nullable === 'items' || nullable === 'itemsAndList' ? 'itemsAndList' : true;

/** The fields of `base`, all nullable (optional, for an input). */
export function PartialType<T extends Class>(base: T): Class<Partial<InstanceType<T>>> {
  return derive(
    `Partial${base.name}`,
    getFields(base).map((f) => ({
      ...f,
      options: { ...f.options, nullable: partial(f.options.nullable) },
    })),
    [base],
  ) as Class<Partial<InstanceType<T>>>;
}

/** Only the listed fields of `base`. */
export function PickType<T extends Class, K extends keyof InstanceType<T> & string>(
  base: T,
  keys: readonly K[],
): Class<Pick<InstanceType<T>, K>> {
  const keep = new Set<string>(keys);

  return derive(
    `Pick${base.name}`,
    getFields(base).filter((f) => keep.has(f.key)),
    [base],
  ) as Class<Pick<InstanceType<T>, K>>;
}

/** The fields of `base` except the listed ones. */
export function OmitType<T extends Class, K extends keyof InstanceType<T> & string>(
  base: T,
  keys: readonly K[],
): Class<Omit<InstanceType<T>, K>> {
  const drop = new Set<string>(keys);

  return derive(
    `Omit${base.name}`,
    getFields(base).filter((f) => !drop.has(f.key)),
    [base],
  ) as Class<Omit<InstanceType<T>, K>>;
}

/** The fields of both classes (`b`'s declaration wins for a field in both). */
export function IntersectionType<A extends Class, B extends Class>(
  a: A,
  b: B,
): Class<InstanceType<A> & InstanceType<B>> {
  const fromB = getFields(b);
  const names = new Set(fromB.map((f) => f.key));

  return derive(
    `${a.name}${b.name}`,
    [...getFields(a).filter((f) => !names.has(f.key)), ...fromB],
    [a, b],
  ) as Class<InstanceType<A> & InstanceType<B>>;
}
