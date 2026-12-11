import type { OpenApiDocumentOptions } from './interfaces/openapi-document-options.interface';
import type { JsonSchema, SchemaIO, SchemaLike } from './openapi.types';
import { SchemaConversionError } from './schema-conversion.error';
import type { SchemaRegistry } from './schema.registry';
import { isRecord } from './utils/is-record.util';
import { toJsonSchema } from './utils/to-json-schema.util';
import { warn } from './utils/warn.util';

/** Converts route and decorator schemas for the document and registers them as components. */
export class SchemaObjectFactory {
  constructor(
    private readonly registry: SchemaRegistry,
    private readonly options: OpenApiDocumentOptions,
  ) {}

  /** Convert and register a schema; undefined (after a warning) if it can't be converted. */
  private convert(
    source: SchemaLike,
    io: SchemaIO,
    hint: string,
    where: string,
    consequence: string,
  ): JsonSchema | undefined {
    let json: JsonSchema;

    try {
      json = toJsonSchema(source, io, this.options.schemaConverter, this.options.libraryOptions);
    } catch (error) {
      if (!(error instanceof SchemaConversionError)) throw error;

      warn(`${where}: ${error.message}; ${consequence}`);

      return undefined;
    }

    return this.registry.add(json, io, hint);
  }

  /** A schema for the document, with $defs hoisted; `{}` (any) if it can't be converted. */
  schema(source: SchemaLike, io: SchemaIO, hint: string, where: string): JsonSchema {
    return this.convert(source, io, hint, where, 'documented as any value') ?? {};
  }

  /**
   * An object schema's properties, for listing as parameters; `whole` when the schema isn't
   * a plain object; undefined when it can't be converted (nothing is listed).
   */
  properties(
    source: SchemaLike,
    hint: string,
    where: string,
  ):
    | {
        props: Array<{ name: string; schema: JsonSchema; required: boolean }>;
        whole: JsonSchema | undefined;
      }
    | undefined {
    const whole = this.convert(source, 'input', hint, where, "so its parameters aren't listed");

    if (!whole) return undefined;

    const resolved = this.registry.resolve(whole);
    const properties = resolved.properties;

    if (!isRecord(properties)) return { props: [], whole };

    const required = Array.isArray(resolved.required) ? resolved.required : [];

    return {
      props: Object.entries(properties).map(([name, schema]) => ({
        name,
        schema: isRecord(schema) ? schema : {},
        required: required.includes(name),
      })),
      whole: undefined,
    };
  }
}
