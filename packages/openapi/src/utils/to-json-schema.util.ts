import type { JsonSchema, SchemaConverter, SchemaIO, SchemaLike } from '../openapi.types';
import { SchemaConversionError } from '../schema-conversion.error';
import { hasJsonSchema } from './has-json-schema.util';
import { isStandard } from './is-standard.util';

/**
 * JSON Schema 2020-12 (OpenAPI 3.1's dialect) for a schema: the user's converter first, then
 * Standard JSON Schema. Raw JSON Schema objects pass through. Throws SchemaConversionError
 * when nothing can convert it (the caller decides how loud to be).
 */
export function toJsonSchema(
  schema: SchemaLike,
  io: SchemaIO,
  converter: SchemaConverter | undefined,
  libraryOptions: Record<string, unknown> | undefined,
): JsonSchema {
  if (!isStandard(schema)) return schema;

  const custom = converter?.(schema, { io });

  if (custom !== undefined) return custom;

  if (!hasJsonSchema(schema)) {
    throw new SchemaConversionError(
      `a '${schema['~standard'].vendor}' schema has no Standard JSON Schema support ` +
        '(~standard.jsonSchema); pass a schemaConverter for it',
    );
  }

  try {
    return schema['~standard'].jsonSchema[io]({ target: 'draft-2020-12', libraryOptions });
  } catch (error) {
    throw new SchemaConversionError(
      `${schema['~standard'].vendor} could not describe the ${io}: ${(error as Error).message}`,
    );
  }
}
