/*
 * TypeORM's decorators are TypeScript's legacy ones: `(prototype, propertyName)` for a member,
 * `(constructor)` for a class. bunavel runs on standard decorators, where a member decorator
 * gets `(value, context)` and never sees the class. `legacy()` adapts one: a member decorator
 * is recorded in the class's decorator metadata and applied to the prototype by `@Entity()`
 * (or any class decorator adapted by `legacy()`), which runs after the members'.
 */

import type { Adapted, StandardDecorator } from './adapted.types';

type LegacyMember = (target: object, propertyKey: string | symbol, descriptor?: unknown) => unknown;
type AnyClass = abstract new (...args: never[]) => unknown;
type LegacyClass = (target: AnyClass) => unknown;

interface Pending {
  decorator: LegacyMember;
  key: string | symbol;
  method: boolean;
}

const PENDING = Symbol('bunavel.typeorm.pending');
const APPLIED = Symbol('bunavel.typeorm.applied');

type Meta = DecoratorMetadataObject & { [PENDING]?: Pending[]; [APPLIED]?: true };

/**
 * The member decorators recorded for a class: its own and its base classes', skipping bases
 * that were adapted classes themselves (TypeORM reads their columns from them already).
 */
function pendingOf(meta: Meta): Pending[] {
  const chain: Pending[][] = [];

  for (let m: Meta | null = meta; m; m = Object.getPrototypeOf(m) as Meta | null) {
    if (m !== meta && Object.hasOwn(m, APPLIED)) break;

    if (Object.hasOwn(m, PENDING)) chain.unshift(m[PENDING]!);
  }

  return chain.flat();
}

/** Applies the recorded member decorators to `cls`, once. */
function flush(cls: AnyClass, meta: Meta): void {
  if (Object.hasOwn(meta, APPLIED)) return;

  meta[APPLIED] = true;

  for (const { decorator, key, method } of pendingOf(meta)) {
    const proto = cls.prototype as object;

    if (method) decorator(proto, key, Object.getOwnPropertyDescriptor(proto, key));
    else decorator(proto, key);
  }
}

/**
 * Applies the member decorators recorded on `cls`, once: for a class TypeORM reads without a
 * class decorator, an embedded one (`@Column(() => Address)`).
 */
export function applyMembers(cls: unknown): void {
  // The class that owns the metadata: an undecorated subclass has none of its own, and
  // applying its parent's members to it would take them from the parent.
  let owner = cls;

  while (typeof owner === 'function' && !Object.hasOwn(owner, Symbol.metadata))
    owner = Object.getPrototypeOf(owner);

  if (typeof owner !== 'function' || owner === Function.prototype) return;

  const meta = (owner as { [Symbol.metadata]?: Meta | null })[Symbol.metadata];

  if (meta) flush(owner as AnyClass, meta);
}

/**
 * Adapts a TypeORM (legacy) decorator for use with standard decorators:
 *
 *   @legacy(BeforeInsert()) stamp() { this.createdAt = new Date(); }
 *
 * `bunavel/typeorm` exports `Entity`, `Column` and the other common ones already adapted. A
 * member decorator takes effect when the class decorator (`@Entity()`) runs, or, for an
 * embedded class, when TypeORM first reads it through `@Column(() => Embedded)`.
 */
export function legacy(decorator: LegacyMember | LegacyClass): StandardDecorator {
  return function (value: unknown, ctx: DecoratorContext): void {
    if (ctx.kind === 'class') {
      flush(value as AnyClass, ctx.metadata as Meta);
      (decorator as LegacyClass)(value as AnyClass);

      return;
    }

    if (ctx.kind !== 'field' && ctx.kind !== 'method' && ctx.kind !== 'accessor')
      throw new TypeError(`legacy(): can't decorate a ${ctx.kind}`);

    if (ctx.static) throw new TypeError(`legacy(): can't decorate static ${String(ctx.name)}`);

    if (ctx.private) throw new TypeError(`legacy(): can't decorate private ${String(ctx.name)}`);

    const meta = ctx.metadata as Meta;

    if (!Object.hasOwn(meta, PENDING)) meta[PENDING] = [];

    meta[PENDING]!.push({
      decorator: decorator as LegacyMember,
      key: ctx.name,
      method: ctx.kind === 'method',
    });
  };
}

/** Wraps a TypeORM decorator factory so each decorator it returns is adapted. */
export function adapt<F extends (...args: never[]) => unknown>(factory: F): Adapted<F> {
  const call = factory as unknown as (...args: unknown[]) => LegacyMember;

  return ((...args: unknown[]) => legacy(call(...args))) as Adapted<F>;
}
