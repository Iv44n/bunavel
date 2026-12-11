import type { SchemaDefinitionProperty, SchemaOptions } from 'mongoose';

/** @internal Where `@Schema()` and `@Prop()` record a class's schema, in its decorator metadata. */
export const PROPS = Symbol('bunavel.mongoose.props');
export const SCHEMA_OPTIONS = Symbol('bunavel.mongoose.schemaOptions');

export type PropDefinition = SchemaDefinitionProperty;

export type SchemaMeta = DecoratorMetadataObject & {
  [PROPS]?: Map<string, PropDefinition>;
  [SCHEMA_OPTIONS]?: SchemaOptions;
};

/**
 * The properties recorded for a class, its base classes' first, so a subclass's `@Prop()`
 * replaces an inherited one of the same name.
 */
export function propsOf(meta: SchemaMeta | null | undefined): Map<string, PropDefinition> {
  const chain: Map<string, PropDefinition>[] = [];

  for (let m = meta; m; m = Object.getPrototypeOf(m) as SchemaMeta | null)
    if (Object.hasOwn(m, PROPS)) chain.unshift(m[PROPS]!);

  const props = new Map<string, PropDefinition>();

  for (const own of chain) for (const [key, value] of own) props.set(key, value);

  return props;
}

/** The `@Schema()` options of a class or, failing that, of its nearest base class. */
export function schemaOptionsOf(meta: SchemaMeta | null | undefined): SchemaOptions | undefined {
  for (let m = meta; m; m = Object.getPrototypeOf(m) as SchemaMeta | null)
    if (Object.hasOwn(m, SCHEMA_OPTIONS)) return m[SCHEMA_OPTIONS];

  return undefined;
}
