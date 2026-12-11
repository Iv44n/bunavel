import { ownList, readMeta } from '@bunavel/core/internal';
import { FIELDS } from '../graphql.constants';
import type { FieldDef, FieldOptions, TypeInput } from '../interfaces/type-options.interface';
import { isTypeInput } from '../utils/type-input.util';

type MemberContext =
  | ClassFieldDecoratorContext
  | ClassGetterDecoratorContext
  | ClassMethodDecoratorContext
  | ClassAccessorDecoratorContext;

export type FieldDecorator = (value: unknown, ctx: MemberContext) => void;

/**
 * A field of an @ObjectType, @InputType, @InterfaceType or @ArgsType class, on a property,
 * getter or method. The type is always given (there is no runtime type information):
 *
 *   @Field(() => ID) id!: string;
 *   @Field(String, { nullable: true }) nickname?: string;
 *   @Field(() => [Recipe]) recipes!: Recipe[];
 *   @Field(() => Int, { defaultValue: 10 }) take!: number;
 *
 * Fields are non-null unless `nullable` says otherwise.
 */
export function Field(type: TypeInput, options?: FieldOptions): FieldDecorator;
export function Field(options?: FieldOptions): FieldDecorator;

export function Field(
  typeOrOptions?: TypeInput | FieldOptions,
  maybe?: FieldOptions,
): FieldDecorator {
  const typed = isTypeInput(typeOrOptions);
  const options = (typed ? maybe : (typeOrOptions as FieldOptions | undefined)) ?? {};
  const type = typed ? (typeOrOptions as TypeInput) : options.type;

  return (_value, ctx) => {
    if (ctx.static || ctx.private) {
      throw new Error(
        `@Field() on ${ctx.static ? 'static' : 'private'} member ${String(ctx.name)}: fields must be public instance members`,
      );
    }

    if (typeof ctx.name !== 'string')
      throw new Error('@Field() on a symbol-named member: give fields string names');

    const list = ownList<FieldDef>(ctx.metadata, FIELDS);
    // An override in a subclass replaces the inherited declaration.
    const at = list.findIndex((f) => f.key === ctx.name);
    const def: FieldDef = { key: ctx.name, type, options };

    if (at === -1) list.push(def);
    else list[at] = def;
  };
}

type HideDecorator = (value: unknown, ctx: MemberContext | ClassDecoratorContext) => void;

/**
 * Leaves inherited fields out of this class's type. On the subclass, name them:
 * `@HideField('password') @ObjectType() class PublicUser extends User {}`; or decorate a
 * redeclared member: `@HideField() override password = ''`. A member without @Field is never
 * in the schema to begin with.
 */
export function HideField(...keys: string[]): HideDecorator {
  return (_value, ctx) => {
    const names = ctx.kind === 'class' ? keys : [ctx.name];

    if (ctx.kind === 'class' && keys.length === 0)
      throw new Error("@HideField() on a class: name the fields to hide, @HideField('password')");

    const list = ownList<FieldDef>(ctx.metadata, FIELDS);

    for (const name of names) {
      if (typeof name !== 'string') throw new Error('@HideField() on a symbol-named member');

      const at = list.findIndex((f) => f.key === name);

      // A typo would otherwise leave the field in the schema without a word.
      if (at === -1)
        throw new Error(`@HideField('${name}'): no inherited @Field named '${name}' to hide`);

      list.splice(at, 1);
    }
  };
}

/** The class's fields, inherited ones included, in declaration order. */
export function getFields(target: Function): FieldDef[] {
  return readMeta<FieldDef[]>(target, FIELDS) ?? [];
}
