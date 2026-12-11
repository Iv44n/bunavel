import { ownList, readMeta } from '@bunavel/core/internal';
import { PARAMS } from '../graphql.constants';
import type { ArgsOptions, ParamDef } from '../interfaces/resolver-options.interface';
import type { TypeInput } from '../interfaces/type-options.interface';
import { isTypeInput } from '../utils/type-input.util';
import { latestOwner } from './resolver.decorators';

type MethodDecorator = (value: Function, ctx: ClassMethodDecoratorContext) => void;
type ParamEntry = { key: string; param: ParamDef; owner: object };

/*
 * Parameters are declared with method decorators listed in parameter order, since standard
 * decorators can't decorate parameters:
 *
 *   @Query(() => [Post])
 *   @Args('first', () => Int)
 *   @Context()
 *   posts(first: number, context: GraphQLContext) {}
 *
 * Decorators apply bottom-up, so each is recorded and the list is reversed when read.
 * A method with none of them is called with the GqlExecutionContext instead.
 */
function param(name: string, def: ParamDef): MethodDecorator {
  return (_value, ctx) => {
    if (ctx.kind !== 'method') throw new Error(`@${name}() only declares parameters of methods`);

    if (typeof ctx.name !== 'string') throw new Error(`@${name}() on a symbol-named method`);

    ownList<ParamEntry>(ctx.metadata, PARAMS).push({
      key: ctx.name,
      param: def,
      owner: ctx.metadata,
    });
  };
}

/**
 * A parameter holding the field's arguments:
 *
 *   @Args('id', () => ID)                     one argument (code-first: with its type)
 *   @Args('input', () => NewPost, { schema }) validated with a Standard Schema first
 *   @Args('id')                               schema-first: the type comes from the SDL
 *   @Args(PageArgs)                           every @Field of an @ArgsType class, as one object
 *   @Args()                                   every argument, as one object
 */
export function Args(options?: ArgsOptions): MethodDecorator;
export function Args(argsType: TypeInput, options?: ArgsOptions): MethodDecorator;
export function Args(name: string, type: TypeInput, options?: ArgsOptions): MethodDecorator;
export function Args(name: string, options?: ArgsOptions): MethodDecorator;

export function Args(
  a?: string | TypeInput | ArgsOptions,
  b?: TypeInput | ArgsOptions,
  c?: ArgsOptions,
): MethodDecorator {
  if (typeof a === 'string') {
    const typed = isTypeInput(b);
    const options = (typed ? c : (b as ArgsOptions | undefined)) ?? {};

    return param('Args', {
      kind: 'args',
      name: a,
      type: typed ? (b as TypeInput) : options.type,
      options,
    });
  }

  if (isTypeInput(a))
    return param('Args', {
      kind: 'args',
      name: undefined,
      type: a,
      options: (b as ArgsOptions) ?? {},
    });

  // @Args({ name, type, schema }) is @Args(name, type, { schema }); @Args({ type }) takes an
  // @ArgsType class; @Args({ schema }) validates every argument.
  const options: ArgsOptions = (a as ArgsOptions | undefined) ?? {};

  return param('Args', { kind: 'args', name: options.name, type: options.type, options });
}

/** A parameter holding the object whose field a @ResolveField method resolves. */
export function Parent(): MethodDecorator {
  return param('Parent', { kind: 'parent' });
}

/** A parameter holding the operation's GraphQLContext, or one of its properties. */
export function Context(key?: string): MethodDecorator {
  return param('Context', { kind: 'context', key });
}

/** A parameter holding graphql-js's GraphQLResolveInfo. */
export function Info(): MethodDecorator {
  return param('Info', { kind: 'info' });
}

/** A method's parameters, in parameter order. */
export function getParams(target: Function, key: string): ParamDef[] {
  const list = readMeta<ParamEntry[]>(target, PARAMS) ?? [];
  // An override that declares parameters again replaces the parent's.
  const owner = latestOwner(list, key);

  return list
    .filter((e) => e.key === key && e.owner === owner)
    .map((e) => e.param)
    .reverse();
}
