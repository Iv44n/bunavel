import type { SchemaOptions } from 'mongoose';
import {
  PROPS,
  SCHEMA_OPTIONS,
  type PropDefinition,
  type SchemaMeta,
} from '../schema/schema-metadata';

/**
 * Marks a class as a Mongoose schema; `SchemaFactory.createForClass()` builds it with these
 * options (`timestamps`, `collection`, `versionKey`...).
 *
 *   @Schema({ timestamps: true })
 *   class Cat {
 *     @Prop({ type: String, required: true }) name!: string;
 *   }
 */
export function Schema(options: SchemaOptions = {}) {
  return function (_value: unknown, ctx: ClassDecoratorContext): void {
    (ctx.metadata as SchemaMeta)[SCHEMA_OPTIONS] = options;
  };
}

/**
 * A schema path, on a field: its Mongoose definition. Give the type, as standard decorators
 * carry no `design:type`: `@Prop(String)`, `@Prop({ type: Number, min: 0 })`,
 * `@Prop([String])`, `@Prop({ type: Types.ObjectId, ref: 'Owner' })`, `@Prop(OwnerSchema)`.
 */
export function Prop(definition: PropDefinition) {
  return function <This, V>(_value: undefined, ctx: ClassFieldDecoratorContext<This, V>): void {
    if (ctx.static)
      throw new TypeError(`@Prop() can't be used on static field ${String(ctx.name)}`);

    if (typeof ctx.name !== 'string')
      throw new TypeError(`@Prop() needs a string-named field, not ${String(ctx.name)}`);

    if (definition === undefined || definition === null)
      throw new TypeError(
        `@Prop() on ${ctx.name} needs a definition with a type: @Prop(String), @Prop({ type: Number })`,
      );

    const meta = ctx.metadata as SchemaMeta;

    if (!Object.hasOwn(meta, PROPS)) meta[PROPS] = new Map();

    meta[PROPS]!.set(ctx.name, definition);
  };
}
