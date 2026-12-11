import { ownList, readMeta } from '@bunavel/core/internal';
import { OPERATIONS, RESOLVER } from '../graphql.constants';
import type {
  OperationDef,
  OperationKind,
  OperationOptions,
  ResolverDef,
  SubscriptionOptions,
} from '../interfaces/resolver-options.interface';
import type { TypeInput } from '../interfaces/type-options.interface';
import { isTypeInput } from '../utils/type-input.util';

type MethodDecorator = (value: Function, ctx: ClassMethodDecoratorContext) => void;

/**
 * A provider whose methods resolve fields. `of` names the object type its @ResolveField
 * methods add fields to: a class (code-first) or a type name (schema-first).
 *
 *   @Resolver(() => Author)
 *   class AuthorResolver { @Query(() => Author) author(...) {}  @ResolveField(() => [Post]) posts(...) {} }
 */
export function Resolver(of?: TypeInput | string) {
  return (_target: Function, ctx: ClassDecoratorContext) => {
    ctx.metadata[RESOLVER] = { of } satisfies ResolverDef;
  };
}

export function getResolverDef(target: Function): ResolverDef | undefined {
  return readMeta<ResolverDef>(target, RESOLVER);
}

function operation(
  kind: OperationKind,
  name: string | undefined,
  type: TypeInput | undefined,
  options: SubscriptionOptions,
): MethodDecorator {
  return (_value, ctx) => {
    const what = `@${decoratorName(kind)}() on ${String(ctx.name)}`;

    if (ctx.kind !== 'method') throw new Error(`${what}: only methods resolve fields`);

    if (ctx.static || ctx.private)
      throw new Error(`${what}: resolvers must be public instance methods`);

    if (typeof ctx.name !== 'string')
      throw new Error(`${what}: give resolver methods string names`);

    ownList<OperationDef>(ctx.metadata, OPERATIONS).push({
      key: ctx.name,
      kind,
      name: name ?? options.name,
      type: type ?? options.type,
      options,
      owner: ctx.metadata,
    });
  };
}

export const decoratorName = (kind: OperationKind): string =>
  kind === 'field' ? 'ResolveField' : kind[0]!.toUpperCase() + kind.slice(1);

/** Splits `(type?, options?)` or `(name?, options?)` (a string names the field: schema-first). */
function rootOperation(kind: OperationKind) {
  return (
    typeOrName?: TypeInput | string | SubscriptionOptions,
    maybe?: SubscriptionOptions,
  ): MethodDecorator => {
    if (typeof typeOrName === 'string') return operation(kind, typeOrName, undefined, maybe ?? {});

    if (isTypeInput(typeOrName)) return operation(kind, undefined, typeOrName, maybe ?? {});

    return operation(kind, undefined, undefined, typeOrName ?? {});
  };
}

interface RootOperationDecorator<O> {
  /** Code-first: the field's type, e.g. `() => [Recipe]`. */
  (type: TypeInput, options?: O): MethodDecorator;
  /** Schema-first: the field's name in the SDL (default: the method name). */
  (name?: string, options?: O): MethodDecorator;
  (options: O): MethodDecorator;
}

/** A field of the Query type, resolved by this method. */
export const Query: RootOperationDecorator<OperationOptions> = rootOperation('query');
/** A field of the Mutation type, resolved by this method. */
export const Mutation: RootOperationDecorator<OperationOptions> = rootOperation('mutation');
/**
 * A field of the Subscription type. The method returns an AsyncIterable of events (a
 * `PubSub` subscription, an async generator...); `filter` and `resolve` shape each event.
 */
export const Subscription: RootOperationDecorator<SubscriptionOptions> =
  rootOperation('subscription');

/**
 * A field of the resolver's object type (`@Resolver(() => Author)`), resolved by this method;
 * `@Parent()` gives the object. Code-first, the type may be left out when the class already
 * declares the field with @Field.
 *
 *   @ResolveField(() => [Post]) posts(...) {}
 *   @ResolveField('posts') postsOf(...) {}    // a field named differently from the method
 */
export function ResolveField(type?: TypeInput, options?: OperationOptions): MethodDecorator;
export function ResolveField(
  name: string,
  type?: TypeInput,
  options?: OperationOptions,
): MethodDecorator;
export function ResolveField(name: string, options?: OperationOptions): MethodDecorator;
export function ResolveField(options: OperationOptions): MethodDecorator;

export function ResolveField(
  a?: TypeInput | string | OperationOptions,
  b?: TypeInput | OperationOptions,
  c?: OperationOptions,
): MethodDecorator {
  if (typeof a === 'string') {
    if (isTypeInput(b)) return operation('field', a, b, c ?? {});

    return operation('field', a, undefined, (b as OperationOptions | undefined) ?? {});
  }

  if (isTypeInput(a)) return operation('field', undefined, a, (b as OperationOptions) ?? {});

  return operation('field', undefined, undefined, a ?? {});
}

/**
 * The class's resolver methods. A subclass that decorates an inherited method again replaces
 * the parent's declarations for it (an override isn't a second resolver of the same field).
 */
export function getOperations(target: Function): OperationDef[] {
  const list = readMeta<OperationDef[]>(target, OPERATIONS) ?? [];

  return list.filter((def) => def.owner === latestOwner(list, def.key));
}

/** The metadata of the most derived class that declared something for `key`. */
export function latestOwner(
  list: ReadonlyArray<{ key: string; owner: object }>,
  key: string,
): object | undefined {
  // Inherited entries are copied first, so the subclass's come last.
  for (let i = list.length - 1; i >= 0; i--) if (list[i]!.key === key) return list[i]!.owner;

  return undefined;
}
