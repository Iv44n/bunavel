import { readMeta } from '@bunavel/core/internal';
import { TYPE_DEF } from '../graphql.constants';
import type {
  InputTypeOptions,
  InterfaceTypeOptions,
  ObjectTypeOptions,
  TypeDef,
} from '../interfaces/type-options.interface';

/** Every class decorated with @ObjectType: candidates for the interfaces in a schema. */
export const objectTypeClasses = new Set<Function>();

type ClassDecorator = (target: Function, ctx: ClassDecoratorContext) => void;

function typeDecorator(
  kind: TypeDef['kind'],
  nameOrOptions: string | (ObjectTypeOptions & InterfaceTypeOptions) | undefined,
  maybeOptions: (ObjectTypeOptions & InterfaceTypeOptions) | undefined,
): ClassDecorator {
  const name = typeof nameOrOptions === 'string' ? nameOrOptions : undefined;
  const options = (typeof nameOrOptions === 'object' ? nameOrOptions : maybeOptions) ?? {};

  return (target, ctx) => {
    ctx.metadata[TYPE_DEF] = {
      kind,
      name: name ?? target.name,
      description: options.description,
      implements: options.implements,
      isAbstract: options.isAbstract,
      resolveType: options.resolveType,
    } satisfies TypeDef;

    if (kind === 'object') objectTypeClasses.add(target);
  };
}

/**
 * An output object type, named after the class unless a name is given. Its fields are the
 * @Field properties, getters and methods, including those of classes it extends.
 *
 *   @ObjectType()
 *   class Recipe { @Field(() => ID) id!: string; @Field() ... }
 */
export function ObjectType(options?: ObjectTypeOptions): ClassDecorator;
export function ObjectType(name: string, options?: ObjectTypeOptions): ClassDecorator;

export function ObjectType(
  nameOrOptions?: string | ObjectTypeOptions,
  options?: ObjectTypeOptions,
) {
  return typeDecorator('object', nameOrOptions, options);
}

/** An input object type, for arguments: `@Args('input', () => NewRecipe)`. */
export function InputType(options?: InputTypeOptions): ClassDecorator;
export function InputType(name: string, options?: InputTypeOptions): ClassDecorator;

export function InputType(nameOrOptions?: string | InputTypeOptions, options?: InputTypeOptions) {
  return typeDecorator('input', nameOrOptions, options);
}

/**
 * A set of arguments, not a type of the schema: `@Args(PageArgs)` adds each @Field as an
 * argument of the field and hands the method all of them as one object.
 */
export function ArgsType(): ClassDecorator {
  return typeDecorator('args', undefined, undefined);
}

/**
 * An interface. Object types that extend the class implement it (and get its fields);
 * others list it in `implements`. `resolveType` picks a value's object type; by default a
 * value's class, or its `__typename`, decides.
 */
export function InterfaceType(options?: InterfaceTypeOptions): ClassDecorator;
export function InterfaceType(name: string, options?: InterfaceTypeOptions): ClassDecorator;

export function InterfaceType(
  nameOrOptions?: string | InterfaceTypeOptions,
  options?: InterfaceTypeOptions,
) {
  return typeDecorator('interface', nameOrOptions, options);
}

/** The class's own type declaration (a subclass doesn't inherit its parent's kind). */
export function getTypeDef(target: Function): TypeDef | undefined {
  const meta = target[Symbol.metadata];

  if (!meta || !Object.hasOwn(meta, TYPE_DEF)) return undefined;

  return readMeta<TypeDef>(target, TYPE_DEF);
}
