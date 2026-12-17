import type { Schema as MongooseSchema, SchemaDefinition } from 'mongoose';
import { mongoose } from '../utils/peers';
import { propsOf, schemaOptionsOf, type PropDefinition, type SchemaMeta } from './schema-metadata';

type AnyClass = abstract new (...args: never[]) => unknown;

/**
 * A plain object `@Prop()` definition needs a `type`: without one, Mongoose would read its
 * options (`required`, `default`...) as nested paths.
 */
function checkDefinition(
  cls: AnyClass,
  key: string,
  definition: PropDefinition,
  typeKey: string,
): void {
  if (
    typeof definition === 'object' &&
    definition !== null &&
    !Array.isArray(definition) &&
    !(definition instanceof mongoose.Schema) &&
    Object.getPrototypeOf(definition) === Object.prototype &&
    !(typeKey in definition)
  )
    throw new TypeError(
      `@Prop() on ${cls.name}.${key} needs a ${typeKey}: @Prop({ ${typeKey}: String, ... }); for a nested` +
        ' object, @Prop({ type: { field: String } }) or a sub-schema',
    );
}

/** Builds Mongoose schemas from classes decorated with `@Schema()` and `@Prop()`. */
export class SchemaFactory {
  /**
   * The schema of `cls`: its `@Prop()` fields (inherited ones included) as paths, its
   * `@Schema()` options, and its methods, statics, getters and setters through
   * `schema.loadClass()`.
   *
   *   export const CatSchema = SchemaFactory.createForClass(Cat);
   *   CatSchema.index({ name: 1 });
   */
  static createForClass<T = unknown>(cls: AnyClass): MongooseSchema<T> {
    const meta = (cls as { [Symbol.metadata]?: SchemaMeta | null })[Symbol.metadata];
    const props = propsOf(meta);

    if (props.size === 0 && !schemaOptionsOf(meta))
      throw new TypeError(
        `SchemaFactory.createForClass(${cls.name}): no @Schema() or @Prop() on the class`,
      );

    const options = schemaOptionsOf(meta);
    const typeKey = options?.typeKey ?? 'type';
    const definition: SchemaDefinition = {};

    for (const [key, value] of props) {
      checkDefinition(cls, key, value, typeKey);
      definition[key] = value;
    }

    const schema = new mongoose.Schema<T>(definition as never, options as never);

    schema.loadClass(cls as never);

    return schema;
  }
}
